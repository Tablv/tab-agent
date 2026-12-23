/**
 * Step 2A: 用 Vercel AI SDK v7 重写 Step 1 —— 体验“协议无关 + 自动循环 + 流式输出”
 *
 * 对比 Step 1 的 190 行裸写代码，这里不再有任何：
 *   - fetch / HTTP Header 拼装
 *   - choices[0].message / tool_call_id 协议字段解析
 *   - 手动 while 循环与 messages.push(...)
 *   - 手动 SSE 流式碎片拼接
 *
 * 如果明天要把 DeepSeek 换成 Claude / Gemini / OpenAI，只需要改下面 `model` 这一行！
 */

import { ToolLoopAgent, isStepCount } from "ai";
import { deepSeek } from "@ai-sdk/deepseek";
import { docTools } from "./tools.mjs";

const MODEL_ID = process.env.LLM_MODEL || "deepseek-chat";

// 1. 定义 Agent（把模型、指令、工具、最大步数护栏组装在一起）
const docAgent = new ToolLoopAgent({
  model: deepSeek.chat(MODEL_ID),
  instructions:
    "你是一个严谨的办公文档助手。当需要了解文档内容时，请先调用工具查看文件列表并读取具体文件，再基于真实文件内容回答，不要臆测。",
  tools: docTools,
  stopWhen: isStepCount(8), // 替代手写的 MAX_STEPS 循环上限
});

const defaultTask =
  "帮我看看工作区里有哪些文档，算一下项目总预算，并把所有高优先级的待办事项按负责人整理出来。";
const userTask = process.argv.slice(2).join(" ").trim() || defaultTask;

console.log("============================================================");
console.log(`框架: Vercel AI SDK v7 (ToolLoopAgent) | 模型: ${MODEL_ID}`);
console.log(`用户任务: ${userTask}`);
console.log("============================================================\n");

// 2. 流式运行 Agent：实时接收工具调用事件和打字机文本流
const result = await docAgent.stream({
  prompt: userTask,
});

let stepCount = 0;
let isPrintingText = false;

for await (const part of result.fullStream) {
  switch (part.type) {
    case "start-step":
      if (isPrintingText) {
        process.stdout.write("\n");
        isPrintingText = false;
      }
      stepCount++;
      console.log(`\n--- [第 ${stepCount} 轮] ---`);
      break;
    case "tool-call":
      if (isPrintingText) {
        process.stdout.write("\n");
        isPrintingText = false;
      }
      console.log(`  -> [Model 请求工具] ${part.toolName}(${JSON.stringify(part.input)})`);
      break;
    case "tool-result": {
      const preview = JSON.stringify(part.output);
      console.log(
        `  <- [框架执行完毕] ${part.toolName} => ${preview.length > 120 ? preview.slice(0, 120) + "..." : preview}`
      );
      break;
    }
    case "text-delta":
      if (!isPrintingText) {
        process.stdout.write("[Model 流式输出] ");
        isPrintingText = true;
      }
      process.stdout.write(part.text);
      break;
  }
}

const usage = await result.totalUsage;
console.log("\n\n======================================================");
console.log(
  `统计：共 ${stepCount} 轮调用 | Input Tokens: ${usage.inputTokens ?? "-"} | Output Tokens: ${usage.outputTokens ?? "-"}`
);
