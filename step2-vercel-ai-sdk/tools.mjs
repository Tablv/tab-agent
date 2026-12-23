import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tool } from "ai";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 复用 Step 1 的测试文档目录，方便直观对比“裸写 vs 框架”
const SANDBOX_DIR = path.resolve(__dirname, "../step1-minimal-harness/sandbox_docs");

function resolveSandboxPath(filename) {
  const targetPath = path.resolve(SANDBOX_DIR, filename);
  if (!targetPath.startsWith(SANDBOX_DIR + path.sep)) {
    throw new Error("安全拦截：禁止访问 sandbox_docs 目录以外的文件");
  }
  return targetPath;
}

/**
 * 对比 Step 1：
 * 不再手写繁琐的 JSON Schema，也不再手写 JSON.parse(rawArgs) 和工具分发 switch/map；
 * 用 Zod 定义 inputSchema，框架自动：
 *   1. 把 Zod Schema 翻译成目标模型对应的工具协议（OpenAI / Claude / Gemini 各自格式）
 *   2. 在调用 execute 前自动做参数类型校验
 */
export const docTools = {
  list_files: tool({
    description: "列出 sandbox_docs 目录下的所有文件名",
    inputSchema: z.object({}),
    execute: async () => {
      const entries = fs.readdirSync(SANDBOX_DIR, { withFileTypes: true });
      return {
        files: entries.filter((e) => e.isFile()).map((e) => e.name),
      };
    },
  }),

  read_file: tool({
    description: "读取 sandbox_docs 目录下指定文本文件的内容",
    inputSchema: z.object({
      filename: z.string().describe("要读取的文件名（例如 todo.md），不能包含路径穿越符号"),
    }),
    execute: async ({ filename }) => {
      const targetPath = resolveSandboxPath(filename);
      if (!fs.existsSync(targetPath)) {
        return { error: `文件不存在: ${filename}` };
      }
      return {
        filename,
        content: fs.readFileSync(targetPath, "utf-8"),
      };
    },
  }),
};
