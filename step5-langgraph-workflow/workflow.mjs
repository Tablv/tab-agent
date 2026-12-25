/**
 * Step 5: LangGraph.js 显式状态机 + 持久化 Checkpoint + 跨进程人工审批恢复
 *
 * 图结构（混合确定性代码节点 + LLM 推理节点 + 条件循环 + 人工中断点）：
 *
 *   START
 *     │
 *     ▼
 *   [load_docs]       (确定性代码节点：零 Token 读工作区文档进 State)
 *     │
 *     ▼
 *   [draft_proposal]  (LLM 节点：DeepSeek 生成或根据驳回意见重写周报草案)
 *     │
 *     ▼
 *   [human_review]    (人工审批节点：调用 interrupt() 保存快照，进程直接退出！)
 *     │
 *     ├──(approved=false)──▶ 回到 [draft_proposal]（带修改意见打回重写）
 *     └──(approved=true)───▶ [publish_report] (确定性写盘发布) ──▶ END
 *
 * 三段跨进程演练命令：
 *   1) 启动新流程（跑到审批点落盘后进程退出）：
 *      node workflow.mjs start --thread=demo-001
 *   2) 另起新进程，模拟主管驳回并提修改意见（原地复活 -> 打回重写 -> 再次挂起）：
 *      node workflow.mjs resume --thread=demo-001 --reject "太长了，预算压缩成一句话，文件名改成 executive_brief.md"
 *   3) 另起新进程，模拟主管审批通过（原地复活 -> 发布落盘 -> 结束）：
 *      node workflow.mjs resume --thread=demo-001 --approve
 *   4) 查看该 thread 的全部历史 Checkpoint 快照（时间旅行栈）：
 *      node workflow.mjs history --thread=demo-001
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Annotation, Command, END, START, StateGraph, interrupt } from "@langchain/langgraph";
import { ChatDeepSeek } from "@langchain/deepseek";
import { FileCheckpointSaver } from "./file-checkpointer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX_DOCS_DIR = path.resolve(__dirname, "../step1-minimal-harness/sandbox_docs");
const CHECKPOINT_FILE = path.resolve(__dirname, "data/checkpoints.json");
const OUTPUT_DIR = path.resolve(__dirname, "data/output");
const MODEL_ID = process.env.LLM_MODEL || "deepseek-chat";

// ============================================================
// 1. 定义强类型状态机 State（不再只是聊天 messages 数组！）
// ============================================================
const ReportState = Annotation.Root({
  task: Annotation({ reducer: (_prev, next) => next, default: () => "" }),
  docsContent: Annotation({ reducer: (_prev, next) => next, default: () => "" }),
  targetFilename: Annotation({ reducer: (_prev, next) => next, default: () => "weekly_report.md" }),
  draftContent: Annotation({ reducer: (_prev, next) => next, default: () => "" }),
  revision: Annotation({ reducer: (_prev, next) => next, default: () => 0 }),
  humanFeedback: Annotation({ reducer: (_prev, next) => next, default: () => "" }),
  approved: Annotation({ reducer: (_prev, next) => next, default: () => false }),
  publishedPath: Annotation({ reducer: (_prev, next) => next, default: () => "" }),
});

// ============================================================
// 2. 定义图里的 4 个节点（确定性代码节点 与 LLM 节点清晰分离）
// ============================================================

/** 节点 1：确定性代码节点 —— 读工作区文档进 State（0 Token，绝不会漏读） */
async function loadDocsNode(state) {
  console.log(`[PID=${process.pid}] 执行节点 <load_docs>（确定性读取本地文档，不消耗 Token）`);
  const files = fs.readdirSync(SANDBOX_DOCS_DIR).filter((f) => !f.startsWith(".")).sort();
  const blocks = files.map((f) => {
    const content = fs.readFileSync(path.join(SANDBOX_DOCS_DIR, f), "utf-8");
    return `=== 文件: ${f} ===\n${content.trim()}`;
  });
  return { docsContent: blocks.join("\n\n") };
}

