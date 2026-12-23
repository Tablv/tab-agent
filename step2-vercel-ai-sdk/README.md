# Step 2: 框架层（Vercel AI SDK v7）

用 Vercel AI SDK v7 重写 Step 1 的文档助手，直观感受轻量框架帮我们封装掉了哪些底层繁琐细节：

| 维度 | Step 1（零框架裸写） | Step 2（Vercel AI SDK v7） |
| :--- | :--- | :--- |
| 模型协议适配 | 硬编码 OpenAI `choices[0].message` / `usage` | 统一抽象，切换 DeepSeek / Claude / Gemini 只改一行 `model` |
| 工具定义与校验 | 手写 JSON Schema + `JSON.parse` | `tool()` + `zod` 自动生成 Schema 并校验入参 |
| Agent 循环 | 手写 `for` + `messages.push` + `tool_call_id` 配对 | `ToolLoopAgent` + `stopWhen: isStepCount(8)` |
| 流式输出 | 需自己写 SSE 解析与 tool_calls 碎片拼接 | `agent.stream()` + `result.fullStream` 开箱即用 |
| 结构化输出 | 靠 Prompt 祈祷模型别多吐 Markdown 代码块 | `Output.object({ schema })` 强制按 Zod Schema 校验输出 |

## 运行方式

```bash
npm install

# 2A: 流式 Agent（实时输出工具调用轨迹 + 打字机文本）
node --env-file=../step1-minimal-harness/.env agent.mjs

# 2B: Agent + 结构化 JSON 输出（直接拿到强类型对象，适合入库/接口返回）
node --env-file=../step1-minimal-harness/.env structured-output.mjs

# 2C: MCP 协议演示（Agent 进程通过标准 stdio JSON-RPC 动态发现并调用独立的 mcp-server.mjs）
node --env-file=../step1-minimal-harness/.env mcp-agent.mjs
```

### 关于 2C（MCP）
- `mcp-server.mjs`：标准 MCP Server，通过 `StdioServerTransport` 暴露 `list_files` 和 `read_file`，与任何模型或 Agent 框架完全解耦（后续 Java Spring AI 也可以零改造直接连它）。
- `mcp-agent.mjs`：不包含任何 `fs` 或本地工具代码，启动后通过 `mcpClient.tools()` 动态拉取工具清单并交给 `ToolLoopAgent`。

