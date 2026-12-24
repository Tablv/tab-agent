# Step 3: Spring AI 2.1 (Java 21) + 跨语言 MCP

用 Java 21 + Spring Boot 4 + Spring AI 2.1 重现同一个办公文档 Agent，并直接演示 **Java 进程跨语言调用 Step 2 用 Node.js 写的 MCP Server**。

## 核心看点

1. **零代码 MCP Client 配置**：在 `application.yml` 中配置 `spring.ai.mcp.client.stdio.connections`，启动时自动拉起 `../step2-vercel-ai-sdk/mcp-server.mjs` 并注入 `ToolCallbackProvider`。
2. **本地 `@Tool` 与外部 MCP 混搭**：模型在同一轮任务中，先跨进程调 Node.js MCP 读文档，再回调本进程 Java 的 `BudgetCalcTools#calculateBufferedBudget` 用 `BigDecimal` 精确算含 15% 缓冲的预算。
3. **强类型 Java Record 输出**：通过 `.entity(ProjectReport.class)` 直接拿回强类型对象，无需手写 JSON 解析。

## 运行前提与方式

先确保 Step 2 已经执行过 `npm install`（因为 MCP Server 依赖 `step2-vercel-ai-sdk/node_modules`），然后：

```bash
export DEEPSEEK_API_KEY=your_deepseek_api_key_here
mvn spring-boot:run
```
