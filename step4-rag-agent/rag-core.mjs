/**
 * Step 4 核心引擎：透明可观测的“结构切片 + 本地神经网络向量 + BM25 + RRF 融合 + 前置权限过滤”
 *
 * 这里没有任何黑盒框架，让你亲眼看清一个生产级 RAG 引擎内部发生的每一步：
 *   1. 解析文档前置元数据（department 权限标签、title）
 *   2. 结构感知切片（按 ## 章节切）+ 上下文补全（头部注入 [文档 | 章节]）
 *   3. 本地真实多语言神经网络 Embedding（Xenova/paraphrase-multilingual-MiniLM-L12-v2，384 维）
 *   4. 前置权限过滤（Pre-filtering）：只允许在用户有权限的 department 切片集合里检索
 *   5. 混合检索（Hybrid Search）= 向量余弦相似度检索 + BM25 关键词检索
 *   6. RRF（倒数排名融合）合并两路召回结果
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "@huggingface/transformers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const KB_DIR = path.resolve(__dirname, "knowledge_base");
export const INDEX_FILE = path.resolve(__dirname, "data/vector_index.json");
export const EMBEDDING_MODEL = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";

let embedderPromise = null;

/**
 * 懒加载本地 ONNX 多语言 Embedding 模型（首次运行会自动缓存到本地 ~/.cache/huggingface）
 */
async function getEmbedder() {
  if (!embedderPromise) {
    embedderPromise = pipeline("feature-extraction", EMBEDDING_MODEL, {
      dtype: "q8",
    });
  }
  return embedderPromise;
}

/**
 * 把文本转成单位长度归一化向量（归一化后，点积就等于余弦相似度）
 */
export async function embedText(text) {
  const extractor = await getEmbedder();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  return Array.from(output.data);
}

/**
 * 解析简单 YAML Frontmatter（提取 department 权限标签和文档标题）
 */
function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return { meta: { department: "all", title: "未命名文档" }, body: raw };
  }
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      meta[key] = val;
    }
  }
  return { meta, body: match[2].trim() };
}

/**
 * 结构感知切片 + 上下文头补全（Contextual Chunking）
 * 按 Markdown 的 `## ` 章节切分，并在每块头部自动拼上 [文档 | 章节] 归属信息
 */
