package com.glucose.glucose.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.glucose.alert.entity.AlertRule;
import com.glucose.alert.service.AlertService;
import com.glucose.analysis.service.AnalysisService;
import com.glucose.common.api.ErrorCode;
import com.glucose.common.enums.Codes;
import com.glucose.common.exception.BusinessException;
import com.glucose.config.AppProperties;
import com.glucose.config.JacksonConfig;
import com.glucose.glucose.entity.GlucoseImportBatch;
import com.glucose.glucose.entity.GlucoseRecord;
import com.glucose.glucose.mapper.GlucoseImportBatchMapper;
import com.glucose.glucose.mapper.GlucoseRecordMapper;
import com.glucose.patient.mapper.PatientProfileMapper;
import com.glucose.security.LoginUser;
import com.glucose.system.service.AuditService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * CGM 标准 CSV 导入(§6.5):固定表头 measured_at/glucose_mmol,5 分钟网格,
 * ≤10000 行、≤5MB;预检→确认→撤销,批次可追溯;相同 requestId 幂等。
 */
@Slf4j
@Service
public class CgmImportService {

    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter TS = JacksonConfig.DATETIME;
    private static final int MAX_ROWS = 10000;
    private static final int ERROR_DETAIL_LIMIT = 100;
    private static final int INSERT_BATCH_SIZE = 500;

    private final GlucoseImportBatchMapper batchMapper;
    private final GlucoseRecordMapper recordMapper;
    private final PatientProfileMapper profileMapper;
    private final AlertService alertService;
    private final AuditService auditService;
    private final AppProperties props;
    private final ObjectMapper objectMapper;
    private final PlatformTransactionManager transactionManager;
    private final AnalysisService analysisService;

    @Autowired
    public CgmImportService(GlucoseImportBatchMapper batchMapper, GlucoseRecordMapper recordMapper,
                            PatientProfileMapper profileMapper, AlertService alertService,
                            AuditService auditService, AppProperties props, ObjectMapper objectMapper,
                            PlatformTransactionManager transactionManager, AnalysisService analysisService) {
        this.batchMapper = batchMapper;
        this.recordMapper = recordMapper;
        this.profileMapper = profileMapper;
        this.alertService = alertService;
        this.auditService = auditService;
        this.props = props;
        this.objectMapper = objectMapper;
        this.transactionManager = transactionManager;
        this.analysisService = analysisService;
    }

    public CgmImportService(GlucoseImportBatchMapper batchMapper, GlucoseRecordMapper recordMapper,
                            PatientProfileMapper profileMapper, AlertService alertService,
                            AuditService auditService, AppProperties props, ObjectMapper objectMapper) {
        this(batchMapper, recordMapper, profileMapper, alertService, auditService, props, objectMapper, null, null);
    }

    public record ImportError(int line, String field, String reason) {
    }

    public record PreviewVO(String batchId, String status, int totalRows, int validRows, int duplicateRows,
                            int conflictRows, int errorRows, List<ImportError> errors, String expiresAt) {
    }

    public record BatchVO(String id, String status, int totalRows, int validRows, int duplicateRows,
                          int conflictRows, int errorRows, int insertedRows, String startAt, String endAt,
                          String expiresAt, String createdAt, List<ImportError> errors) {
    }

    private record ParsedRow(int line, LocalDateTime time, BigDecimal value) {
    }

    /* ================= 模板 ================= */

    public byte[] template() {
        return """
                measured_at,glucose_mmol
                2026-10-18 00:00:00,8.1
                2026-10-18 00:05:00,8.3
                2026-10-18 00:10:00,8.2
                """.getBytes(StandardCharsets.UTF_8);
    }

    /* ================= 预检 ================= */

