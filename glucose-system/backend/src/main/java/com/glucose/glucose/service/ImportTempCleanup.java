package com.glucose.glucose.service;

import com.glucose.job.CleanupJobs;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 保留兼容性委托入口；实际定时调度已统一收口至 {@link CleanupJobs}，避免重复定时任务互相竞争。
 */
@Component
@RequiredArgsConstructor
public class ImportTempCleanup {

    private final CleanupJobs cleanupJobs;

    public void cleanup() {
        cleanupJobs.cleanImportTemp();
    }
}
