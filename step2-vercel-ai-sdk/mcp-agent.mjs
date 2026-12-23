/**
 * Step 2C: Agent 通过 MCP 协议动态发现并调用外部工具
 *
 * 请注意看这份文件的 import：
 *   - 没有 import fs
 *   - 没有 import tools.mjs
 *   - 一行工具定义代码都没写！
 *
 * Agent（MCP Client）启动一个独立的 mcp-server.mjs 子进程，
 * 通过 MCP 标准协议握手（initialize -> tools/list）自动发现工具清单，
 * 再把拿到的 tools 直接交给 ToolLoopAgent 驱动 DeepSeek！
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolLoopAgent, isStepCount } from "ai";
import { deepSeek } from "@ai-sdk/deepseek";
import { createMCPClient } from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.resolve(__dirname, "mcp-server.mjs");
const MODEL_ID = process.env.LLM_MODEL || "deepseek-chat";

console.log("============================================================");
console.log(`[Agent 进程 PID=${process.pid}] 启动 MCP Client 并拉起独立 MCP Server...`);

// 1. 通过 stdio 传输层连接到独立的 MCP Server 进程
const mcpClient = await createMCPClient({
  transport: new StdioMCPTransport({
    command: "node",
    args: [SERVER_SCRIPT],
  }),
});

try {
  // 2. 动态工具发现：向 MCP Server 发送 JSON-RPC `tools/list`，并自动转成 AI SDK 可用的 tools 对象
  const mcpTools = await mcpClient.tools();
  console.log(`[MCP 握手完成] 动态发现 ${Object.keys(mcpTools).length} 个工具: ${Object.keys(mcpTools).join(", ")}`);
  console.log("============================================================\n");

  // 3. 把动态发现的工具直接交给 Agent（底层模型依然用标准 type: "function" 调用）
  const agent = new ToolLoopAgent({
    model: deepSeek.chat(MODEL_ID),
    instructions:
      "你是一个严谨的办公文档助手。请使用可用工具读取文档后回答用户问题，不要臆测。",
    tools: mcpTools,
    stopWhen: isStepCount(8),
  });

  const userTask =
    process.argv.slice(2).join(" ").trim() ||
    "查一下工作区文档，告诉我项目代号、总预算，以及周三截止的高优先级任务是谁负责的。";

  console.log(`用户任务: ${userTask}\n`);

  const result = await agent.generate({
    prompt: userTask,
  });

  console.log("\n==================== 最终回答 ====================");
  console.log(result.text);
  console.log("==================================================");
  console.log(
    `统计：共 ${result.steps.length} 轮模型调用 | Input Tokens: ${result.totalUsage.inputTokens ?? "-"} | Output Tokens: ${result.totalUsage.outputTokens ?? "-"}`
  );
} finally {
  // 4. 关闭连接并释放 MCP Server 子进程
  await mcpClient.close();
}
