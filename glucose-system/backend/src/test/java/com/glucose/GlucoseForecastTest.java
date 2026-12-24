package com.glucose;

import com.glucose.analysis.algorithm.GlucoseForecast;
import com.glucose.analysis.algorithm.GlucoseStatistics;
import com.glucose.common.enums.Codes;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class GlucoseForecastTest {

    private static GlucoseStatistics.Summary cgmSummary(List<GlucoseStatistics.Point> points) {
        LocalDate start = LocalDate.of(2026, 12, 1);
        LocalDate end = LocalDate.of(2026, 12, 15);
        return GlucoseStatistics.summarize(
                Codes.SOURCE_CGM, Codes.KIND_REAL, points, start, end,
                new BigDecimal("3.9"), new BigDecimal("10.0"), List.of(), 1L, 1L);
    }

    @Test
    void smbgReturnsNotApplicable() {
        var summary = GlucoseStatistics.summarize(
                Codes.SOURCE_SMBG, Codes.KIND_REAL, List.of(),
                LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 15),
                new BigDecimal("3.9"), new BigDecimal("10.0"), List.of(), 1L, 1L);
        assertNull(summary.targetLow());
        assertNull(summary.targetHigh());
        var result = GlucoseForecast.calculate(summary, List.of());
        assertEquals(GlucoseForecast.STATUS_NOT_APPLICABLE, result.status());
        assertTrue(result.reasonCodes().contains("SMBG_NOT_TIME_BASED"));
        assertTrue(result.predictions().isEmpty());
    }

    @Test
    void trailingGapBreaksSegmentAndDegradesWhenInsufficient() {
        List<GlucoseStatistics.Point> points = new ArrayList<>();
        LocalDateTime t0 = LocalDateTime.of(2026, 12, 14, 8, 0);
        // 10 points, then a 90-minute gap, then only 4 trailing points (< 8)
        for (int i = 0; i < 10; i++) {
            points.add(new GlucoseStatistics.Point(t0.plusMinutes(i * 5L), BigDecimal.valueOf(6.0), null));
        }
        LocalDateTime t1 = t0.plusMinutes(140);
        for (int i = 0; i < 4; i++) {
            points.add(new GlucoseStatistics.Point(t1.plusMinutes(i * 5L), BigDecimal.valueOf(6.5), null));
        }
        var result = GlucoseForecast.calculate(cgmSummary(points), points);
        assertEquals(GlucoseForecast.STATUS_INSUFFICIENT, result.status());
        assertTrue(result.reasonCodes().contains("INSUFFICIENT_CONTINUOUS_POINTS"));
    }

    @Test
    void dampedHoltForecastsRisingCgmWithinPhysiologicalBounds() {
        List<GlucoseStatistics.Point> points = new ArrayList<>();
        LocalDateTime t0 = LocalDateTime.of(2026, 12, 14, 12, 0);
        // 16 consecutive 5-min CGM readings rising gently from 6.0 to 9.0 mmol/L
        for (int i = 0; i < 16; i++) {
            double v = 6.0 + i * 0.2;
            points.add(new GlucoseStatistics.Point(t0.plusMinutes(i * 5L), BigDecimal.valueOf(v), null));
        }
        LocalDateTime now = t0.plusMinutes(15 * 5L + 10);
        var result = GlucoseForecast.calculate(cgmSummary(points), points, false, now);
        assertEquals(GlucoseForecast.STATUS_READY, result.status());
        assertEquals(5, result.stepMinutes());
        assertEquals(12, result.predictions().size());
        assertEquals(30, result.predictions().get(5).offsetMinutes());
        assertEquals(60, result.predictions().get(11).offsetMinutes());
        assertEquals(result.predictions().get(5).predicted(), result.pred30Min());
        assertEquals(result.predictions().get(11).predicted(), result.pred60Min());
        assertEquals("RISING", result.trendDirection());
        assertFalse(result.stale());
        assertFalse(result.isHistoricalWindow());
        assertTrue(result.pred30Min() > result.latestGlucose());
        assertTrue(result.pred60Min() >= result.pred30Min());
        assertTrue(result.pred60Min() <= 33.3);
        assertNotNull(result.mae());
        assertNotNull(result.rmse());
        assertNotNull(result.riskNote());
        for (var p : result.predictions()) {
            assertTrue(p.lower() >= 1.0);
            assertTrue(p.upper() <= 33.3);
            assertTrue(p.lower() <= p.predicted());
            assertTrue(p.predicted() <= p.upper());
        }
    }

    @Test
    void unequalGapsWithin30MinAreResampledWithoutSlopeOvershoot() {
        List<GlucoseStatistics.Point> points = new ArrayList<>();
        LocalDateTime t0 = LocalDateTime.of(2026, 12, 14, 10, 0);
        // 真实线性斜率：每 5 分钟上涨 0.1 mmol/L，中间夹杂 25 分钟间隔（总上升 0.5 mmol/L）
        long[] minutes = {0, 5, 10, 15, 20, 25, 50, 55, 60, 65};
        for (long m : minutes) {
            double v = 6.0 + (m / 5.0) * 0.1;
            points.add(new GlucoseStatistics.Point(t0.plusMinutes(m), BigDecimal.valueOf(v), null));
        }
        // 故意打乱输入顺序验证内部排序鲁棒性
        List<GlucoseStatistics.Point> shuffled = new ArrayList<>(points);
        Collections.reverse(shuffled);
        var result = GlucoseForecast.calculate(cgmSummary(points), shuffled, false, t0.plusMinutes(70));
        assertEquals(GlucoseForecast.STATUS_READY, result.status());
        assertEquals(5, result.stepMinutes());
        // 若未重采样，25 分钟跳升 0.5 会被错当 5 分钟斜率导致 +60m 过冲 > 10.5；重采样后应温和落于 ~7.7-8.6
        assertTrue(result.pred60Min() < 9.0, "Resampled pred60Min should not overshoot: " + result.pred60Min());
        assertTrue(result.pred30Min() > result.latestGlucose());
    }

    @Test
    void subMinuteIntervalsDoNotBreakSegmentAndSevereHypoSetsSevereFlag() {
        List<GlucoseStatistics.Point> points = new ArrayList<>();
        LocalDateTime t0 = LocalDateTime.of(2026, 12, 14, 14, 0);
        // 包含一条 45 秒间隔记录，且序列急速下降至严重低血糖（<3.0）
        for (int i = 0; i < 9; i++) {
            double v = 5.6 - i * 0.3;
            points.add(new GlucoseStatistics.Point(t0.plusMinutes(i * 5L), BigDecimal.valueOf(v), null));
        }
        points.add(new GlucoseStatistics.Point(t0.plusMinutes(40).plusSeconds(45), new BigDecimal("3.1"), null));
        LocalDateTime staleNow = t0.plusHours(5);
        var result = GlucoseForecast.calculate(cgmSummary(points), points, false, staleNow);
        assertEquals(GlucoseForecast.STATUS_READY, result.status());
        assertEquals("LOW_RISK", result.riskLevel());
        assertTrue(result.severe(), "Predicted dip <3.0 should flag severe=true");
        assertTrue(result.stale(), "Real-time query >2h after baseTime should flag stale=true");
        assertFalse(result.isHistoricalWindow());

        // 历史窗口查询应设置 isHistoricalWindow=true, stale=false
        var historical = GlucoseForecast.calculate(cgmSummary(points), points, true, staleNow);
        assertTrue(historical.isHistoricalWindow());
        assertFalse(historical.stale());
    }
}
