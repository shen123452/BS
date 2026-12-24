package com.glucose.analysis.algorithm;

import com.glucose.common.enums.Codes;
import com.glucose.config.JacksonConfig;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 短期 CGM 血糖时序预测（统一 5 分钟重采样 + 阻尼 Holt 双指数平滑，Damped Linear Trend）。
 * 仅适用于连续 CGM 序列；遇到 SMBG 或尾部连续有效点不足时明确降级，不强行外推。
 */
public final class GlucoseForecast {

    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");

    private static final int MIN_CONTINUOUS_POINTS = 8;
    private static final int MAX_WINDOW_POINTS = 48;
    private static final int MAX_HISTORY_PREVIEW = 16;
    private static final long MAX_GAP_SECONDS = 30 * 60L;
    private static final int STEP_MINUTES = 5;
    private static final int HORIZON_MINUTES = 60;
    private static final long STALE_THRESHOLD_MINUTES = 120;

    private static final double ALPHA = 0.45;
    private static final double BETA = 0.25;
    private static final double PHI = 0.85;
    private static final double MIN_GLUCOSE = 1.0;
    private static final double MAX_GLUCOSE = 33.3;
    private static final double SEVERE_LOW = 3.0;
    private static final double SEVERE_HIGH = 13.9;

    public static final String STATUS_READY = "READY";
    public static final String STATUS_INSUFFICIENT = "INSUFFICIENT_DATA";
    public static final String STATUS_NOT_APPLICABLE = "NOT_APPLICABLE";

    private static final String MODEL_NAME = "阻尼 Holt 双指数平滑 (5分钟重采样, α=0.45, β=0.25, φ=0.85)";
    private static final String DISCLAIMER =
            "基于近期连续 CGM 序列的阻尼双指数平滑（Holt）趋势推算，仅作趋势参考，不构成临床诊断或调药依据。";

    private GlucoseForecast() {}

    public record ObservedPoint(String time, double value) {}

    public record ForecastPoint(String time, int offsetMinutes, double predicted, double lower, double upper) {}

    public record Result(
            String dataSource,
            String dataKind,
            LocalDate startDate,
            LocalDate endDate,
            String status,
            List<String> reasonCodes,
            String modelName,
            int stepMinutes,
            int horizonMinutes,
            int usedPoints,
            String baseTime,
            Double latestGlucose,
            Double pred30Min,
            Double pred60Min,
            String trendDirection,
            String riskLevel,
            boolean severe,
            String riskNote,
            boolean stale,
            boolean isHistoricalWindow,
            Double mae,
            Double rmse,
            BigDecimal targetLow,
            BigDecimal targetHigh,
            List<ObservedPoint> history,
            List<ForecastPoint> predictions,
            String disclaimer,
            long dataRevision,
            long targetRevision,
            String algorithmVersion
    ) {}

    public static Result calculate(GlucoseStatistics.Summary summary, List<GlucoseStatistics.Point> points) {
        return calculate(summary, points, false, LocalDateTime.now(ZONE));
    }

