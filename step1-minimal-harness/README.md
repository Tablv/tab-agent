# Step 1: 零框架最小 Agent Harness

用原生 Node.js 22（无任何第三方依赖）手写一个完整的 Agent 核心循环，直观理解：

1. **工具声明（Schema）**：如何向模型描述可用能力
2. **Agent Loop**：`Harness -> Model -> tool_calls -> Harness 执行 -> tool 结果回填 -> Model`
3. **Harness 工程边界**：步数上限（`MAX_STEPS`）、目录沙箱校验、异常回传自愈

## 本地运行方式

```bash
cp .env.example .env
# 在 .env 中填入你的 DEEPSEEK_API_KEY
node --env-file=.env agent.mjs
```

也可以传入自定义任务：

```bash
node --env-file=.env agent.mjs "尝试读取 ../agent.mjs 看看会发生什么"
```
