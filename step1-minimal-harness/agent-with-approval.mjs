/**
 * Step 1 进阶：带“写文件 + 人工审批（Human-in-the-loop）”的最小 Agent Harness
 *
 * 相比 agent.mjs 新增了 3 个真实 Harness 核心能力：
 *   1. 工具风险分级：只读工具（list_files / read_file）自动放行；写操作（write_file）强制拦截审批
 *   2. 人工介入（Human-in-the-loop）：展示拟写入内容预览，等待用户输入 y / n 或给出修改意见
 *   3. 拒绝不崩溃、可纠偏：用户拒绝时，Harness 仍遵守 tool_call_id 协议，把拒绝理由作为 tool 结果回传给模型，
 *      模型在下一轮循环中读到反馈后可以自动调整方案！
 *
 * 运行方式：
 *   node agent-with-approval.mjs "帮我整理一份项目汇总报告，保存到工作区里"
 *   本地使用 .env：
 *   node --env-file=.env agent-with-approval.mjs
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

// ============================================================
// 1. 基础配置
// ============================================================
const API_KEY = process.env.DEEPSEEK_API_KEY;
const BASE_URL = (process.env.LLM_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
const MODEL = process.env.LLM_MODEL || "deepseek-chat";
const MAX_STEPS = 10;

if (!API_KEY) {
  console.error("错误：缺少环境变量 DEEPSEEK_API_KEY。");
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX_DIR = path.resolve(__dirname, "sandbox_docs");

// ============================================================
// 2. 工具声明（新增 write_file）
// ============================================================
const toolsSchema = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "列出 sandbox_docs 目录下的所有文件名",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读取 sandbox_docs 目录下指定文本文件的内容",
      parameters: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "要读取的文件名（例如 todo.md），不能包含路径穿越符号",
          },
        },
        required: ["filename"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "在 sandbox_docs 目录下创建或覆盖写入一个文本文件（高危写操作，需经用户审批）",
      parameters: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "目标文件名（例如 report.md），不能包含路径穿越符号",
          },
          content: {
            type: "string",
            description: "要写入文件的完整文本内容",
          },
        },
        required: ["filename", "content"],
        additionalProperties: false,
      },
    },
  },
];

// ============================================================
// 3. 工具权限分级策略（Harness 治理层的核心配置）
//    read  -> 安全只读，自动放行
//    write -> 有副作用，必须暂停等待人类审批
// ============================================================
const toolPolicy = {
  list_files: { risk: "read", requiresApproval: false },
  read_file: { risk: "read", requiresApproval: false },
  write_file: { risk: "write", requiresApproval: true },
};

// 安全路径解析：确保所有读写都锁死在 sandbox_docs 内
function resolveSandboxPath(filename) {
  const targetPath = path.resolve(SANDBOX_DIR, filename);
  if (!targetPath.startsWith(SANDBOX_DIR + path.sep)) {
    throw new Error("安全拦截：禁止访问 sandbox_docs 目录以外的路径");
  }
  return targetPath;
}

// ============================================================
// 4. 工具执行器
// ============================================================
const toolExecutors = {
  list_files() {
    const entries = fs.readdirSync(SANDBOX_DIR, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    return JSON.stringify({ files });
  },

  read_file({ filename }) {
    const targetPath = resolveSandboxPath(filename);
    if (!fs.existsSync(targetPath)) {
      return JSON.stringify({ error: `文件不存在: ${filename}` });
    }
    return fs.readFileSync(targetPath, "utf-8");
  },

  write_file({ filename, content }) {
    const targetPath = resolveSandboxPath(filename);
    const existed = fs.existsSync(targetPath);
    fs.writeFileSync(targetPath, content, "utf-8");
    return JSON.stringify({
      ok: true,
      action: existed ? "overwritten" : "created",
      filename,
      bytes: Buffer.byteLength(content, "utf-8"),
    });
  },
};

// ============================================================
// 5. 输入读取器（同时兼容交互式终端 TTY 和管道测试输入）
//    注：管道输入会先于异步 HTTP 请求结束，因此需要用队列缓存行，避免 readline 提前关闭
// ============================================================
function createInputReader() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });

  if (process.stdin.isTTY) {
    return {
      ask: (prompt) => rl.question(prompt),
      close: () => rl.close(),
    };
  }

  const queue = [];
  const waiters = [];
  let closed = false;

  rl.on("line", (line) => {
    if (waiters.length > 0) {
      waiters.shift()(line);
    } else {
      queue.push(line);
    }
  });
  rl.on("close", () => {
    closed = true;
    while (waiters.length > 0) {
      waiters.shift()("");
    }
  });

  return {
    ask: async (prompt) => {
      process.stdout.write(prompt);
      if (queue.length > 0) {
        const line = queue.shift();
        console.log(line);
        return line;
      }
      if (closed) return "";
      const line = await new Promise((resolve) => waiters.push(resolve));
      console.log(line);
      return line;
    },
    close: () => rl.close(),
  };
}

// ============================================================
// 6. 人工审批网关（Human-in-the-loop Gate）
// ============================================================
async function requestHumanApproval(input, toolName, args) {
  console.log("\n⚠️  [Harness 拦截高危操作 - 等待人工审批]");
  console.log(`  工具: ${toolName}`);

  if (toolName === "write_file") {
    const targetPath = resolveSandboxPath(args.filename);
    const existed = fs.existsSync(targetPath);
    console.log(`  操作类型: ${existed ? "⚠️ 覆盖已有文件" : "✨ 新建文件"} -> sandbox_docs/${args.filename}`);
    console.log("  --- 拟写入内容预览 ---");
    const lines = String(args.content || "").split("\n");
    const previewLines = lines.slice(0, 12);
    for (const line of previewLines) {
      console.log(`  | ${line}`);
    }
    if (lines.length > 12) {
      console.log(`  | ... (省略其余 ${lines.length - 12} 行)`);
    }
    console.log("  ----------------------");
  } else {
    console.log(`  参数: ${JSON.stringify(args)}`);
  }

  const prompt = "👉 请审批 [y=同意执行 / n=拒绝 / 或直接输入拒绝理由与修改意见]: ";
  const answer = (await input.ask(prompt)).trim();

  if (answer.toLowerCase() === "y" || answer.toLowerCase() === "yes") {
    return { approved: true };
  }

  const reason =
    answer === "" || answer.toLowerCase() === "n" || answer.toLowerCase() === "no"
      ? "用户拒绝了本次写操作"
      : `用户拒绝了本次写操作，并给出指示：${answer}`;

  return { approved: false, reason };
}

// ============================================================
// 7. 调用大模型 API
// ============================================================
async function callModel(messages) {
  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages,
      tools: toolsSchema,
      tool_choice: "auto",
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`模型 API 调用失败 (${response.status}): ${errText}`);
  }

  return response.json();
}

// ============================================================
// 8. 核心 Agent Loop（带权限拦截与人工审批）
// ============================================================
async function runAgent(userTask) {
  const input = createInputReader();

  try {
    console.log("============================================================");
    console.log(`模型: ${MODEL} | 模式: 带人工审批（Human-in-the-loop）`);
    console.log(`用户任务: ${userTask}`);
    console.log("============================================================\n");

    const messages = [
      {
        role: "system",
        content:
          "你是一个严谨的办公文档助手。你可以读取和写入 sandbox_docs 目录下的文档。" +
          "注意：write_file 属于写操作，执行前会经过用户人工审批。如果用户拒绝并给出修改意见，请尊重用户意见调整后再尝试或给出说明。",
      },
      {
        role: "user",
        content: userTask,
      },
    ];

    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;

    for (let step = 1; step <= MAX_STEPS; step++) {
      console.log(`-------------------- [第 ${step} 轮循环] --------------------`);
      console.log(`[Harness -> Model] 发送 ${messages.length} 条历史消息 + ${toolsSchema.length} 个工具定义`);

      const data = await callModel(messages);
      const choice = data.choices?.[0];
      const assistantMsg = choice?.message;

      if (data.usage) {
        totalPromptTokens += data.usage.prompt_tokens || 0;
        totalCompletionTokens += data.usage.completion_tokens || 0;
      }

      if (!assistantMsg) {
        throw new Error("模型返回为空：" + JSON.stringify(data));
      }

      // Harness 写入模型回复
      messages.push(assistantMsg);

      if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
        console.log(`[Model -> Harness] 模型请求调用 ${assistantMsg.tool_calls.length} 个工具：`);

        for (const toolCall of assistantMsg.tool_calls) {
          const { name, arguments: rawArgs } = toolCall.function;
          const policy = toolPolicy[name] || { risk: "unknown", requiresApproval: true };
          console.log(`  -> 工具: ${name} (风险等级: ${policy.risk}, 需审批: ${policy.requiresApproval})`);

          let toolResult;
          try {
            const parsedArgs = rawArgs ? JSON.parse(rawArgs) : {};
            const executor = toolExecutors[name];

            if (!executor) {
              toolResult = JSON.stringify({ error: `未知工具: ${name}` });
            } else if (policy.requiresApproval) {
              // 关键点：高危工具先过安全路径校验，再暂停交给人类审批
              const decision = await requestHumanApproval(input, name, parsedArgs);
              if (decision.approved) {
                console.log("  ✅ [审批通过] Harness 放行并执行工具...");
                toolResult = executor(parsedArgs);
              } else {
                console.log(`  🛑 [审批拒绝] Harness 拦截了写操作，将拒绝理由回传给模型。`);
                toolResult = JSON.stringify({
                  ok: false,
                  rejected_by_user: true,
                  reason: decision.reason,
                });
              }
            } else {
              // 只读工具自动放行
              toolResult = executor(parsedArgs);
            }
          } catch (err) {
            toolResult = JSON.stringify({ error: `工具执行失败: ${err.message}` });
          }

          const preview = toolResult.length > 140 ? toolResult.slice(0, 140) + "..." : toolResult;
          console.log(`  <- [Harness 写入 tool 消息] ${preview.replace(/\n/g, "\\n")}`);

          // 无论同意还是拒绝，都严格按协议回填 role="tool" + tool_call_id
          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: toolResult,
          });
        }
        console.log("");
        continue;
      }

      console.log(`[Model -> User] 循环结束 (finish_reason=${choice.finish_reason})\n`);
      console.log("==================== 最终回答 ====================");
      console.log(assistantMsg.content);
      console.log("==================================================");
      console.log(
        `统计：共 ${step} 轮模型调用 | Prompt Tokens: ${totalPromptTokens} | Completion Tokens: ${totalCompletionTokens}`
      );
      return;
    }

    console.warn(`达到最大步数限制 (${MAX_STEPS})，Harness 主动终止循环。`);
  } finally {
    input.close();
  }
}

const defaultTask =
  "帮我读取工作区里的全部文档，汇总出一份简洁的周报（包含项目概况、总预算和高优先级待办），写入到 todo.md 覆盖原文件。";
const userTask = process.argv.slice(2).join(" ").trim() || defaultTask;

runAgent(userTask).catch((err) => {
  console.error("运行出错:", err);
  process.exit(1);
});
