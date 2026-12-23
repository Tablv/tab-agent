/**
 * Step 2B: Agent + 结构化输出（Structured Output）
 *
 * 真实后端开发里，Agent 往往不是输出一段 Markdown 给人类看，
 * 而是需要“先自己调工具查资料，最后吐出一个严格符合 Schema 的 JSON 对象”，
 * 方便直接入库、调下游微服务或渲染前端表格。
 */

import { ToolLoopAgent, Output, isStepCount } from "ai";
import { deepSeek } from "@ai-sdk/deepseek";
import { z } from "zod";
import { docTools } from "./tools.mjs";

const MODEL_ID = process.env.LLM_MODEL || "deepseek-chat";

// 定义我们期望最终拿到的强类型数据结构（类似 Java DTO / TypeScript Interface）
const ProjectSummarySchema = z.object({
  projectCodeName: z.string().describe("项目代号"),
  owner: z.string().describe("项目总负责人"),
  stage: z.string().describe("当前阶段"),
  totalBudgetCNY: z.number().describe("项目总预算（人民币元）"),
  budgetItems: z.array(
    z.object({
      name: z.string(),
      amountCNY: z.number(),
    })
  ),
  highPriorityTodos: z.array(
    z.object({
      task: z.string(),
      assignee: z.string(),
      deadline: z.string(),
    })
  ),
});

const structuredAgent = new ToolLoopAgent({
  model: deepSeek.chat(MODEL_ID),
  instructions:
    "你是一个数据提取助手。请先调用工具读取 sandbox_docs 里的全部文档，然后严格按照目标 JSON Schema 返回汇总结果。",
  tools: docTools,
  stopWhen: isStepCount(8),
  output: Output.object({
    schema: ProjectSummarySchema,
  }),
});

console.log("正在运行带工具调用的结构化输出 Agent...\n");

const result = await structuredAgent.generate({
  prompt: "读取工作区全部文档，提取项目概况、预算明细与总预算、以及所有高优先级待办事项。",
});

console.log("==================== 强类型结构化结果 ====================");
console.log(JSON.stringify(result.output, null, 2));
console.log("==========================================================");
console.log(
  `统计：共 ${result.steps.length} 轮调用 | Input Tokens: ${result.totalUsage.inputTokens ?? "-"} | Output Tokens: ${result.totalUsage.outputTokens ?? "-"}`
);
