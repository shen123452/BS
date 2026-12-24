<script setup>
import { reactive, ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { authApi } from '../api'
import { safeRedirect } from '../utils/format'
import { resetRedirectGuard } from '../utils/request'

const router = useRouter()
const route = typeof useRoute === 'function' ? useRoute() : { query: {} }
const auth = useAuthStore()

const CAPTCHA_ERROR = '验证码加载失败,请检查后端服务'
const form = reactive({ username: '', password: '', captchaCode: '' })
const captcha = reactive({ captchaId: '', image: '' })
const loading = ref(false)
const errorMsg = ref('')
const expiredNotice = ref(route?.query?.expired === '1' ? '登录已过期，请重新登录' : '')
let captchaVersion = 0

async function refreshCaptcha() {
  const version = ++captchaVersion
  try {
    const data = await authApi.captcha()
    if (version !== captchaVersion) return
    captcha.captchaId = data.captchaId
    captcha.image = data.image
    if (errorMsg.value === CAPTCHA_ERROR) errorMsg.value = ''
  } catch (e) {
    if (version === captchaVersion) errorMsg.value = CAPTCHA_ERROR
  }
}

async function handleLogin() {
  if (loading.value) return
  const username = form.username.trim()
  const captchaCode = form.captchaCode.trim()
  form.username = username
  form.captchaCode = captchaCode
  if (!username || !form.password || !captchaCode) {
    errorMsg.value = '请填写完整登录信息'
    return
  }
  loading.value = true
  errorMsg.value = ''
  expiredNotice.value = ''
  try {
    const data = await authApi.login({
      username,
      password: form.password,
      captchaId: captcha.captchaId,
      captchaCode
    })
    auth.setLogin(data)
    const target = typeof safeRedirect === 'function' ? safeRedirect(route?.query?.redirect) : '/'
    router.replace(target)
  } catch (e) {
    errorMsg.value = e.message
    form.captchaCode = ''
    refreshCaptcha()
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  if (typeof resetRedirectGuard === 'function') resetRedirectGuard()
  auth.logout()
  refreshCaptcha()
})
</script>

<template>
  <div class="login-page">
    <div class="login-card">
      <div class="login-brand">
        <div class="brand-icon-wrapper">
          <svg class="login-symbol" viewBox="0 0 64 88" fill="none" aria-hidden="true">
            <path d="M32 2C22 15 1 36 1 56C1 74 14 87 32 87S63 74 63 56C63 36 42 15 32 2Z" fill="currentColor" />
            <path d="M11 56h9l7-14 8 23 7-13h11" stroke="white" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
        <div>
          <h1>临床管理工作台</h1>
          <p>血糖时序监测与智能问答系统 · 医生与管理员</p>
        </div>
      </div>

      <div v-if="expiredNotice" class="login-notice" role="status">{{ expiredNotice }}</div>

      <el-form label-position="top" class="login-form" @submit.prevent="handleLogin">
        <el-form-item label="登录账号">
          <el-input v-model="form.username" autocomplete="username" placeholder="请输入医生或管理员用户名" size="large" />
        </el-form-item>
        <el-form-item label="登录密码">
          <el-input v-model="form.password" type="password" show-password autocomplete="current-password" placeholder="请输入密码" size="large" />
        </el-form-item>
        <el-form-item label="图形验证码">
          <div class="captcha-row">
            <el-input v-model="form.captchaCode" maxlength="4" placeholder="4 位字符（不区分大小写）" size="large" />
            <button type="button" class="captcha-refresh" aria-label="刷新验证码" title="点击刷新验证码" @click="refreshCaptcha">
              <img v-if="captcha.image" :src="captcha.image" alt="验证码" class="captcha-img" />
              <span v-else>获取中…</span>
            </button>
          </div>
        </el-form-item>
        <div v-if="errorMsg" class="login-error" role="alert">{{ errorMsg }}</div>
        <el-button type="primary" native-type="submit" :loading="loading" class="login-btn" size="large">登录工作台</el-button>
      </el-form>

      <div class="login-note">
        <p><strong>患者端入口</strong>：患者通过微信原生小程序登录，不使用此管理端。</p>
        <p><strong>提示</strong>：系统数据与问答结果仅作健康管理参考，不替代临床诊断与处方。</p>
      </div>
    </div>
    <p class="login-footer">血糖时序监测与智能问答管理系统</p>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center;
  background: var(--color-canvas); padding: 24px 16px;
}

.login-card {
  width: 420px; max-width: 100%; background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md); padding: 32px 32px 26px;
}

.login-brand { display: flex; align-items: center; gap: 14px; margin-bottom: 24px; padding-bottom: 20px; border-bottom: 1px solid var(--color-border); }
.brand-icon-wrapper {
  width: 44px; height: 44px; border-radius: 10px; background: var(--color-primary-subtle);
  border: 1px solid #DBEAFE;
  display: flex; align-items: center; justify-content: center; flex: 0 0 auto;
}
.login-symbol { width: 22px; height: 30px; color: var(--color-primary); }
.login-brand h1 { margin: 0; font-size: 18px; line-height: 1.3; font-weight: 600; color: var(--color-ink); letter-spacing: -0.01em; }
.login-brand p { margin: 3px 0 0; font-size: 12px; color: var(--color-ink-muted); }

.login-notice {
  color: var(--color-warning); font-size: 13px; margin-bottom: 16px;
  padding: 9px 12px; background: var(--color-warning-subtle); border-radius: var(--radius-sm);
  border: 1px solid #FDE68A;
}

.login-form .el-form-item { margin-bottom: 18px; }
.login-btn {
  width: 100%; margin-top: 6px; font-weight: 600; font-size: 14px;
  height: 42px; border-radius: var(--radius-sm);
}

.captcha-row { display: flex; gap: 10px; width: 100%; }
.captcha-row .el-input { flex: 1; min-width: 0; }
.captcha-refresh {
  padding: 0; min-width: 112px; height: 40px; background: var(--color-surface-subtle);
  color: var(--color-primary); border: 1px solid var(--color-border); border-radius: var(--radius-sm);
  cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 12px;
  transition: border-color 0.15s ease;
}
.captcha-refresh:hover { border-color: var(--color-primary); }
.captcha-img { height: 38px; max-width: 114px; display: block; border-radius: 6px; }

.login-error {
  color: var(--color-danger); font-size: 13px; margin-bottom: 14px;
  padding: 9px 12px; background: var(--color-danger-subtle); border-radius: var(--radius-sm);
  border: 1px solid #FECACA;
}

.login-note { margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--color-border); }
.login-note p { margin: 0; color: var(--color-ink-muted); font-size: 12px; line-height: 1.65; }
.login-note p + p { margin-top: 4px; }
.login-footer { margin: 20px 0 0; color: var(--color-ink-faint); font-size: 12px; }

@media (max-width: 480px) {
  .login-card { padding: 24px 18px 20px; }
}
</style>