    public static Result calculate(GlucoseStatistics.Summary summary, List<GlucoseStatistics.Point> points,
                                   boolean isHistoricalWindow, LocalDateTime now) {
        if (!Codes.SOURCE_CGM.equals(summary.dataSource())) {
            return empty(summary, STATUS_NOT_APPLICABLE, List.of("SMBG_NOT_TIME_BASED"), isHistoricalWindow);
        }
        if (points == null || points.isEmpty()) {
            return empty(summary, STATUS_INSUFFICIENT, List.of("NO_DATA"), isHistoricalWindow);
        }

        // 先按时间升序排序并按时间戳去重（避免乱序或同秒重复破坏分段）
        List<GlucoseStatistics.Point> ordered = sortAndDeduplicate(points);

        // 取尾部最新一段无缺测（相邻间隔 >0s 且 <=30 分钟）的连续 CGM 序列
        List<GlucoseStatistics.Point> segment = trailingContinuousSegment(ordered);
        if (segment.size() < MIN_CONTINUOUS_POINTS) {
            return empty(summary, STATUS_INSUFFICIENT, List.of("INSUFFICIENT_CONTINUOUS_POINTS"), isHistoricalWindow);
        }
        if (segment.size() > MAX_WINDOW_POINTS) {
            segment = segment.subList(segment.size() - MAX_WINDOW_POINTS, segment.size());
        }

        // 对 <=30 分钟不等间隔点线性重采样至统一 5 分钟网格（以最新采样点为右端点）
        double[] values = resampleToUniformGrid(segment, STEP_MINUTES, MAX_WINDOW_POINTS);
        if (values.length < 2) {
            return empty(summary, STATUS_INSUFFICIENT, List.of("INSUFFICIENT_CONTINUOUS_POINTS"), isHistoricalWindow);
        }

        // 阻尼 Holt 双指数平滑拟合，同时累计一步向前残差计算 MAE / RMSE 及自由度修正 sigma
        double level = values[0];
        double trend = values[1] - values[0];
        double absErrSum = 0.0;
        double sqErrSum = 0.0;
        int errCount = 0;

        for (int i = 1; i < values.length; i++) {
            double oneStepPred = level + PHI * trend;
            double err = values[i] - oneStepPred;
            if (i >= 2) {
                absErrSum += Math.abs(err);
                sqErrSum += err * err;
                errCount++;
            }
            double nextLevel = ALPHA * values[i] + (1.0 - ALPHA) * (level + PHI * trend);
            double nextTrend = BETA * (nextLevel - level) + (1.0 - BETA) * PHI * trend;
            level = nextLevel;
            trend = nextTrend;
        }

        double mae = errCount > 0 ? absErrSum / errCount : 0.0;
        double rmse = errCount > 0 ? Math.sqrt(sqErrSum / errCount) : 0.25;
        // 自由度修正（n - 2；若自由度不足 1 则保底 1）
        int dof = Math.max(1, errCount - 2);
        double dofSigma = errCount > 0 ? Math.sqrt(sqErrSum / dof) : 0.25;
        double sigma = Math.max(dofSigma, 0.20);

        GlucoseStatistics.Point latest = segment.get(segment.size() - 1);
        LocalDateTime baseTime = latest.time();
        double latestVal = latest.value().doubleValue();

        int steps = HORIZON_MINUTES / STEP_MINUTES; // 12 步 = 60 分钟，精确覆盖 +30/+60 分钟
        List<ForecastPoint> predictions = new ArrayList<>(steps);
        double phiSum = 0.0;
        double varFactor = 1.0; // ETS(A,Ad,N) 1 步方差系数 = 1
        double phiPartial = 0.0;
        Double pred30 = null;
        Double pred60 = null;

        for (int h = 1; h <= steps; h++) {
            phiSum += Math.pow(PHI, h);
            if (h > 1) {
                phiPartial += Math.pow(PHI, h - 1);
                double cj = ALPHA * (1.0 + BETA * phiPartial);
                varFactor += cj * cj;
            }
            int offsetMin = h * STEP_MINUTES;
            double rawPred = level + phiSum * trend;
            double halfWidth = Math.min(3.5, 1.96 * sigma * Math.sqrt(varFactor));
            // 先在未截断预测值上计算置信区间，再统一截断至 [1.0, 33.3]
            double pred = clamp(rawPred);
            double lower = clamp(rawPred - halfWidth);
            double upper = clamp(rawPred + halfWidth);
            double roundedPred = round2(pred);
            predictions.add(new ForecastPoint(
                    baseTime.plusMinutes(offsetMin).format(JacksonConfig.DATETIME),
                    offsetMin,
                    roundedPred,
                    round2(lower),
                    round2(upper)
            ));
            if (offsetMin == 30) {
                pred30 = roundedPred;
            }
            if (offsetMin == 60) {
                pred60 = roundedPred;
            }
        }

        if (pred30 == null && !predictions.isEmpty()) {
            pred30 = predictions.get(Math.min(5, predictions.size() - 1)).predicted();
        }
        if (pred60 == null && !predictions.isEmpty()) {
            pred60 = predictions.get(predictions.size() - 1).predicted();
        }

        double delta30 = pred30 - latestVal;
        double delta60 = pred60 - latestVal;
        String trendDirection = (delta30 >= 0.35 || delta60 >= 0.55)
                ? "RISING"
                : ((delta30 <= -0.35 || delta60 <= -0.55) ? "FALLING" : "STABLE");

        double lowBound = summary.targetLow() != null ? summary.targetLow().doubleValue() : 3.9;
        double highBound = summary.targetHigh() != null ? summary.targetHigh().doubleValue() : 10.0;

        // 检查全部预测步（不遗漏中间步极值），识别目标越界与严重阈值 (<3.0 / >13.9)
        double minPred = Double.POSITIVE_INFINITY;
        double maxPred = Double.NEGATIVE_INFINITY;
        for (ForecastPoint fp : predictions) {
            if (fp.predicted() < minPred) minPred = fp.predicted();
            if (fp.predicted() > maxPred) maxPred = fp.predicted();
        }
        boolean severeLow = minPred < SEVERE_LOW;
        boolean severeHigh = maxPred > SEVERE_HIGH;
        boolean severe = severeLow || severeHigh;

        String riskLevel;
        String riskNote;
        if (minPred < lowBound) {
            riskLevel = "LOW_RISK";
            riskNote = severeLow
                    ? "预测未来 60 分钟内可能跌破严重低血糖警戒线（<3.0 mmol/L），请立即关注并准备复测与应急处理"
                    : String.format("预测未来 60 分钟内可能低于目标下限（%.1f mmol/L），建议加强监测", lowBound);
        } else if (maxPred > highBound) {
            riskLevel = "HIGH_RISK";
            riskNote = severeHigh
                    ? "预测未来 60 分钟内可能高于严重高血糖警戒线（>13.9 mmol/L），请密切关注并及时复测"
                    : String.format("预测未来 60 分钟内可能高于目标上限（%.1f mmol/L），建议留意饮食与后续变化", highBound);
        } else {
            riskLevel = "IN_RANGE";
            riskNote = String.format("预测未来 60 分钟内整体位于目标范围（%.1f–%.1f mmol/L）内", lowBound, highBound);
        }

        LocalDateTime referenceNow = now != null ? now : LocalDateTime.now(ZONE);
        boolean stale = !isHistoricalWindow
                && Duration.between(baseTime, referenceNow).toMinutes() > STALE_THRESHOLD_MINUTES;

        int historyStart = Math.max(0, segment.size() - MAX_HISTORY_PREVIEW);
        List<ObservedPoint> history = new ArrayList<>(segment.size() - historyStart);
        for (int i = historyStart; i < segment.size(); i++) {
            var p = segment.get(i);
            history.add(new ObservedPoint(p.time().format(JacksonConfig.DATETIME), round2(p.value().doubleValue())));
        }

        return new Result(
                summary.dataSource(),
                summary.dataKind(),
                summary.startDate(),
                summary.endDate(),
                STATUS_READY,
                List.of(),
                MODEL_NAME,
                STEP_MINUTES,
                HORIZON_MINUTES,
                segment.size(),
                baseTime.format(JacksonConfig.DATETIME),
                round2(latestVal),
                pred30,
                pred60,
                trendDirection,
                riskLevel,
                severe,
                riskNote,
                stale,
                isHistoricalWindow,
                round2(mae),
                round2(rmse),
                summary.targetLow(),
                summary.targetHigh(),
                List.copyOf(history),
                List.copyOf(predictions),
                DISCLAIMER,
                summary.dataRevision(),
                summary.targetRevision(),
                summary.algorithmVersion()
        );
    }

