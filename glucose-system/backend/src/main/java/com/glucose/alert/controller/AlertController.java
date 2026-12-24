package com.glucose.alert.controller;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.glucose.alert.entity.AlertRecord;
import com.glucose.alert.mapper.AlertRecordMapper;
import com.glucose.common.api.ErrorCode;
import com.glucose.common.api.PageResult;
import com.glucose.common.api.Result;
import com.glucose.common.enums.Codes;
import com.glucose.common.exception.BusinessException;
import com.glucose.config.JacksonConfig;
import com.glucose.patient.mapper.PatientProfileMapper;
import com.glucose.patient.service.PatientAccessService;
import com.glucose.security.LoginContext;
import com.glucose.security.LoginUser;
import com.glucose.system.entity.SysUser;
import com.glucose.system.mapper.SysUserMapper;
import com.glucose.system.service.AuditService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 预警接口:患者提交已读(noticeVersion);医生处理(version 乐观校验)。
 */
@RestController
public class AlertController {

    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final String PENDING_FIRST_ORDER = "CASE WHEN handle_status = 'PENDING' THEN 0 ELSE 1 END";

    private final AlertRecordMapper alertMapper;
    private final PatientAccessService accessService;
    private final AuditService auditService;
    private final PatientProfileMapper profileMapper;
    private final SysUserMapper sysUserMapper;

    @Autowired
    public AlertController(AlertRecordMapper alertMapper, PatientAccessService accessService,
                           AuditService auditService, PatientProfileMapper profileMapper,
                           SysUserMapper sysUserMapper) {
        this.alertMapper = alertMapper;
        this.accessService = accessService;
        this.auditService = auditService;
        this.profileMapper = profileMapper;
        this.sysUserMapper = sysUserMapper;
    }

    public record AlertVO(String id, String patientId, String dataSource, String dataKind, String alertType,
                          Integer level, String startAt, String lastAbnormalAt, String endAt,
                          String minGlucose, String maxGlucose, Integer sampleCount, String eventStatus,
                          String handleStatus, Integer isHistorical, String message, Long version,
                          Long noticeVersion, Long patientSeenNoticeVersion, String handledAt,
                          String handleNote, String handlerName, String createdAt) {
    }

    private AlertVO toVO(AlertRecord a, Map<Long, String> handlerNames) {
        String handlerName = (a.getHandledBy() == null) ? "" : handlerNames.getOrDefault(a.getHandledBy(), "");
        return new AlertVO(String.valueOf(a.getId()), String.valueOf(a.getPatientId()), a.getDataSource(),
                a.getDataKind(), a.getAlertType(), a.getLevel(),
                a.getStartAt() == null ? "" : a.getStartAt().format(JacksonConfig.DATETIME),
                a.getLastAbnormalAt() == null ? "" : a.getLastAbnormalAt().format(JacksonConfig.DATETIME),
                a.getEndAt() == null ? "" : a.getEndAt().format(JacksonConfig.DATETIME),
                String.valueOf(a.getMinGlucose()), String.valueOf(a.getMaxGlucose()), a.getSampleCount(),
                a.getEventStatus(), a.getHandleStatus(), a.getIsHistorical(), a.getMessage(), a.getVersion(),
                a.getNoticeVersion(), a.getPatientSeenNoticeVersion(),
                a.getHandledAt() == null ? "" : a.getHandledAt().format(JacksonConfig.DATETIME),
                a.getHandleNote() == null ? "" : a.getHandleNote(),
                handlerName,
                a.getCreatedAt() == null ? "" : a.getCreatedAt().format(JacksonConfig.DATETIME));
    }

    private Map<Long, String> resolveHandlerNames(List<AlertRecord> records) {
        if (sysUserMapper == null || records == null || records.isEmpty()) {
            return Map.of();
        }
        Set<Long> ids = records.stream()
                .map(AlertRecord::getHandledBy)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        if (ids.isEmpty()) {
            return Map.of();
        }
        List<SysUser> users = sysUserMapper.selectList(Wrappers.<SysUser>lambdaQuery()
                .select(SysUser::getId, SysUser::getRealName, SysUser::getUsername)
                .in(SysUser::getId, ids));
        if (users == null) {
            return Map.of();
        }
        return users.stream().collect(Collectors.toMap(
                SysUser::getId,
                u -> (u.getRealName() != null && !u.getRealName().isBlank()) ? u.getRealName() : u.getUsername(),
                (a, b) -> a));
    }

