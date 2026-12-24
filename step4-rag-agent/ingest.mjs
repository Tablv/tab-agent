/**
 * 离线建库脚本（写路径 / Ingestion）
 *
 * 把 knowledge_base/*.md 切成结构化文档块，调用本地多语言 Embedding 模型算出 384 维向量，
 * 并存入 data/vector_index.json（相当于 Postgres + pgvector 的 doc_chunks 表）。
 */

import { buildVectorIndex, EMBEDDING_MODEL, INDEX_FILE } from "./rag-core.mjs";

console.log("============================================================");
console.log(`开始离线构建知识库向量索引 | 模型: ${EMBEDDING_MODEL}`);
console.log("（首次运行会自动下载约 ~118MB 量化版多语言 ONNX 模型到本地缓存）");
console.log("============================================================\n");

const start = Date.now();
const rows = await buildVectorIndex();
const elapsed = ((Date.now() - start) / 1000).toFixed(2);

console.log(`✅ 建库完成！耗时 ${elapsed}s | 共写入 ${rows.length} 条切片记录 -> ${INDEX_FILE}\n`);
console.log("数据表预览（每条切片对应一行：原文 + 权限标签 + 384维向量）：");
for (const row of rows) {
  const vecPreview = row.embedding
    .slice(0, 5)
    .map((n) => n.toFixed(3))
    .join(", ");
  console.log(
    `  - [${row.id}] (dept=${row.department}) 章节="${row.section}" | vec(${row.embedding.length}d)=[${vecPreview}, ...]`
  );
}