/** 节点 2：LLM 节点 —— 生成初稿，或根据主管驳回意见重写新一版 */
async function draftProposalNode(state) {
  const nextRevision = state.revision + 1;
  console.log(
    `[PID=${process.pid}] 执行节点 <draft_proposal>（调用 DeepSeek 生成第 ${nextRevision} 版草案${
      state.humanFeedback ? "，已注入主管修改意见" : ""
    }）`
  );

  const model = new ChatDeepSeek({
    model: MODEL_ID,
    apiKey: process.env.DEEPSEEK_API_KEY,
    temperature: 0.2,
  });

  const feedbackBlock = state.humanFeedback
    ? `\n\n【重要：上一版草案被主管驳回，请严格按以下反馈修改】\n上版文件名：${state.targetFilename}\n上版内容：\n${state.draftContent}\n主管意见：${state.humanFeedback}`
    : "";

  const prompt =
    `你是一个严谨的项目经理助手。请基于以下原始资料，完成任务：${state.task}\n\n` +
    `原始资料：\n${state.docsContent}${feedbackBlock}\n\n` +
    `请严格返回如下纯 JSON（不要加 markdown 代码块标记）：\n` +
    `{"filename": "建议保存的.md文件名", "content": "完整的Markdown报告正文"}`;

  const response = await model.invoke(prompt);
  const rawText = typeof response.content === "string" ? response.content : JSON.stringify(response.content);

  // 容错提取 JSON（防止模型偶尔包裹 ```json）
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const parsed = JSON.parse(cleaned);

  return {
    targetFilename: path.basename(parsed.filename || state.targetFilename),
    draftContent: parsed.content,
    revision: nextRevision,
    approved: false,
  };
}

/** 节点 3：人工审批中断点 —— 调用 interrupt() 挂起整个图并落盘，等待外部恢复 */
async function humanReviewNode(state) {
  console.log(`[PID=${process.pid}] 执行节点 <human_review>（触发 interrupt 挂起等待审批...）`);

  // 核心魔法：第一次跑到这会抛出中断信号，LangGraph 自动把当前 State 落盘并退出执行；
  // 下次外部用 new Command({ resume: decision }) 恢复时，interrupt() 会直接返回那个 decision！
  const decision = interrupt({
    message: "高危写盘操作前需要人工审批",
    revision: state.revision,
    targetFilename: state.targetFilename,
    draftPreview: state.draftContent,
  });

  console.log(
    `[PID=${process.pid}] 节点 <human_review> 已从断点复活！收到外部审批决定: ${JSON.stringify(decision)}`
  );

  if (decision?.approved) {
    return { approved: true, humanFeedback: "" };
  }
  return {
    approved: false,
    humanFeedback: decision?.feedback || "请重新精简并修改方案",
  };
}

/** 节点 4：确定性写盘节点 —— 只有审批通过才会走到这里 */
async function publishReportNode(state) {
  console.log(`[PID=${process.pid}] 执行节点 <publish_report>（审批通过，正式写入磁盘）`);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const safeName = path.basename(state.targetFilename);
  const outPath = path.join(OUTPUT_DIR, safeName);
  fs.writeFileSync(outPath, state.draftContent, "utf-8");
  return { publishedPath: outPath };
}

/** 条件边路由：决定审批后是“打回重写”还是“正式发布” */
function routeAfterReview(state) {
  return state.approved ? "publish_report" : "draft_proposal";
}

// ============================================================
// 3. 组装并编译 StateGraph（挂上持久化 Checkpointer）
// ============================================================
const checkpointer = new FileCheckpointSaver(CHECKPOINT_FILE);

const app = new StateGraph(ReportState)
  .addNode("load_docs", loadDocsNode)
  .addNode("draft_proposal", draftProposalNode)
  .addNode("human_review", humanReviewNode)
  .addNode("publish_report", publishReportNode)
  .addEdge(START, "load_docs")
  .addEdge("load_docs", "draft_proposal")
  .addEdge("draft_proposal", "human_review")
  .addConditionalEdges("human_review", routeAfterReview, {
    draft_proposal: "draft_proposal",
    publish_report: "publish_report",
  })
  .addEdge("publish_report", END)
  .compile({ checkpointer });

