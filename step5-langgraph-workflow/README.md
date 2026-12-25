# Step 5: L3 编排框架（LangGraph.js 持久化状态机 + 跨进程人工审批）

直观对比 **L2 轻量循环 SDK（Step 2/3）** 与 **L3 持久化状态机框架（LangGraph）** 的本质区别：

1. **显式状态机（`StateGraph` + `Annotation.Root`）**：不再把所有状态塞进一条聊天数组，而是维护强类型的业务状态对象（`docsContent`、`targetFilename`、`draftContent`、`revision`、`humanFeedback`、`approved`）。
2. **混合确定性代码与 LLM 节点**：`load_docs` 与 `publish_report` 为纯代码节点（0 Token、严格执行）；`draft_proposal` 调 DeepSeek 发挥理解与改写能力。
3. **跨进程持久化中断恢复（`interrupt()` + Checkpoint）**：遇到人工审批点自动落盘退出，几小时后或服务器重启后用全新进程凭 `thread_id` 原地复活，支持“驳回打回循环重写”与“审批通过发布”。

## 跨进程完整演练

```bash
npm install

# 进程 1：启动流程 -> 读文档 -> 生成第 1 版草案 -> 触发 interrupt 落盘退出
node --env-file=../step1-minimal-harness/.env workflow.mjs start --thread=demo-001

# 进程 2（全新 OS 进程）：模拟主管驳回并提修改意见 -> 原地复活 -> 回到 draft_proposal 重写第 2 版 -> 再次挂起
node --env-file=../step1-minimal-harness/.env workflow.mjs resume --thread=demo-001 --reject "预算压成一句话，只保留高优先级待办，文件名改为 executive_brief.md"

# 进程 3（全新 OS 进程）：模拟主管批准 -> 原地复活 -> 写入 data/output/executive_brief.md -> 结束
node --env-file=../step1-minimal-harness/.env workflow.mjs resume --thread=demo-001 --approve

# 查看全部历史 Checkpoint 快照（Time-travel 基础）
node workflow.mjs history --thread=demo-001
```
