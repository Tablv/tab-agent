package com.tablv.agent;

import java.util.List;

/**
 * Java 21 Record：用于演示 Spring AI 的强类型结构化输出（.entity(ProjectReport.class)）。
 * 模型跑完多轮 MCP + @Tool 工具调用后，框架直接把结果映射成这个强类型 DTO。
 */
public record ProjectReport(
        String projectCodeName,
        String owner,
        double baseBudgetCNY,
        double bufferedBudgetCNY,
        List<TodoItem> highPriorityTodos) {

    public record TodoItem(String task, String assignee, String deadline) {
    }
}
