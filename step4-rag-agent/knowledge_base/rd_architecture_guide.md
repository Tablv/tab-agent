---
department: rd
title: 研发部线上服务与数据库运维规范
---

## Agent 服务网关超时与流式配置

研发部所有接入大模型的后端服务（Spring Boot / Node.js）在经过统一网关时，禁止使用默认的 30 秒同步超时配置。流式对话接口必须开启 SSE（Server-Sent Events），网关读取超时需调整为 180 秒，并关闭 Nginx 的 `proxy_buffering` 以免打字机输出被缓冲卡顿。

## 数据库连接池与慢查询告警码 DB-901

核心业务库 PostgreSQL 单实例最大连接池（HikariCP）建议设置为 20，严禁超过 50。当监控系统触发告警码 DB-901 时，代表向量检索或业务查询出现连续 5 秒以上的全表扫描锁等待；值班研发应立即检查 `pgvector` 的 HNSW 索引是否失效，并临时开启只读从库分流。

## MCP 服务发布与安全隔离要求

任何面向生产环境的内部 MCP Server 必须以 Streamable HTTP 方式部署在独立容器中，禁止在 Java 生产网关里以 `stdio` 子进程模式拉起未审计脚本。所有写操作工具必须在 Harness 层启用人工审批门禁与审计日志留存。
