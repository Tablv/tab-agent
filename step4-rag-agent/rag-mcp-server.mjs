/**
 * 独立 RAG 检索服务（封装为标准 MCP Server）
 *
 * 重点看这个真实的生产安全设计：
 *   当前用户的部门权限 `USER_DEPARTMENTS` 是由上游 Harness / 网关通过环境变量注入给 MCP Server 的，
 *   而不是作为工具参数交给大模型自己填（防止 Prompt 注入让模型自己传 department="finance" 越权！）
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { hybridSearch } from "./rag-core.mjs";

const userDepartments = (process.env.USER_DEPARTMENTS || "all")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const server = new McpServer({
  name: "hybrid-rag-mcp-server",
  version: "1.0.0",
});

server.registerTool(
  "search_knowledge_base",
  {
    description:
      "在公司内部知识库中执行混合检索（语义向量 + BM25 关键词 + RRF 融合），并自动按当前登录用户部门权限过滤。支持按问题拆分多次检索。",
    inputSchema: {
      query: z.string().describe("要检索的自然语言问题或关键词/错误码（如 '网约车报销' 或 'FIN-402'）"),
      topK: z.number().int().min(1).max(5).optional().describe("返回最相关的切片数量，默认 3"),
    },
  },
  async ({ query, topK = 3 }) => {
    console.error(
      `\n[RAG MCP Server PID=${process.pid}] 收到检索请求 query="${query}" | 当前用户权限=${JSON.stringify(userDepartments)}`
    );

    const searchRes = await hybridSearch({
      query,
      userDepartments,
      topK,
    });

    console.error(
      `[RAG Pre-filtering] 总切片=${searchRes.totalRows} | 权限过滤拦截=${searchRes.filteredOutCount} 条 | 参与检索=${searchRes.permittedCount} 条`
    );

    for (const item of searchRes.results) {
      console.error(
        `  -> 命中 [${item.id}] (dept=${item.department}) | 语义分=${item.vecScore}(#${item.vecRank}) | BM25=${item.bm25Score}(#${item.bm25Rank ?? "-"}) | RRF=${item.rrfScore}`
      );
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              query,
              userPermissions: userDepartments,
              hits: searchRes.results.map((r) => ({
                source: r.source,
                title: r.title,
                section: r.section,
                vecScore: r.vecScore,
                bm25Score: r.bm25Score,
                rrfScore: r.rrfScore,
                content: r.content,
              })),
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(
  `[RAG MCP Server PID=${process.pid}] 已启动 | 绑定用户权限: ${userDepartments.join(", ")}`
);