    /* ================= 患者端 ================= */

    @GetMapping("/api/app/alerts")
    @PreAuthorize("hasRole('PATIENT')")
    public Result<PageResult<AlertVO>> appList(
            @RequestParam(defaultValue = "1") long pageNum,
            @RequestParam(defaultValue = "20") long pageSize,
            @RequestParam(required = false) String eventStatus,
            @RequestParam(required = false) Integer isHistorical) {
        long patientId = LoginContext.currentUserId();
        QueryWrapper<AlertRecord> query = new QueryWrapper<AlertRecord>()
                .eq("patient_id", patientId)
                // 待处理优先，其次按级别与最近异常时间倒序
                .orderByAsc(PENDING_FIRST_ORDER)
                .orderByDesc("level", "last_abnormal_at");
        if (eventStatus != null && !eventStatus.isBlank()) {
            query.eq("event_status", eventStatus);
        } else {
            query.ne("event_status", Codes.EVENT_INVALIDATED);
        }
        if (isHistorical != null) {
            query.eq("is_historical", isHistorical);
        }
        Page<AlertRecord> page = alertMapper.selectPage(new Page<>(pageNum, Math.min(pageSize, 100)), query);
        Map<Long, String> handlerNames = resolveHandlerNames(page.getRecords());
        return Result.ok(PageResult.of(page.getTotal(), page.getCurrent(),
                page.getRecords().stream().map(r -> toVO(r, handlerNames)).toList()));
    }

    @PutMapping("/api/app/alerts/{id}/read")
    @PreAuthorize("hasRole('PATIENT')")
    public Result<Void> markRead(@PathVariable long id, @RequestBody Map<String, Long> body) {
        long patientId = LoginContext.currentUserId();
        AlertRecord alert = alertMapper.selectById(id);
        if (alert == null || !Objects.equals(alert.getPatientId(), patientId)) {
            throw new BusinessException(ErrorCode.NOT_FOUND);
        }
        Long noticeVersion = body.get("noticeVersion");
        if (noticeVersion == null || noticeVersion < 0 || noticeVersion > alert.getNoticeVersion()) {
            throw new BusinessException(ErrorCode.VERSION_CONFLICT, "通知版本无效,请刷新");
        }
        // 只确认实际看过的版本;更新后再次升级或医生处理仍会产生未读
        alertMapper.update(null, new LambdaUpdateWrapper<AlertRecord>()
                .eq(AlertRecord::getId, id)
                .lt(AlertRecord::getPatientSeenNoticeVersion, noticeVersion)
                .set(AlertRecord::getPatientSeenNoticeVersion, noticeVersion));
        return Result.ok();
    }

    /* ================= 管理端 ================= */

    @GetMapping("/api/admin/alerts")
    @PreAuthorize("hasAnyRole('DOCTOR','ADMIN')")
    public Result<PageResult<AlertVO>> adminList(
            @RequestParam(required = false) Long patientId,
            @RequestParam(required = false) String alertType,
            @RequestParam(required = false) Integer level,
            @RequestParam(required = false) String handleStatus,
            @RequestParam(required = false) String eventStatus,
            @RequestParam(required = false) Integer isHistorical,
            @RequestParam(defaultValue = "1") long pageNum,
            @RequestParam(defaultValue = "20") long pageSize) {
        LoginUser user = LoginContext.current();
        QueryWrapper<AlertRecord> query = new QueryWrapper<AlertRecord>()
                .orderByAsc(PENDING_FIRST_ORDER)
                .orderByDesc("level", "last_abnormal_at");
        if (patientId != null) {
            accessService.requireReadable(user, patientId);
            query.eq("patient_id", patientId);
        } else if ("DOCTOR".equals(user.role())) {
            // 医生不指定患者时,仅返回其绑定患者的事件
            List<Long> boundIds = profileMapper.selectList(
                            Wrappers.<com.glucose.patient.entity.PatientProfile>lambdaQuery()
                                    .eq(com.glucose.patient.entity.PatientProfile::getDoctorId, user.userId()))
                    .stream().map(com.glucose.patient.entity.PatientProfile::getUserId).toList();
            if (boundIds.isEmpty()) {
                return Result.ok(PageResult.of(0, pageNum, List.of()));
            }
            query.in("patient_id", boundIds);
        }
        if (alertType != null && !alertType.isBlank()) {
            query.eq("alert_type", alertType);
        }
        if (level != null) {
            query.eq("level", level);
        }
        if (handleStatus != null && !handleStatus.isBlank()) {
            query.eq("handle_status", handleStatus);
        }
        if (eventStatus != null && !eventStatus.isBlank()) {
            query.eq("event_status", eventStatus);
        } else {
            // 默认排除 INVALIDATED，除非显式筛选
            query.ne("event_status", Codes.EVENT_INVALIDATED);
        }
        if (isHistorical != null) {
            query.eq("is_historical", isHistorical);
        }
        Page<AlertRecord> page = alertMapper.selectPage(new Page<>(pageNum, Math.min(pageSize, 100)), query);
        if ("ADMIN".equals(user.role())) {
            auditService.record(user.userId(), "admin.view.alerts", "alert_record", "",
                    "管理员查询预警列表", null);
        }
        Map<Long, String> handlerNames = resolveHandlerNames(page.getRecords());
        return Result.ok(PageResult.of(page.getTotal(), page.getCurrent(),
                page.getRecords().stream().map(r -> toVO(r, handlerNames)).toList()));
    }

