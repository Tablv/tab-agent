/**
 * Step 4: Agentic RAG 客户端（Vercel AI SDK v7 + DeepSeek + RAG MCP Server）
 *
 * 用户完全感知不到 RAG 的存在，只管向 Agent 提问：
 *   1. Harness 注入当前登录用户的权限（如 --depts=all,rd）启动独立的 RAG MCP Server
 *   2. DeepSeek 自主决定要不要查库、拆成几次查、换什么词查
 *   3. RAG MCP Server 执行“前置权限过滤 -> 向量语义 + BM25 混合检索 -> RRF 融合”
 *   4. DeepSeek 拿到带来源的 Top K 切片，生成带引用出处的回答；无权限/未命中时诚实拒答
 *
 * 运行示例：
 *   # 模拟普通研发员工（权限: all, rd）
 *   node rag-agent.mjs --depts=all,rd "出差打车怎么报销？如果提交时报错 FIN-402 怎么处理？"
 *
 *   # 越权测试：研发员工尝试打听财务部机密调薪方案
 *   node rag-agent.mjs --depts=all,rd "公司 Q2 核心管理层薪酬和股权调整预算有多少？"
 *
 *   # 财务部员工（权限: all, finance）查同一问题
 *   node rag-agent.mjs --depts=all,finance "公司 Q2 核心管理层薪酬和股权调整预算有多少？"
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolLoopAgent, isStepCount } from "ai";
import { deepSeek } from "@ai-sdk/deepseek";
import { createMCPClient } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RAG_SERVER = path.resolve(__dirname, "rag-mcp-server.mjs");
const MODEL_ID = process.env.LLM_MODEL || "deepseek-chat";

// 解析命令行参数：--depts=all,rd "用户问题"
let userDepts = "all,rd";
const questionParts = [];
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--depts=")) {
    userDepts = arg.slice("--depts=".length);
  } else {
    questionParts.push(arg);
  }
}

const userQuestion =
  questionParts.join(" ").trim() ||
  "我出差打车怎么报销？晚上加班回家有额度限制吗？另外系统报 FIN-402 怎么解决？";

console.log("============================================================");
console.log(`Agentic RAG 演示 | 模型: ${MODEL_ID} | 模拟登录用户权限: [${userDepts}]`);
console.log(`用户提问: ${userQuestion}`);
console.log("============================================================");

const mcpClient = await createMCPClient({
  transport: new StdioMCPTransport({
    command: "node",
    args: [RAG_SERVER],
    env: {
      ...process.env,
      USER_DEPARTMENTS: userDepts,
    },
  }),
});

try {
  const ragTools = await mcpClient.tools();

  const agent = new ToolLoopAgent({
    model: deepSeek.chat(MODEL_ID),
    instructions:
      "你是企业内部智能助手。回答制度、技术规范、报销、告警码等企业内部问题前，必须先调用 `search_knowledge_base` 检索知识库。" +
      "严格基于检索到的内容作答，并在答案末尾注明参考的文档标题与章节。" +
      "如果检索结果中没有相关依据（例如涉及机密或未收录内容），请直接说明「当前权限下的知识库未找到相关记录」，严禁编造数字或猜测。",
    tools: ragTools,
    stopWhen: isStepCount(6),
  });

  const result = await agent.generate({
    prompt: userQuestion,
  });

  console.log("\n==================== 最终回答 ====================");
  console.log(result.text);
  console.log("==================================================");
  console.log(
    `统计：共 ${result.steps.length} 轮模型调用 | Input Tokens: ${result.totalUsage.inputTokens ?? "-"} | Output Tokens: ${result.totalUsage.outputTokens ?? "-"}`
  );
} finally {
  await mcpClient.close();
}
