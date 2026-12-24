package com.glucose.job;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.glucose.common.enums.Codes;
import com.glucose.config.AppProperties;
import com.glucose.glucose.entity.GlucoseImportBatch;
import com.glucose.glucose.mapper.GlucoseImportBatchMapper;
import com.glucose.knowledge.entity.KbDocument;
import com.glucose.knowledge.mapper.KbDocumentMapper;
import com.glucose.qa.entity.QaMessage;
import com.glucose.qa.mapper.QaMessageMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 统一后台维护定时任务：
 * 1. 超时预检批次条件置 EXPIRED（防并发覆盖 CONFIRMED）；
 * 2. 清理过期导入临时文件（保留未过期批次的 .csv 与近期批次查看所需的 .errors.json）；
 * 3. 恢复进程中断遗留的问答 PROCESSING 占位（统一设 degraded=1）；
 * 4. 恢复超时（>10 分钟）卡在 BUILDING 态的知识库文档。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class CleanupJobs {

    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final Pattern BATCH_FILE = Pattern.compile("^batch-(\\d+)\\.(csv|errors\\.json)$");

    private final GlucoseImportBatchMapper batchMapper;
    private final QaMessageMapper messageMapper;
    private final KbDocumentMapper kbDocumentMapper;
    private final AppProperties props;

    /** 过期预检批次条件置 EXPIRED 并清理其 .csv 临时文件(每 5 分钟)。 */
    @Scheduled(fixedDelay = 300_000, initialDelay = 60_000)
    public void expireBatches() {
        LocalDateTime now = LocalDateTime.now(ZONE);
        List<GlucoseImportBatch> expired = batchMapper.selectList(Wrappers.<GlucoseImportBatch>lambdaQuery()
                .eq(GlucoseImportBatch::getStatus, Codes.BATCH_READY)
                .lt(GlucoseImportBatch::getExpiresAt, now)
                .last("LIMIT 200"));
        int transitioned = 0;
        for (GlucoseImportBatch batch : expired) {
            // 条件更新，避免并发刚被确认的 CONFIRMED 批次被覆盖回 EXPIRED
            int updated = batchMapper.update(null, Wrappers.<GlucoseImportBatch>lambdaUpdate()
                    .eq(GlucoseImportBatch::getId, batch.getId())
                    .eq(GlucoseImportBatch::getStatus, Codes.BATCH_READY)
                    .set(GlucoseImportBatch::getStatus, Codes.BATCH_EXPIRED));
            if (updated == 1) {
                transitioned++;
                deleteCsvOnly(batch);
            }
        }
        if (transitioned > 0) {
            log.info("expired {} import batches", transitioned);
        }
    }

    /** 进程中断留下的 PROCESSING 占位超时（>2 分钟）统一标 FAILED 且 degraded=1(每分钟)。 */
    @Scheduled(fixedDelay = 60_000, initialDelay = 30_000)
    public void recoverQaPlaceholders() {
        LocalDateTime cutoff = LocalDateTime.now(ZONE).minusMinutes(2);
        int recovered = messageMapper.update(null, Wrappers.<QaMessage>lambdaUpdate()
                .eq(QaMessage::getRole, "assistant")
                .eq(QaMessage::getStatus, "PROCESSING")
                .lt(QaMessage::getUpdatedAt, cutoff)
                .set(QaMessage::getStatus, "FAILED")
                .set(QaMessage::getFailureReason, "INTERRUPTED")
                .set(QaMessage::getDegraded, 1));
        if (recovered > 0) {
            log.info("recovered {} stuck qa placeholders", recovered);
        }
    }

    /** 恢复因异常重启超过 10 分钟仍卡在 BUILDING 状态的知识文档(每 5 分钟)。 */
    @Scheduled(fixedDelay = 300_000, initialDelay = 90_000)
    public void recoverStuckKbIndexing() {
        LocalDateTime cutoff = LocalDateTime.now(ZONE).minusMinutes(10);
        int recovered = kbDocumentMapper.update(null, Wrappers.<KbDocument>lambdaUpdate()
                .eq(KbDocument::getIndexStatus, "BUILDING")
                .lt(KbDocument::getUpdatedAt, cutoff)
                .set(KbDocument::getIndexStatus, "FAILED"));
        if (recovered > 0) {
            log.warn("recovered {} stuck kb documents from BUILDING to FAILED", recovered);
        }
    }

    /** 导入临时目录清理：仅清理已过期批次的 .csv 及超过 24 小时的 .errors.json 与孤儿文件(每小时)。 */
    @Scheduled(fixedDelay = 3_600_000, initialDelay = 120_000)
    public void cleanImportTemp() {
        Path dir = Paths.get(props.getImportCfg().getTempDir()).toAbsolutePath().normalize();
        if (!Files.exists(dir)) {
            return;
        }
        LocalDateTime now = LocalDateTime.now(ZONE);
        // 清理已过期且超过 1 小时的批次文件（有错误的 .errors.json 保留 24 小时方便复查）
        List<GlucoseImportBatch> staleBatches = batchMapper.selectList(Wrappers.<GlucoseImportBatch>lambdaQuery()
                .lt(GlucoseImportBatch::getExpiresAt, now.minusHours(1))
                .isNotNull(GlucoseImportBatch::getTempFileKey)
                .last("LIMIT 200"));
        for (GlucoseImportBatch batch : staleBatches) {
            boolean keepErrors = (batch.getErrorRows() != null && batch.getErrorRows() > 0
                    || batch.getConflictRows() != null && batch.getConflictRows() > 0)
                    && batch.getExpiresAt().isAfter(now.minusHours(24));
            try {
                Files.deleteIfExists(dir.resolve("batch-" + batch.getId() + ".csv"));
                if (!keepErrors) {
                    Files.deleteIfExists(dir.resolve("batch-" + batch.getId() + ".errors.json"));
                    batchMapper.update(null, Wrappers.<GlucoseImportBatch>lambdaUpdate()
                            .eq(GlucoseImportBatch::getId, batch.getId())
                            .set(GlucoseImportBatch::getTempFileKey, null));
                }
            } catch (IOException e) {
                log.warn("failed to clean temp files for batch {}: {}", batch.getId(), e.getMessage());
            }
        }

        // 查询当前仍未过期的批次 ID，避免误删有效批次的临时文件或 .errors.json
        Set<Long> protectedBatchIds = new HashSet<>();
        for (GlucoseImportBatch active : batchMapper.selectList(Wrappers.<GlucoseImportBatch>lambdaQuery()
                .select(GlucoseImportBatch::getId)
                .ge(GlucoseImportBatch::getExpiresAt, now.minusHours(24)))) {
            protectedBatchIds.add(active.getId());
        }

        long orphanCsvCutoff = System.currentTimeMillis() - 7_200_000L;     // 2 小时
        long orphanErrCutoff = System.currentTimeMillis() - 86_400_000L;    // 24 小时
        try (var files = Files.list(dir)) {
            files.filter(Files::isRegularFile).forEach(f -> {
                try {
                    String name = f.getFileName().toString();
                    Matcher m = BATCH_FILE.matcher(name);
                    if (m.matches()) {
                        long batchId = Long.parseLong(m.group(1));
                        boolean isErrorFile = "errors.json".equals(m.group(2));
                        if (protectedBatchIds.contains(batchId)) {
                            return;
                        }
                        long cutoffMs = isErrorFile ? orphanErrCutoff : orphanCsvCutoff;
                        if (Files.getLastModifiedTime(f).toMillis() < cutoffMs) {
                            Files.deleteIfExists(f);
                        }
                    } else if (Files.getLastModifiedTime(f).toMillis() < orphanCsvCutoff) {
                        Files.deleteIfExists(f);
                    }
                } catch (IOException ignored) {
                }
            });
        } catch (IOException e) {
            log.warn("import temp cleanup failed: {}", e.getMessage());
        }
    }

    private void deleteCsvOnly(GlucoseImportBatch batch) {
        if (batch.getTempFileKey() == null) {
            return;
        }
        Path dir = Paths.get(props.getImportCfg().getTempDir()).toAbsolutePath().normalize();
        try {
            Files.deleteIfExists(dir.resolve(batch.getTempFileKey()));
        } catch (IOException ignored) {
        }
    }
}