    @PutMapping("/api/admin/alerts/{id}/handle")
    @PreAuthorize("hasAnyRole('DOCTOR','ADMIN')")
    @Transactional
    public Result<AlertVO> handle(@PathVariable long id, @RequestBody Map<String, Object> body) {
        LoginUser user = LoginContext.current();
        AlertRecord alert = alertMapper.selectById(id);
        if (alert == null) {
            throw new BusinessException(ErrorCode.NOT_FOUND);
        }
        accessService.requireReadable(user, alert.getPatientId());
        if (Codes.EVENT_INVALIDATED.equals(alert.getEventStatus())) {
            throw new BusinessException(ErrorCode.VERSION_CONFLICT, "该预警已失效，无需处理");
        }
        if (Codes.HANDLE_HANDLED.equals(alert.getHandleStatus())) {
            throw new BusinessException(ErrorCode.VERSION_CONFLICT, "该预警已处理，不能重复覆写");
        }
        // Long 对外序列化为字符串,兼容数字与字符串两种回传形式
        long version;
        try {
            version = Long.parseLong(String.valueOf(body.get("version")));
        } catch (NumberFormatException e) {
            throw new BusinessException(ErrorCode.PARAM_ERROR, "version 无效");
        }
        String handleNote = body.get("handleNote") == null ? "" : String.valueOf(body.get("handleNote"));
        if (handleNote.length() > 255) throw new BusinessException(ErrorCode.PARAM_ERROR, "处理备注最多 255 字");
        if (version != alert.getVersion()) {
            throw new BusinessException(ErrorCode.VERSION_CONFLICT, "事件已被他人更新,请刷新后重试");
        }
        LocalDateTime now = LocalDateTime.now(ZONE);
        long nextNoticeVersion = (alert.getNoticeVersion() == null ? 1L : alert.getNoticeVersion()) + 1L;
        int updated = alertMapper.update(null, Wrappers.<AlertRecord>lambdaUpdate()
                .eq(AlertRecord::getId, id)
                .eq(AlertRecord::getVersion, version)
                .eq(AlertRecord::getHandleStatus, Codes.HANDLE_PENDING)
                .ne(AlertRecord::getEventStatus, Codes.EVENT_INVALIDATED)
                .set(AlertRecord::getHandleStatus, Codes.HANDLE_HANDLED)
                .set(AlertRecord::getHandledBy, user.userId())
                .set(AlertRecord::getHandledAt, now)
                .set(AlertRecord::getHandleNote, handleNote)
                .set(AlertRecord::getNoticeVersion, nextNoticeVersion)
                .set(AlertRecord::getVersion, version + 1));
        if (updated != 1) throw new BusinessException(ErrorCode.VERSION_CONFLICT, "事件已变化，请刷新后重试");
        alert.setHandleStatus(Codes.HANDLE_HANDLED);
        alert.setHandledBy(user.userId());
        alert.setHandledAt(now);
        alert.setHandleNote(handleNote);
        alert.setNoticeVersion(nextNoticeVersion);
        alert.setVersion(version + 1);
        auditService.record(user.userId(), "alert.handle", "alert_record", String.valueOf(id),
                "处理预警事件", Map.of("note", handleNote));
        Map<Long, String> handlerNames = resolveHandlerNames(List.of(alert));
        return Result.ok(toVO(alert, handlerNames));
    }
}