// ============================================================
// 4. CLI 入口：演示真正的“跨 OS 进程”启动 / 驳回恢复 / 批准恢复 / 查历史
// ============================================================
function parseCliArgs(argv) {
  const cmd = argv[0] || "start";
  let threadId = "demo-001";
  let approve = false;
  let rejectFeedback = "";

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--thread=")) {
      threadId = arg.slice("--thread=".length);
    } else if (arg === "--approve") {
      approve = true;
    } else if (arg === "--reject") {
      rejectFeedback = argv[i + 1] || "驳回重做";
      i++;
    } else if (arg.startsWith("--reject=")) {
      rejectFeedback = arg.slice("--reject=".length);
    }
  }
  return { cmd, threadId, approve, rejectFeedback };
}

function printResultStatus(threadId, stateSnapshot) {
  const interrupts = stateSnapshot.tasks?.flatMap((t) => t.interrupts || []) || [];
  if (interrupts.length > 0) {
    const payload = interrupts[0].value;
    console.log("\n⏸️  ==================== 流程已挂起并落盘（进程即将退出） ====================");
    console.log(`Thread ID:   ${threadId}`);
    console.log(`当前版本:     第 ${payload.revision} 版`);
    console.log(`拟写入文件:   data/output/${payload.targetFilename}`);
    console.log("--- 拟发布内容 ---");
    console.log(payload.draftPreview);
    console.log("------------------");
    console.log("提示：现在进程已经完全退出，状态快照已保存在 data/checkpoints.json。");
    console.log(`  同意发布: node workflow.mjs resume --thread=${threadId} --approve`);
    console.log(`  驳回重写: node workflow.mjs resume --thread=${threadId} --reject "你的修改意见"`);
    console.log("=============================================================================");
  } else {
    console.log("\n✅ ==================== 状态机流程全部完成 ====================");
    console.log(`Thread ID:   ${threadId}`);
    console.log(`最终版本:     第 ${stateSnapshot.values.revision} 版`);
    console.log(`已发布文件:   ${stateSnapshot.values.publishedPath}`);
    console.log("===============================================================");
  }
}

const { cmd, threadId, approve, rejectFeedback } = parseCliArgs(process.argv.slice(2));
const config = { configurable: { thread_id: threadId } };

console.log("============================================================");
console.log(`LangGraph.js 持久化状态机 | 命令: ${cmd} | Thread: ${threadId} | OS PID: ${process.pid}`);
console.log("============================================================\n");

if (cmd === "start") {
  await app.invoke(
    {
      task: "汇总项目概况、总预算明细和高优先级待办，起草一份给管理层看的项目周报。",
    },
    config
  );
  const snapshot = await app.getState(config);
  printResultStatus(threadId, snapshot);
} else if (cmd === "resume") {
  const resumePayload = approve
    ? { approved: true }
    : { approved: false, feedback: rejectFeedback || "内容不够精炼，请修改" };

  await app.invoke(new Command({ resume: resumePayload }), config);
  const snapshot = await app.getState(config);
  printResultStatus(threadId, snapshot);
} else if (cmd === "history") {
  console.log(`Thread [${threadId}] 的 Checkpoint 快照历史（按时间倒序）：\n`);
  let idx = 0;
  for await (const snap of app.getStateHistory(config)) {
    idx++;
    const nextNodes = snap.next?.length ? snap.next.join(",") : "END";
    console.log(
      `  #${idx} checkpoint=${snap.config.configurable.checkpoint_id.slice(0, 12)}... | 下一步=${nextNodes} | revision=${snap.values.revision} | approved=${snap.values.approved} | file=${snap.values.targetFilename}`
    );
  }
} else {
  console.error("未知命令，请使用: start | resume | history");
  process.exit(1);
}