export function chunkMarkdownDocument(filename, rawContent) {
  const { meta, body } = parseFrontmatter(rawContent);
  const title = meta.title || filename;
  const department = meta.department || "all";

  const sections = body.split(/(?=^##\s+)/m).map((s) => s.trim()).filter(Boolean);
  return sections.map((sec, idx) => {
    const lines = sec.split(/\r?\n/);
    const heading = lines[0].startsWith("## ") ? lines[0].replace(/^##\s+/, "").trim() : "正文";
    const textBody = lines[0].startsWith("## ") ? lines.slice(1).join("\n").trim() : sec;

    // Contextual Chunk Header：防止切片脱离上下文后丢掉主语/来源
    const contextualContent = `[文档: ${title} | 章节: ${heading}]\n${textBody}`;
    return {
      id: `${filename}#chunk-${idx + 1}`,
      source: filename,
      title,
      section: heading,
      department,
      content: contextualContent,
    };
  });
}

/**
 * 轻量中英文混合分词器（供 BM25 关键词检索使用）：
 *   - 英文 / 数字 / 错误码（如 FIN-402、DB-901、pgvector、SSE）按完整词元保留
 *   - 中文文本提取单字 + 双字 Bigram（不依赖重量级分词词典即可精准匹配中文关键词）
 */
function tokenizeForBm25(text) {
  const lower = text.toLowerCase();
  const tokens = [];

  // 1. 提取英文、数字及带连字符的错误码（如 fin-402, db-901, hnsw）
  const latinMatches = lower.match(/[a-z0-9]+(?:[-_][a-z0-9]+)*/g) || [];
  tokens.push(...latinMatches);

  // 2. 提取连续中文片段，切出单字 + 双字组
  const zhSegments = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const seg of zhSegments) {
    for (let i = 0; i < seg.length; i++) {
      tokens.push(seg[i]);
      if (i + 1 < seg.length) {
        tokens.push(seg.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

/**
 * 标准 BM25 打分（针对已经过前置权限过滤的候选文档切片）
 */
function scoreBm25(query, chunks) {
  const k1 = 1.5;
  const b = 0.75;
  const N = chunks.length;
  if (N === 0) return [];

  const docTokensList = chunks.map((c) => tokenizeForBm25(c.content));
  const avgDocLen = docTokensList.reduce((sum, t) => sum + t.length, 0) / N || 1;

  // 统计每个词在多少篇切片中出现（Document Frequency）
  const df = new Map();
  for (const tokens of docTokensList) {
    const uniq = new Set(tokens);
    for (const tok of uniq) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
  }

  const queryTokens = Array.from(new Set(tokenizeForBm25(query)));

  return chunks.map((chunk, idx) => {
    const tokens = docTokensList[idx];
    const docLen = tokens.length;
    const tfMap = new Map();
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }

    let score = 0;
    for (const qTok of queryTokens) {
      const tf = tfMap.get(qTok) || 0;
      if (tf === 0) continue;
      const docFreq = df.get(qTok) || 0;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      // 给较长的英文错误码/专有名词（如 fin-402, db-901）适当加权，体现 BM25 精确命中优势
      const boost = /[a-z0-9]+-[a-z0-9]+/.test(qTok) ? 3.0 : 1.0;
      score += boost * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * docLen) / avgDocLen)));
    }
    return { chunk, bm25Score: score };
  });
}

/**
 * 向量余弦相似度（因为 Embedding 输出已做 L2 归一化，点积 == 余弦相似度）
 */
function dotProduct(vecA, vecB) {
  let sum = 0;
  for (let i = 0; i < vecA.length; i++) {
    sum += vecA[i] * vecB[i];
  }
  return sum;
}

/**
 * 离线建库（写路径）：读取 knowledge_base/*.md -> 切片 -> 向量化 -> 落盘 JSON
 */
export async function buildVectorIndex() {
  const files = fs.readdirSync(KB_DIR).filter((f) => f.endsWith(".md")).sort();
  const allChunks = [];

  for (const file of files) {
    const raw = fs.readFileSync(path.join(KB_DIR, file), "utf-8");
    const chunks = chunkMarkdownDocument(file, raw);
    allChunks.push(...chunks);
  }

  const indexedRows = [];
  for (const chunk of allChunks) {
    const embedding = await embedText(chunk.content);
    indexedRows.push({
      ...chunk,
      embedding,
    });
  }

  fs.mkdirSync(path.dirname(INDEX_FILE), { recursive: true });
  fs.writeFileSync(
    INDEX_FILE,
    JSON.stringify(
      {
        model: EMBEDDING_MODEL,
        dimensions: indexedRows[0]?.embedding.length || 0,
        createdAt: new Date().toISOString(),
        rows: indexedRows,
      },
      null,
      2
    ),
    "utf-8"
  );

  return indexedRows;
}

/**
 * 在线混合检索（读路径）：
 *   Pre-filtering（部门权限前置过滤）
 *   -> 路1: 神经网络向量检索
 *   -> 路2: BM25 关键词检索
 *   -> RRF 倒数排名融合
 */
export async function hybridSearch({ query, userDepartments = ["all"], topK = 3 }) {
  if (!fs.existsSync(INDEX_FILE)) {
    throw new Error("向量索引尚未构建，请先运行 `npm run ingest` 生成索引。");
  }
  const indexData = JSON.parse(fs.readFileSync(INDEX_FILE, "utf-8"));
  const allowedSet = new Set(userDepartments.map((d) => d.trim().toLowerCase()));
  allowedSet.add("all"); // 公共文档默认全员可见

  // 1. Pre-filtering（前置权限过滤）：相当于 SQL 里的 WHERE department IN (...)
  //    必须在算 Top K 之前过滤，绝对不能查完再靠 Prompt 保密！
  const totalRows = indexData.rows.length;
  const permittedRows = indexData.rows.filter((row) => allowedSet.has(row.department.toLowerCase()));
  const filteredOutCount = totalRows - permittedRows.length;

  if (permittedRows.length === 0) {
    return {
      totalRows,
      filteredOutCount,
      permittedCount: 0,
      results: [],
    };
  }

  // 2. 路1：向量语义检索
  const queryVec = await embedText(query);
  const vecRanked = permittedRows
    .map((row) => ({
      id: row.id,
      row,
      vecScore: dotProduct(queryVec, row.embedding),
    }))
    .sort((a, b) => b.vecScore - a.vecScore);

  const vecRankMap = new Map();
  vecRanked.forEach((item, idx) => {
    vecRankMap.set(item.id, { rank: idx + 1, score: item.vecScore });
  });

  // 3. 路2：BM25 关键词检索
  const bm25Ranked = scoreBm25(query, permittedRows).sort((a, b) => b.bm25Score - a.bm25Score);
  const bm25RankMap = new Map();
  bm25Ranked.forEach((item, idx) => {
    bm25RankMap.set(item.chunk.id, { rank: idx + 1, score: item.bm25Score });
  });

  // 4. RRF（Reciprocal Rank Fusion）融合两路排名：score = 1/(k + rank_vec) + 1/(k + rank_bm25)
  const RRF_K = 60;
  const fused = permittedRows
    .map((row) => {
      const vecInfo = vecRankMap.get(row.id);
      const bm25Info = bm25RankMap.get(row.id);
      // 若 BM25 分为 0（完全无关键词命中），则不贡献 BM25 排名分，避免拉偏纯语义命中
      const vecPart = 1 / (RRF_K + vecInfo.rank);
      const bm25Part = bm25Info.score > 0 ? 1 / (RRF_K + bm25Info.rank) : 0;
      return {
        id: row.id,
        source: row.source,
        title: row.title,
        section: row.section,
        department: row.department,
        content: row.content,
        vecScore: Number(vecInfo.score.toFixed(4)),
        vecRank: vecInfo.rank,
        bm25Score: Number(bm25Info.score.toFixed(4)),
        bm25Rank: bm25Info.score > 0 ? bm25Info.rank : null,
        rrfScore: Number((vecPart + bm25Part).toFixed(5)),
      };
    })
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, topK);

  return {
    totalRows,
    filteredOutCount,
    permittedCount: permittedRows.length,
    results: fused,
  };
}
