package com.glucose.common.http;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.glucose.common.api.ErrorCode;
import com.glucose.common.exception.BusinessException;
import com.glucose.config.AppProperties;
import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Component;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Shared across chat, retrieval and indexing; reject excess work without a queue.
 * Reuses a single HttpClient and ObjectMapper to prevent SelectorManager thread/FD leaks,
 * and enforces an active deadline watchdog for blocking SSE stream reads.
 */
@Component
public class ExternalCalls {

    private static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {};

    private final AppProperties props;
    private final AtomicInteger active = new AtomicInteger();
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final HttpClient httpClient;
    private final ScheduledExecutorService streamWatchdog;

    public ExternalCalls(AppProperties props) {
        this.props = props;
        int connectMs = Math.max(1000, props.getLlm().getConnectTimeoutMs());
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofMillis(connectMs))
                .build();
        this.streamWatchdog = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "external-stream-watchdog");
            t.setDaemon(true);
            return t;
        });
    }

    @PreDestroy
    void shutdown() {
        streamWatchdog.shutdownNow();
    }

    public <T> T execute(Supplier<T> call) {
        int count = active.incrementAndGet();
        try {
            if (count > Math.max(1, props.getLlm().getMaxConcurrent())) {
                throw new BusinessException(ErrorCode.RATE_LIMITED, "模型服务繁忙，请稍后重试");
            }
            return call.get();
        } finally {
            active.decrementAndGet();
        }
    }

    public Map<String, Object> postJson(String baseUrl, String endpoint, String apiKey, int connectMs, int readMs, Map<String, Object> body) {
        CompletableFuture<HttpResponse<String>> response = null;
        try {
            CallBudget.timeout(connectMs);
            int timeout = CallBudget.timeout(readMs);
            var request = HttpRequest.newBuilder(URI.create(baseUrl.replaceAll("/+$", "") + endpoint))
                    .timeout(Duration.ofMillis(timeout))
                    .header("Authorization", "Bearer " + apiKey)
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(objectMapper.writeValueAsString(body)))
                    .build();
            // Wait for the entire body, including slow body streams after headers have arrived.
            response = httpClient.sendAsync(request, HttpResponse.BodyHandlers.ofString());
            var result = response.get(timeout, TimeUnit.MILLISECONDS);
            if (result.statusCode() < 200 || result.statusCode() >= 300) {
                throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型服务返回异常状态");
            }
            return objectMapper.readValue(result.body(), MAP_TYPE);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型请求已中断");
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型服务超时或响应无效");
        } finally {
            if (response != null && !response.isDone()) {
                response.cancel(true);
            }
        }
    }

    /** Stream an SSE (text/event-stream) response line by line within the remaining CallBudget. */
    public void postStream(String baseUrl, String endpoint, String apiKey, int connectMs, int readMs,
                           Map<String, Object> body, Consumer<String> onLine) {
        CompletableFuture<HttpResponse<InputStream>> response = null;
        InputStream stream = null;
        ScheduledFuture<?> watchdogTask = null;
        AtomicBoolean timedOut = new AtomicBoolean(false);
        try {
            CallBudget.timeout(connectMs);
            int timeout = CallBudget.timeout(readMs);
            var request = HttpRequest.newBuilder(URI.create(baseUrl.replaceAll("/+$", "") + endpoint))
                    .timeout(Duration.ofMillis(timeout))
                    .header("Authorization", "Bearer " + apiKey)
                    .header("Content-Type", "application/json")
                    .header("Accept", "text/event-stream")
                    .POST(HttpRequest.BodyPublishers.ofString(objectMapper.writeValueAsString(body)))
                    .build();
            response = httpClient.sendAsync(request, HttpResponse.BodyHandlers.ofInputStream());
            var result = response.get(timeout, TimeUnit.MILLISECONDS);
            stream = result.body();
            if (result.statusCode() < 200 || result.statusCode() >= 300) {
                throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型服务返回异常状态");
            }

            // 为阻塞的 reader.readLine() 挂载主动超时关闭保护，防止上游 200 后卡死占死线程与并发名额
            int remainingMs = CallBudget.timeout(readMs);
            final InputStream activeStream = stream;
            final CompletableFuture<HttpResponse<InputStream>> activeResponse = response;
            watchdogTask = streamWatchdog.schedule(() -> {
                timedOut.set(true);
                try { activeStream.close(); } catch (Exception ignored) { }
                activeResponse.cancel(true);
            }, remainingMs, TimeUnit.MILLISECONDS);

            try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (timedOut.get()) {
                        throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型流式响应超时");
                    }
                    CallBudget.timeout(readMs);
                    onLine.accept(line);
                }
            }
            if (timedOut.get()) {
                throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型流式响应超时");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE, "模型请求已中断");
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException(ErrorCode.UPSTREAM_UNAVAILABLE,
                    timedOut.get() ? "模型流式响应超时" : "模型流式响应超时或中断");
        } finally {
            if (watchdogTask != null) {
                watchdogTask.cancel(false);
            }
            if (stream != null) {
                try { stream.close(); } catch (Exception ignored) { }
            }
            if (response != null && !response.isDone()) {
                response.cancel(true);
            }
        }
    }
}
