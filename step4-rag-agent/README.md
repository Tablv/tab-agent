# Step 4: 零黑盒 Agentic RAG（本地神经网络向量 + BM25 混合检索 + RRF + RBAC 权限过滤 + MCP）

用透明、无黑盒的代码跑通一个完整生产思路的 **Agentic RAG** 链路，无需额外 Embedding API Key（本地运行多语言 ONNX 向量模型 `Xenova/paraphrase-multilingual-MiniLM-L12-v2`）：

1. **离线建库（`ingest.mjs`）**：按 Markdown 章节结构切片 + 上下文头补全 + 384 维真实语义向量落盘。
2. **独立 RAG MCP 服务（`rag-mcp-server.mjs`）**：
   - **Pre-filtering 前置权限过滤**：由服务端按当前用户部门权限（`USER_DEPARTMENTS`）先过滤，模型无法越权；
   - **混合检索（Hybrid Search）**：语义向量相似度（解决“打车”命中“网约车与市内交通”）+ BM25（解决精确错误码 `FIN-402` / `DB-901`）；
   - **RRF 倒数排名融合**：合并两路召回排序。
3. **Agentic RAG 客户端（`rag-agent.mjs`）**：通过标准 MCP 挂载检索工具，由 DeepSeek 自主发起检索并带出处回答。

## 运行方式

```bash
npm install

# 1. 离线建索引（首次运行会自动缓存约 118MB 本地多语言 Embedding 模型）
npm run ingest

# 2. 场景一：研发员工问“打车报销 + FIN-402”（同时验证语义泛化 + 精确错误码混合召回）
node --env-file=../step1-minimal-harness/.env rag-agent.mjs --depts=all,rd "我出差打车怎么报销？晚上加班回家有额度限制吗？另外系统报 FIN-402 怎么解决？"

# 3. 场景二：研发员工越权打听财务机密（验证 Pre-filtering 拦截 + 模型诚实拒答）
node --env-file=../step1-minimal-harness/.env rag-agent.mjs --depts=all,rd "公司 Q2 核心管理层薪酬和股权调整预算有多少？"

# 4. 场景三：财务员工查同一问题（权限放行，精准命中并溯源）
node --env-file=../step1-minimal-harness/.env rag-agent.mjs --depts=all,finance "公司 Q2 核心管理层薪酬和股权调整预算有多少？"
```
