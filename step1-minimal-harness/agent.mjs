/**
 * Step 1: 零框架最小 Agent Harness（Node.js 22 原生 fetch，无任何第三方依赖）
 *
 * 目标：亲眼看清 Agent 底层到底是怎么工作的——
 *   Model 只负责“思考 + 输出 JSON 指令（tool_calls）”；
 *   Harness（也就是当前这个脚本）负责“循环调度 + 安全执行工具 + 回填结果 + 结束控制”。
 *
 * 运行方式：
 *   DEEPSEEK_API_KEY=xxx node agent.mjs "你的任务描述"
 *   或本地配置 .env 后：
 *   node --env-file=.env agent.mjs "你的任务描述"
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ============================================================
// 1. 基础配置（兼容所有 OpenAI 协议的模型服务，默认 DeepSeek）
// ============================================================
const API_KEY = process.env.DEEPSEEK_API_KEY;
const BASE_URL = (process.env.LLM_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
const MODEL = process.env.LLM_MODEL || "deepseek-chat";
const MAX_STEPS = 8; // Harness 护栏之一：防止死循环烧光 Token

if (!API_KEY) {
  console.error("错误：缺少环境变量 DEEPSEEK_API_KEY。");
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX_DIR = path.resolve(__dirname, "sandbox_docs");

// ============================================================
// 2. 工具声明（发给模型的“说明书”：告诉模型有哪些手脚可用）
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
];

// ============================================================
// 3. 工具实现（真正执行动作的代码，由 Harness 控制安全边界）
// ============================================================
const toolExecutors = {
  list_files() {
    const entries = fs.readdirSync(SANDBOX_DIR, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    return JSON.stringify({ files });
  },

  read_file({ filename }) {
    // Harness 安全边界：严格限制只能访问 SANDBOX_DIR 内部文件，防止路径穿越（如 ../agent.mjs）
    const targetPath = path.resolve(SANDBOX_DIR, filename);
    if (!targetPath.startsWith(SANDBOX_DIR + path.sep)) {
      return JSON.stringify({ error: "安全拦截：禁止访问 sandbox_docs 目录以外的文件" });
    }
    if (!fs.existsSync(targetPath)) {
      return JSON.stringify({ error: `文件不存在: ${filename}` });
    }
    const content = fs.readFileSync(targetPath, "utf-8");
    return content;
  },
};

// ============================================================
// 4. 调用大模型 API（最原始的 HTTP POST，没有任何封装魔法）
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
// 5. 核心 Agent Loop（Harness 的心脏）
// ============================================================
async function runAgent(userTask) {
  console.log("============================================================");
  console.log(`模型: ${MODEL} | 接口: ${BASE_URL}`);
  console.log(`用户任务: ${userTask}`);
  console.log("============================================================\n");

  // 短期记忆：本质上就是一个不断追加的 messages 数组
  const messages = [
    {
      role: "system",
      content:
        "你是一个严谨的办公文档助手。当需要了解文档内容时，请先调用工具查看文件列表并读取具体文件，再基于真实文件内容回答，不要臆测。",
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

    // 把模型的原始回复原样追加进上下文历史（无论它是文本还是 tool_calls）
    messages.push(assistantMsg);

    // 情况 A：模型决定调用工具（注意：模型不会自己执行，只是发来 JSON 请求）
    if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
      console.log(`[Model -> Harness] 模型没有直接回答，而是请求调用 ${assistantMsg.tool_calls.length} 个工具：`);

      for (const toolCall of assistantMsg.tool_calls) {
        const { name, arguments: rawArgs } = toolCall.function;
        console.log(`  -> 工具名: ${name}`);
        console.log(`  -> 参数 JSON: ${rawArgs}`);

        let toolResult;
        try {
          const parsedArgs = rawArgs ? JSON.parse(rawArgs) : {};
          const executor = toolExecutors[name];
          if (!executor) {
            toolResult = JSON.stringify({ error: `未知工具: ${name}` });
          } else {
            toolResult = executor(parsedArgs);
          }
        } catch (err) {
          // Harness 容错：把执行异常作为结果回传给模型，让模型有机会自我纠正
          toolResult = JSON.stringify({ error: `工具执行失败: ${err.message}` });
        }

        const preview = toolResult.length > 160 ? toolResult.slice(0, 160) + "..." : toolResult;
        console.log(`  <- [Harness 执行完毕] 返回给模型: ${preview.replace(/\n/g, "\\n")}`);

        // 把工具执行结果以 role="tool" 塞回上下文，供下一轮循环模型阅读
        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: toolResult,
        });
      }
      console.log("");
      continue;
    }

    // 情况 B：模型不再调用工具，输出最终回答，循环结束
    console.log(`[Model -> User] 模型判断信息充足，结束循环 (finish_reason=${choice.finish_reason})\n`);
    console.log("==================== 最终回答 ====================");
    console.log(assistantMsg.content);
    console.log("==================================================");
    console.log(
      `统计：共 ${step} 轮模型调用 | Prompt Tokens: ${totalPromptTokens} | Completion Tokens: ${totalCompletionTokens}`
    );
    return;
  }

  console.warn(`达到最大步数限制 (${MAX_STEPS})，Harness 主动终止循环。`);
}

// 默认任务：天然需要多步工具调用（先列目录 -> 再读多个文件 -> 汇总计算）
const defaultTask =
  "帮我看看工作区里有哪些文档，算一下项目总预算，并把所有高优先级的待办事项按负责人整理出来。";
const userTask = process.argv.slice(2).join(" ").trim() || defaultTask;

runAgent(userTask).catch((err) => {
  console.error("运行出错:", err);
  process.exit(1);
});
