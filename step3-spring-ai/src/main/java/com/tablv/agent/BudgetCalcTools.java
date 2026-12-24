package com.tablv.agent;

import java.math.BigDecimal;
import java.math.RoundingMode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

/**
 * 演示 Spring AI 最地道的本地工具写法：
 * 普通 Spring Bean + @Tool 注解，Spring 自动扫描参数类型生成 JSON Schema，
 * 模型请求调用时自动反序列化并执行。
 */
@Component
public class BudgetCalcTools {

    private static final Logger log = LoggerFactory.getLogger(BudgetCalcTools.class);

    @Tool(description = "按给定的预算总额和预留风险比例（例如 15 表示 15%），精确计算含风险缓冲后的最终审批预算（人民币元）")
    public String calculateBufferedBudget(
            @ToolParam(description = "基础总预算金额（人民币元）") double baseBudget,
            @ToolParam(description = "风险缓冲百分比，例如 15 代表 15%") double bufferPercent) {
        log.info("[Java @Tool 被模型调用] calculateBufferedBudget(baseBudget={}, bufferPercent={}%)",
                baseBudget, bufferPercent);
        BigDecimal base = BigDecimal.valueOf(baseBudget);
        BigDecimal multiplier = BigDecimal.ONE.add(
                BigDecimal.valueOf(bufferPercent).divide(BigDecimal.valueOf(100), 4, RoundingMode.HALF_UP));
        BigDecimal total = base.multiply(multiplier).setScale(2, RoundingMode.HALF_UP);
        return "基础预算=" + base + "元，缓冲比例=" + bufferPercent + "%，最终审批预算=" + total + "元";
    }
}
