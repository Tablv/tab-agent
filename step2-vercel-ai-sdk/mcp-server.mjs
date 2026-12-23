/**
 * 标准 MCP Server（独立进程，通过 stdio 收发 JSON-RPC 2.0 协议）
 *
 * 关键体会：
 *   这个 Server 完全不知道调用方是谁——
 *   它既可以被下面写的 Vercel AI SDK (JS) 连上来，
 *   也可以被下一阶段的 Spring AI (Java)、Claude Desktop、Cursor、Antigravity 零改造直接连上来！
 *
 * 工程细节：
 *   stdio 模式下 stdout 专用于 MCP JSON-RPC 协议通信，
 *   所以 Server 自己的调试日志必须打到 stderr（console.error），绝不能用 console.log！
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX_DIR = path.resolve(__dirname, "../step1-minimal-harness/sandbox_docs");

function resolveSandboxPath(filename) {
  const targetPath = path.resolve(SANDBOX_DIR, filename);
  if (!targetPath.startsWith(SANDBOX_DIR + path.sep)) {
    throw new Error("安全拦截：禁止访问 sandbox_docs 目录以外的文件");
  }
  return targetPath;
}

const server = new McpServer({
  name: "sandbox-docs-mcp-server",
  version: "1.0.0",
});

// 注册标准 MCP 工具 1：list_files
server.registerTool(
  "list_files",
  {
    description: "列出 sandbox_docs 目录下的所有文件名",
    inputSchema: {},
  },
  async () => {
    console.error(`[MCP Server PID=${process.pid}] 收到 JSON-RPC 调用: list_files()`);
    const entries = fs.readdirSync(SANDBOX_DIR, { withFileTypes: true });
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    return {
      content: [{ type: "text", text: JSON.stringify({ files }) }],
    };
  }
);

// 注册标准 MCP 工具 2：read_file
server.registerTool(
  "read_file",
  {
    description: "读取 sandbox_docs 目录下指定文本文件的内容",
    inputSchema: {
      filename: z.string().describe("要读取的文件名（例如 todo.md），不能包含路径穿越符号"),
    },
  },
  async ({ filename }) => {
    console.error(`[MCP Server PID=${process.pid}] 收到 JSON-RPC 调用: read_file(${filename})`);
    try {
      const targetPath = resolveSandboxPath(filename);
      if (!fs.existsSync(targetPath)) {
        return {
          isError: true,
          content: [{ type: "text", text: `文件不存在: ${filename}` }],
        };
      }
      const content = fs.readFileSync(targetPath, "utf-8");
      return {
        content: [{ type: "text", text: content }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: err.message }],
      };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[MCP Server PID=${process.pid}] 已启动，等待 MCP Client 通过 stdio 连接...`);
