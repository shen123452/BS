package com.glucose.auth.controller;

import com.glucose.auth.service.CaptchaService;
import com.glucose.common.api.ErrorCode;
import com.glucose.common.api.Result;
import com.glucose.common.exception.BusinessException;
import com.glucose.security.AuthStateService;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/common")
@RequiredArgsConstructor
public class CaptchaController {

    private static final int MAX_PER_MINUTE_PER_IP = 60;

    private final CaptchaService captchaService;
    private final AuthStateService authStateService;

    @GetMapping("/captcha")
    public Result<CaptchaService.CaptchaVO> captcha(HttpServletRequest request) throws Exception {
        String ip = resolveClientIp(request);
        if (!authStateService.allowCaptchaRequest(ip, MAX_PER_MINUTE_PER_IP)) {
            throw new BusinessException(ErrorCode.RATE_LIMITED, "获取验证码过于频繁，请稍后再试");
        }
        return Result.ok(captchaService.generate());
    }

    private static String resolveClientIp(HttpServletRequest request) {
        if (request == null) {
            return "unknown";
        }
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            int comma = forwarded.indexOf(',');
            String first = (comma >= 0 ? forwarded.substring(0, comma) : forwarded).trim();
            if (!first.isBlank() && first.length() <= 64) {
                return first;
            }
        }
        return request.getRemoteAddr() == null ? "unknown" : request.getRemoteAddr();
    }
}
