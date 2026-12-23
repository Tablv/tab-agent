# Step 1: 零框架最小 Agent Harness

用原生 Node.js 22（无任何第三方依赖）手写一个完整的 Agent 核心循环，直观理解：

1. **工具声明（Schema）**：如何向模型描述可用能力
2. **Agent Loop**：`Harness -> Model -> tool_calls -> Harness 执行 -> tool 结果回填 -> Model`
3. **Harness 工程边界**：步数上限（`MAX_STEPS`）、目录沙箱校验、异常回传自愈
4. **人工审批（Human-in-the-loop）**：工具风险分级（只读自动放行、写操作拦截审批）+ 拒绝反馈纠偏

## 文件说明

- `agent.mjs`：基础只读版（`list_files` + `read_file`）
- `agent-with-approval.mjs`：进阶审批版（新增 `write_file` + 风险分级 + 人工 `[y/n/理由]` 审批门禁）

## 本地运行方式

```bash
cp .env.example .env
# 在 .env 中填入你的 DEEPSEEK_API_KEY

# 基础版
node --env-file=.env agent.mjs

# 进阶人工审批版（默认会尝试覆盖 todo.md，建议先拒绝并让它改写到 weekly_report.md）
node --env-file=.env agent-with-approval.mjs
```