    @Transactional
    public PreviewVO preview(LoginUser user, MultipartFile file, String requestId) {
        if (requestId == null || requestId.isBlank() || requestId.length() > 36) {
            throw new BusinessException(ErrorCode.PARAM_ERROR, "requestId 长度须为 1–36 字符");
        }
        long patientId = user.userId();
        profileMapper.requireLock(patientId);
        // 相同 requestId 幂等:返回原批次
        GlucoseImportBatch existing = batchMapper.selectOne(Wrappers.<GlucoseImportBatch>lambdaQuery()
                .eq(GlucoseImportBatch::getPatientId, patientId)
                .eq(GlucoseImportBatch::getRequestId, requestId));
        if (existing != null) {
            return new PreviewVO(String.valueOf(existing.getId()), existing.getStatus(),
                    existing.getTotalRows(), existing.getValidRows(), existing.getDuplicateRows(),
                    existing.getConflictRows(), existing.getErrorRows(), loadErrors(existing),
                    existing.getExpiresAt().format(TS));
        }
        if (file == null || file.isEmpty()) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "请选择 CSV 文件");
        }
        if (file.getSize() > 5L * 1024 * 1024) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "单批文件不能超过 5 MB");
        }
        String originalName = sanitizeOriginalName(file.getOriginalFilename());
        if (!originalName.toLowerCase(Locale.ROOT).endsWith(".csv")) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "仅支持 .csv 文件");
        }
        String content;
        try {
            content = new String(file.getBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "文件读取失败");
        }
        if (content.startsWith("\uFEFF")) {
            content = content.substring(1);
        }
        String sha256 = sha256Hex(content.getBytes(StandardCharsets.UTF_8));
        String[] lines = content.split("\r?\n");
        if (lines.length < 2) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "文件缺少数据行");
        }
        if (!"measured_at,glucose_mmol".equalsIgnoreCase(lines[0].trim())) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "表头必须为 measured_at,glucose_mmol");
        }

        String dataKind = GlucoseService.kindOf(user);
        LocalDateTime now = LocalDateTime.now(ZONE);
        LocalDateTime maxAllowedTime = now.plusMinutes(5);

        List<ImportError> errors = new ArrayList<>();
        List<ParsedRow> formatValidRows = new ArrayList<>();
        int totalRows = 0;
        int errorRows = 0;

        for (int i = 1; i < lines.length; i++) {
            String line = lines[i].trim();
            if (line.isEmpty()) {
                continue; // 空行不计入 totalRows
            }
            totalRows++;
            if (totalRows > MAX_ROWS) {
                throw new BusinessException(ErrorCode.FILE_INVALID, "单批最多 " + MAX_ROWS + " 行数据");
            }
            String[] parts = line.split(",");
            if (parts.length != 2) {
                errorRows++;
                errors.add(new ImportError(i + 1, "row", "行列数不为 2"));
                continue;
            }
            LocalDateTime time;
            try {
                time = LocalDateTime.parse(parts[0].trim(), TS);
            } catch (Exception e) {
                errorRows++;
                errors.add(new ImportError(i + 1, "measured_at", "时间格式须为 yyyy-MM-dd HH:mm:ss"));
                continue;
            }
            if (time.getSecond() != 0 || time.getMinute() % 5 != 0) {
                errorRows++;
                errors.add(new ImportError(i + 1, "measured_at", "时间须为 5 分钟网格(分钟为 5 的倍数,秒为 00)"));
                continue;
            }
            if (time.isAfter(maxAllowedTime)) {
                errorRows++;
                errors.add(new ImportError(i + 1, "measured_at", "测量时间不能超过当前时间 5 分钟"));
                continue;
            }
            BigDecimal value;
            try {
                value = new BigDecimal(parts[1].trim());
            } catch (Exception e) {
                errorRows++;
                errors.add(new ImportError(i + 1, "glucose_mmol", "数值格式错误"));
                continue;
            }
            try {
                GlucoseService.validateGlucose(value);
            } catch (BusinessException e) {
                errorRows++;
                errors.add(new ImportError(i + 1, "glucose_mmol", e.getMessage()));
                continue;
            }
            formatValidRows.add(new ParsedRow(i + 1, time, value));
        }

        if (totalRows == 0) {
            throw new BusinessException(ErrorCode.FILE_INVALID, "文件缺少数据行");
        }

        // 批量查重（单次区间查询替代逐行 selectOne N+1）
        Map<LocalDateTime, BigDecimal> existingMap = loadExistingCgmMap(patientId, dataKind, formatValidRows);

        Map<LocalDateTime, BigDecimal> parsed = new LinkedHashMap<>();
        int validRows = 0;
        int duplicateRows = 0;
        int conflictRows = 0;
        LocalDateTime minValidTime = null;
        LocalDateTime maxValidTime = null;

        for (ParsedRow row : formatValidRows) {
            validRows++;
            if (minValidTime == null || row.time().isBefore(minValidTime)) minValidTime = row.time();
            if (maxValidTime == null || row.time().isAfter(maxValidTime)) maxValidTime = row.time();
            BigDecimal prev = parsed.get(row.time());
            if (prev != null) {
                if (prev.compareTo(row.value()) == 0) {
                    duplicateRows++;
                } else {
                    conflictRows++;
                    errors.add(new ImportError(row.line(), "glucose_mmol", "文件内同一时间存在不同数值"));
                }
                continue;
            }
            BigDecimal dbValue = existingMap.get(row.time());
            if (dbValue != null) {
                if (dbValue.compareTo(row.value()) == 0) {
                    duplicateRows++;
                } else {
                    conflictRows++;
                    errors.add(new ImportError(row.line(), "glucose_mmol",
                            "与已有记录(" + dbValue + " mmol/L)时间相同但数值不同"));
                }
                continue;
            }
            parsed.put(row.time(), row.value());
        }

        String status = (errorRows > 0 || conflictRows > 0) ? Codes.BATCH_REJECTED : Codes.BATCH_READY;

        GlucoseImportBatch batch = new GlucoseImportBatch();
        batch.setPatientId(patientId);
        batch.setRequestId(requestId);
        batch.setFileSha256(sha256);
        batch.setOriginalName(originalName);
        batch.setDataSource(Codes.SOURCE_CGM);
        batch.setDataKind(dataKind);
        batch.setSampleIntervalMinutes(5);
        batch.setStatus(status);
        batch.setTotalRows(totalRows);
        batch.setValidRows(validRows);
        batch.setDuplicateRows(duplicateRows);
        batch.setConflictRows(conflictRows);
        batch.setErrorRows(errorRows);
        batch.setInsertedRows(0);
        batch.setExpiresAt(now.plusMinutes(props.getImportCfg().getPreviewExpireMinutes()));
        batch.setStartAt(parsed.isEmpty() ? minValidTime : parsed.keySet().stream().min(LocalDateTime::compareTo).orElse(minValidTime));
        batch.setEndAt(parsed.isEmpty() ? maxValidTime : parsed.keySet().stream().max(LocalDateTime::compareTo).orElse(maxValidTime));
        batchMapper.insert(batch);
        saveTemp(batch, content, errors);
        return new PreviewVO(String.valueOf(batch.getId()), batch.getStatus(), batch.getTotalRows(),
                batch.getValidRows(), batch.getDuplicateRows(), batch.getConflictRows(),
                batch.getErrorRows(), cap(errors), batch.getExpiresAt().format(TS));
    }

    /* ================= 批次查询 ================= */

    public BatchVO getBatch(LoginUser user, long batchId) {
        GlucoseImportBatch batch = requireOwnBatch(user, batchId);
        return new BatchVO(String.valueOf(batch.getId()), batch.getStatus(), batch.getTotalRows(),
                batch.getValidRows(), batch.getDuplicateRows(), batch.getConflictRows(),
                batch.getErrorRows(), batch.getInsertedRows(),
                batch.getStartAt() == null ? "" : batch.getStartAt().format(TS),
                batch.getEndAt() == null ? "" : batch.getEndAt().format(TS),
                batch.getExpiresAt().format(TS),
                batch.getCreatedAt().format(TS),
                loadErrors(batch));
    }

    public List<BatchVO> listBatches(LoginUser user) {
        return batchMapper.selectList(Wrappers.<GlucoseImportBatch>lambdaQuery()
                .eq(GlucoseImportBatch::getPatientId, user.userId())
                .orderByDesc(GlucoseImportBatch::getCreatedAt))
                .stream().map(b -> new BatchVO(String.valueOf(b.getId()), b.getStatus(), b.getTotalRows(),
                        b.getValidRows(), b.getDuplicateRows(), b.getConflictRows(), b.getErrorRows(),
                        b.getInsertedRows(),
                        b.getStartAt() == null ? "" : b.getStartAt().format(TS),
                        b.getEndAt() == null ? "" : b.getEndAt().format(TS),
                        b.getExpiresAt().format(TS),
                        b.getCreatedAt().format(TS),
                        List.<ImportError>of()))
                .toList();
    }

    /* ================= 确认 ================= */

    @Transactional
    public BatchVO confirm(LoginUser user, long batchId) {
        profileMapper.requireLock(user.userId());
        GlucoseImportBatch batch = requireOwnBatch(user, batchId);
        if (Codes.BATCH_CONFIRMED.equals(batch.getStatus()) || Codes.BATCH_NO_CHANGE.equals(batch.getStatus())) {
            return getBatch(user, batchId); // 重复确认返回原结果
        }
        if (Codes.BATCH_REVOKED.equals(batch.getStatus()) || Codes.BATCH_EXPIRED.equals(batch.getStatus())
                || Codes.BATCH_REJECTED.equals(batch.getStatus())) {
            throw new BusinessException(ErrorCode.BATCH_NOT_CONFIRMABLE, "批次已" + batch.getStatus() + ",不能确认");
        }
        LocalDateTime now = LocalDateTime.now(ZONE);
        if (now.isAfter(batch.getExpiresAt())) {
            // 独立新事务落库 EXPIRED，防止抛出 BusinessException 时被外层事务回滚
            markExpiredInNewTx(batch.getId());
            throw new BusinessException(ErrorCode.IMPORT_REPREVIEW_REQUIRED, "预检已过期,请重新上传预检");
        }
        if (batch.getErrorRows() > 0 || batch.getConflictRows() > 0) {
            throw new BusinessException(ErrorCode.BATCH_NOT_CONFIRMABLE, "存在错误或冲突行,不能确认");
        }
        String content = readTempContent(batch);
        if (!sha256Hex(content.getBytes(StandardCharsets.UTF_8)).equals(batch.getFileSha256())) {
            throw new BusinessException(ErrorCode.IMPORT_REPREVIEW_REQUIRED, "文件内容已变化,请重新预检");
        }

        // 确认前批量重新核对已有点;有变化需重新预检
        List<String[]> rows = parseRows(content);
        List<ParsedRow> parsedRows = new ArrayList<>(rows.size());
        for (int i = 0; i < rows.size(); i++) {
            String[] parts = rows.get(i);
            parsedRows.add(new ParsedRow(i + 2, LocalDateTime.parse(parts[0].trim(), TS), new BigDecimal(parts[1].trim())));
        }
        Map<LocalDateTime, BigDecimal> existingMap = loadExistingCgmMap(user.userId(), batch.getDataKind(), parsedRows);

        int recheckConflict = 0;
        Map<LocalDateTime, BigDecimal> toInsert = new TreeMap<>();
        for (ParsedRow row : parsedRows) {
            BigDecimal dbValue = existingMap.get(row.time());
            if (dbValue != null) {
                if (dbValue.compareTo(row.value()) != 0) {
                    recheckConflict++;
                }
                continue;
            }
            toInsert.put(row.time(), row.value());
        }
        if (recheckConflict > 0) {
            throw new BusinessException(ErrorCode.IMPORT_REPREVIEW_REQUIRED,
                    "已有记录发生变化(" + recheckConflict + " 处冲突),请重新预检");
        }

        // 预加载全局预警规则（仅查 1 次，杜绝循环内 N+1）并分批写入
        List<AlertRule> rules = alertService.loadGlobalRules();
        List<GlucoseRecord> recordsToSave = new ArrayList<>(toInsert.size());
        for (Map.Entry<LocalDateTime, BigDecimal> entry : toInsert.entrySet()) {
            GlucoseRecord record = new GlucoseRecord();
            record.setPatientId(user.userId());
            record.setMeasuredAt(entry.getKey());
            record.setGlucoseMmol(entry.getValue());
            record.setDataSource(Codes.SOURCE_CGM);
            record.setIngestMethod(Codes.INGEST_CSV);
            record.setDataKind(batch.getDataKind());
            record.setSampleIntervalMinutes(5);
            record.setBatchId(batch.getId());
            record.setRiskFlag(alertService.classify(entry.getValue(), rules).flag().name());
            recordsToSave.add(record);
        }

        int inserted = 0;
        try {
            for (int start = 0; start < recordsToSave.size(); start += INSERT_BATCH_SIZE) {
                int end = Math.min(recordsToSave.size(), start + INSERT_BATCH_SIZE);
                List<GlucoseRecord> sub = recordsToSave.subList(start, end);
                recordMapper.insertBatch(sub);
                inserted += sub.size();
            }
        } catch (DuplicateKeyException e) {
            throw new BusinessException(ErrorCode.IMPORT_REPREVIEW_REQUIRED, "已有记录发生变化，请重新预检");
        }

        batch.setInsertedRows(inserted);
        batch.setConfirmedAt(now);
        batch.setStatus(inserted == 0 ? Codes.BATCH_NO_CHANGE : Codes.BATCH_CONFIRMED);
        batchMapper.updateById(batch);
        if (inserted > 0) {
            LocalDateTime minT = ((TreeMap<LocalDateTime, BigDecimal>) toInsert).firstKey();
            LocalDateTime maxT = ((TreeMap<LocalDateTime, BigDecimal>) toInsert).lastKey();
            // 导入产生的事件标历史,不作实时提醒
            alertService.recomputeAfterChange(user.userId(), Codes.SOURCE_CGM, batch.getDataKind(), true, minT, maxT);
            profileMapper.bumpDataRevision(user.userId());
            if (analysisService != null) {
                analysisService.evictPatientCache(user.userId());
            }
        }
        auditService.record(user.userId(), "glucose.import.confirm", "glucose_import_batch",
                String.valueOf(batch.getId()), "确认 CGM 导入批次,新增 " + inserted + " 条", null);
        return getBatch(user, batchId);
    }

    /* ================= 撤销 ================= */

    @Transactional
    public BatchVO revoke(LoginUser user, long batchId) {
        profileMapper.requireLock(user.userId());
        GlucoseImportBatch batch = requireOwnBatch(user, batchId);
        if (Codes.BATCH_REVOKED.equals(batch.getStatus())) return getBatch(user, batchId);
        if (!Codes.BATCH_CONFIRMED.equals(batch.getStatus())) {
            throw new BusinessException(ErrorCode.BATCH_NOT_CONFIRMABLE, "仅已确认批次可撤销");
        }
        // 单条 SQL 批量逻辑删除本批新增点，消除万级循环 deleteById
        int removed = recordMapper.delete(Wrappers.<GlucoseRecord>lambdaQuery()
                .eq(GlucoseRecord::getBatchId, batch.getId()));
        batch.setStatus(Codes.BATCH_REVOKED);
        batch.setRevokedAt(LocalDateTime.now(ZONE));
        batchMapper.updateById(batch);
        if (removed > 0) {
            alertService.recomputeAfterChange(user.userId(), Codes.SOURCE_CGM, batch.getDataKind(),
                    true, batch.getStartAt(), batch.getEndAt());
            profileMapper.bumpDataRevision(user.userId());
            if (analysisService != null) {
                analysisService.evictPatientCache(user.userId());
            }
        }
        auditService.record(user.userId(), "glucose.import.revoke", "glucose_import_batch",
                String.valueOf(batch.getId()), "撤销 CGM 导入批次,移除 " + removed + " 条", null);
        return getBatch(user, batchId);
    }

    /* ================= helpers ================= */

    private Map<LocalDateTime, BigDecimal> loadExistingCgmMap(long patientId, String dataKind, List<ParsedRow> rows) {
        if (rows.isEmpty()) {
            return Map.of();
        }
        LocalDateTime minTime = rows.get(0).time();
        LocalDateTime maxTime = minTime;
        for (ParsedRow r : rows) {
            if (r.time().isBefore(minTime)) minTime = r.time();
            if (r.time().isAfter(maxTime)) maxTime = r.time();
        }
        List<GlucoseRecord> existing = recordMapper.selectList(Wrappers.<GlucoseRecord>lambdaQuery()
                .select(GlucoseRecord::getMeasuredAt, GlucoseRecord::getGlucoseMmol)
                .eq(GlucoseRecord::getPatientId, patientId)
                .eq(GlucoseRecord::getDataSource, Codes.SOURCE_CGM)
                .eq(GlucoseRecord::getDataKind, dataKind)
                .ge(GlucoseRecord::getMeasuredAt, minTime)
                .le(GlucoseRecord::getMeasuredAt, maxTime));
        if (existing == null || existing.isEmpty()) {
            return Map.of();
        }
        Map<LocalDateTime, BigDecimal> map = new HashMap<>(existing.size() * 2);
        for (GlucoseRecord r : existing) {
            map.put(r.getMeasuredAt(), r.getGlucoseMmol());
        }
        return map;
    }

    private void markExpiredInNewTx(long batchId) {
        Runnable update = () -> batchMapper.update(null, Wrappers.<GlucoseImportBatch>lambdaUpdate()
                .eq(GlucoseImportBatch::getId, batchId)
                .eq(GlucoseImportBatch::getStatus, Codes.BATCH_READY)
                .set(GlucoseImportBatch::getStatus, Codes.BATCH_EXPIRED));
        if (transactionManager != null) {
            TransactionTemplate tx = new TransactionTemplate(transactionManager);
            tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            tx.executeWithoutResult(status -> update.run());
        } else {
            update.run();
        }
    }

    private static String sanitizeOriginalName(String raw) {
        if (raw == null || raw.isBlank()) {
            return "import.csv";
        }
        String cleaned = raw.replace('\\', '/');
        int slash = cleaned.lastIndexOf('/');
        if (slash >= 0) {
            cleaned = cleaned.substring(slash + 1);
        }
        cleaned = cleaned.trim();
        if (cleaned.isEmpty()) {
            return "import.csv";
        }
        if (cleaned.length() > 255) {
            int dot = cleaned.lastIndexOf('.');
            String ext = (dot > 0 && cleaned.length() - dot <= 16) ? cleaned.substring(dot) : "";
            cleaned = cleaned.substring(0, 255 - ext.length()) + ext;
        }
        return cleaned;
    }

    private GlucoseImportBatch requireOwnBatch(LoginUser user, long batchId) {
        GlucoseImportBatch batch = batchMapper.selectById(batchId);
        if (batch == null) {
            throw new BusinessException(ErrorCode.NOT_FOUND, "批次不存在");
        }
        if (!Objects.equals(batch.getPatientId(), user.userId())) {
            throw new BusinessException(ErrorCode.FORBIDDEN);
        }
        return batch;
    }

    private static List<String[]> parseRows(String content) {
        String[] lines = content.split("\r?\n");
        List<String[]> rows = new ArrayList<>();
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i].trim();
            if (line.isEmpty()) {
                continue;
            }
            rows.add(line.split(","));
        }
        return rows;
    }

    private Path tempDir() {
        return Paths.get(props.getImportCfg().getTempDir());
    }

    private void saveTemp(GlucoseImportBatch batch, String content, List<ImportError> errors) {
        try {
            Files.createDirectories(tempDir());
            Path file = tempDir().resolve("batch-" + batch.getId() + ".csv");
            Files.writeString(file, content, StandardCharsets.UTF_8);
            Path errorsFile = tempDir().resolve("batch-" + batch.getId() + ".errors.json");
            Files.writeString(errorsFile, objectMapper.writeValueAsString(cap(errors)), StandardCharsets.UTF_8);
            batch.setTempFileKey(file.getFileName().toString());
            batchMapper.updateById(batch);
        } catch (IOException e) {
            throw new BusinessException(ErrorCode.INTERNAL_ERROR, "导入临时文件保存失败");
        }
    }

    private String readTempContent(GlucoseImportBatch batch) {
        try {
            return Files.readString(tempDir().resolve(batch.getTempFileKey()), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new BusinessException(ErrorCode.IMPORT_REPREVIEW_REQUIRED, "预检临时文件已清理,请重新预检");
        }
    }

    private List<ImportError> loadErrors(GlucoseImportBatch batch) {
        if (batch.getTempFileKey() == null || batch.getErrorRows() == 0 && batch.getConflictRows() == 0) {
            return List.of();
        }
        try {
            Path errorsFile = tempDir().resolve(
                    batch.getTempFileKey().replace(".csv", ".errors.json"));
            if (!Files.exists(errorsFile)) {
                return List.of();
            }
            return objectMapper.readValue(Files.readString(errorsFile, StandardCharsets.UTF_8),
                    objectMapper.getTypeFactory().constructCollectionType(List.class, ImportError.class));
        } catch (Exception e) {
            return List.of();
        }
    }

    private static List<ImportError> cap(List<ImportError> errors) {
        return errors.size() > ERROR_DETAIL_LIMIT ? errors.subList(0, ERROR_DETAIL_LIMIT) : errors;
    }

    public static String sha256Hex(byte[] bytes) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(bytes));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