    private static List<GlucoseStatistics.Point> sortAndDeduplicate(List<GlucoseStatistics.Point> points) {
        List<GlucoseStatistics.Point> sorted = points.stream()
                .filter(p -> p != null && p.time() != null && p.value() != null)
                .sorted(Comparator.comparing(GlucoseStatistics.Point::time))
                .toList();
        Map<LocalDateTime, GlucoseStatistics.Point> dedup = new LinkedHashMap<>(sorted.size());
        for (GlucoseStatistics.Point p : sorted) {
            dedup.put(p.time(), p);
        }
        return new ArrayList<>(dedup.values());
    }

    private static List<GlucoseStatistics.Point> trailingContinuousSegment(List<GlucoseStatistics.Point> points) {
        int end = points.size() - 1;
        int start = end;
        while (start > 0) {
            long gapSeconds = Duration.between(points.get(start - 1).time(), points.get(start).time()).getSeconds();
            if (gapSeconds <= 0 || gapSeconds > MAX_GAP_SECONDS) {
                break;
            }
            start--;
        }
        return points.subList(start, end + 1);
    }

    /**
     * 以 segment 末点为右端点，按固定 stepMinutes 向回生成等间隔时间网格并对观测点线性插值。
     * 若原序列本身就是精确 5 分钟等间隔，则结果与原序列完全一致。
     */
    static double[] resampleToUniformGrid(List<GlucoseStatistics.Point> segment, int stepMinutes, int maxPoints) {
        LocalDateTime firstTime = segment.get(0).time();
        LocalDateTime lastTime = segment.get(segment.size() - 1).time();
        long spanSeconds = Duration.between(firstTime, lastTime).getSeconds();
        long stepSeconds = stepMinutes * 60L;
        if (spanSeconds < stepSeconds) {
            // 跨度不足 1 个步长（如全部在 <5 分钟内高频采样）：退化为直接使用已排序观测值
            double[] raw = new double[segment.size()];
            for (int i = 0; i < segment.size(); i++) {
                raw[i] = segment.get(i).value().doubleValue();
            }
            return raw;
        }
        int gridCount = (int) Math.min(maxPoints, spanSeconds / stepSeconds + 1);
        double[] out = new double[gridCount];
        int obsIdx = 0;
        int obsLen = segment.size();
        for (int k = 0; k < gridCount; k++) {
            LocalDateTime target = lastTime.minusSeconds((long) (gridCount - 1 - k) * stepSeconds);
            while (obsIdx + 1 < obsLen && !segment.get(obsIdx + 1).time().isAfter(target)) {
                obsIdx++;
            }
            GlucoseStatistics.Point p0 = segment.get(obsIdx);
            if (obsIdx + 1 >= obsLen || !target.isAfter(p0.time())) {
                out[k] = p0.value().doubleValue();
            } else {
                GlucoseStatistics.Point p1 = segment.get(obsIdx + 1);
                long dt = Duration.between(p0.time(), p1.time()).getSeconds();
                long offset = Duration.between(p0.time(), target).getSeconds();
                double ratio = dt > 0 ? (double) offset / dt : 0.0;
                double v0 = p0.value().doubleValue();
                double v1 = p1.value().doubleValue();
                out[k] = v0 + (v1 - v0) * ratio;
            }
        }
        return out;
    }

    private static double clamp(double v) {
        return Math.max(MIN_GLUCOSE, Math.min(MAX_GLUCOSE, v));
    }

    private static double round2(double v) {
        return BigDecimal.valueOf(v).setScale(2, RoundingMode.HALF_UP).doubleValue();
    }

    private static Result empty(GlucoseStatistics.Summary summary, String status, List<String> reasons,
                                boolean isHistoricalWindow) {
        return new Result(
                summary.dataSource(),
                summary.dataKind(),
                summary.startDate(),
                summary.endDate(),
                status,
                List.copyOf(reasons),
                MODEL_NAME,
                0,
                HORIZON_MINUTES,
                0,
                null,
                null,
                null,
                null,
                null,
                null,
                false,
                null,
                false,
                isHistoricalWindow,
                null,
                null,
                summary.targetLow(),
                summary.targetHigh(),
                List.of(),
                List.of(),
                DISCLAIMER,
                summary.dataRevision(),
                summary.targetRevision(),
                summary.algorithmVersion()
        );
    }
}
