package com.tablv.agent;

import java.util.Arrays;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolCallbackProvider;
import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;

/**
 * Step 3: Spring AI 2.1 + DeepSeek + 跨语言 MCP（连 Step 2 的 Node.js MCP Server）
 *
 * 一次展示 Spring AI 三个最具代表性的“Spring 味儿”封装：
 *   1. ChatClient 流式链式调用（屏蔽底层 DeepSeek / OpenAI / Claude 协议差异）
 *   2. 工具混搭：YAML 零代码接入的 Node.js MCP 工具 + 本地 Java @Tool 注解方法，统一交给模型调度
 *   3. .entity(ProjectReport.class)：直接反序列化为 Java 21 Record 强类型对象
 */
@SpringBootApplication
public class SpringAiAgentApplication {

    private static final Logger log = LoggerFactory.getLogger(SpringAiAgentApplication.class);

    public static void main(String[] args) {
        SpringApplication.run(SpringAiAgentApplication.class, args);
    }

    @Bean
    CommandLineRunner runDemo(
            ChatClient.Builder chatClientBuilder,
            ToolCallbackProvider mcpToolProvider,
            BudgetCalcTools budgetCalcTools,
            ConfigurableApplicationContext context) {
        return args -> {
            try {
                // 1. 查看 Spring AI 通过 application.yml 自动从 Node.js MCP Server 发现的工具
                ToolCallback[] mcpCallbacks = mcpToolProvider.getToolCallbacks();
                String discoveredNames = Arrays.stream(mcpCallbacks)
                        .map(cb -> cb.getToolDefinition().name())
                        .reduce((a, b) -> a + ", " + b)
                        .orElse("(无)");

                System.out.println("============================================================");
                System.out.println("[Spring AI (Java 21)] 启动完成，已自动连接 Node.js MCP Server");
                System.out.println("[MCP 跨语言发现工具] " + discoveredNames);
                System.out.println("[Java 本地 @Tool]   calculateBufferedBudget");
                System.out.println("============================================================\n");

                // 2. 组装 ChatClient：同时挂载 MCP 工具（Node.js 进程）和本地 Java @Tool Bean
                ChatClient chatClient = chatClientBuilder
                        .defaultSystem("你是一个严谨的企业项目分析助手。请先调用工具读取文档，再调用预算计算工具计算含缓冲的最终预算，最后严格按要求的 JSON 结构返回结果。")
                        .defaultTools(mcpToolProvider, budgetCalcTools)
                        .build();

                String task = "读取工作区里的全部文档，算出基础总预算，并按 15% 的风险缓冲比例计算最终审批预算，同时整理所有高优先级待办事项。";
                System.out.println("用户任务: " + task + "\n");

                // 3. 一行触发：自动执行多轮 Tool Loop（跨 Node.js MCP + 本地 Java 方法），最终直接映射为 Java Record！
                ProjectReport report = chatClient.prompt()
                        .user(task)
                        .call()
                        .entity(ProjectReport.class);

                System.out.println("\n==================== Java 强类型 Record 结果 ====================");
                System.out.println("项目代号: " + report.projectCodeName());
                System.out.println("负责人:   " + report.owner());
                System.out.println("基础预算: " + report.baseBudgetCNY() + " 元");
                System.out.println("审批预算: " + report.bufferedBudgetCNY() + " 元 (含 15% 缓冲)");
                System.out.println("高优先级待办:");
                for (ProjectReport.TodoItem item : report.highPriorityTodos()) {
                    System.out.printf("  - %s | 负责人: %s | 截止: %s%n",
                            item.task(), item.assignee(), item.deadline());
                }
                System.out.println("=================================================================");
            } finally {
                // CLI 演示结束，优雅关闭 Spring 容器和 MCP 子进程
                SpringApplication.exit(context, () -> 0);
            }
        };
    }
}
