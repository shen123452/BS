const api = require('../../api/index')
const { PRIVACY_VERSION } = require('../../utils/privacy')
const { rememberSession } = require('../../utils/session')
const { isLocalDevelopment } = require('../../utils/request')

const LOCAL_LOGIN_CODE = 'glucose-local-dev'
const MOCK_CODE_KEY = 'mock_login_code'

function wxLoginErrorMessage(error) {
  const detail = error && (error.errMsg || error.message)
  if (!detail) return '微信登录失败，请重试'
  return '微信登录失败：' + String(detail).replace(/\s+/g, ' ').slice(0, 160)
}

function readMockCode() {
  try {
    return typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function'
      ? (wx.getStorageSync(MOCK_CODE_KEY) || '')
      : ''
  } catch (e) {
    return ''
  }
}

function saveMockCode(code) {
  if (!code || !isLocalDevelopment()) return
  try {
    if (typeof wx !== 'undefined' && typeof wx.setStorageSync === 'function') {
      wx.setStorageSync(MOCK_CODE_KEY, code)
    }
  } catch (e) { /* ignore */ }
}

Page({
  data: { loading: false, checking: false, consent: false, hasSession: false, errorMsg: '' },
  onLoad() { return this.restoreSession() },
  restoreSession() {
    if (!wx.getStorageSync('accessToken')) return Promise.resolve()
    this.setData({ checking: true, errorMsg: '' })
    return api.getProfile().then(profile => {
      this.setData({ hasSession: true })
      if (profile.privacyVersion === PRIVACY_VERSION) this.enterApp()
    }).catch(e => {
      if (e && e.statusCode === 401) {
        this.setData({ hasSession: false, errorMsg: '' })
      } else {
        this.setData({ errorMsg: e.message })
      }
    }).finally(() => this.setData({ checking: false }))
  },
  onConsent(e) { this.setData({ consent: e.detail.value.includes('accept'), errorMsg: '' }) },
  viewPrivacy() { wx.navigateTo({ url: '/pages/privacy/index' }) },
  enterApp() {
    rememberSession()
    wx.switchTab({ url: '/pages/home/index' })
  },
  exchangeCode(code) {
    return api.wxLogin(code).then(data => {
      if (!data || !data.token || data.userId === undefined || data.userId === null) {
        throw new Error('登录服务返回无效结果，请重试')
      }
      saveMockCode(code)
      wx.setStorageSync('accessToken', data.token)
      wx.setStorageSync('userId', data.userId)
      wx.setStorageSync('dataMode', data.dataMode)
      wx.setStorageSync('profileCompleted', data.profileCompleted ? '1' : '0')
      this.setData({ hasSession: true })
      if (data.profileCompleted && typeof api.getProfile === 'function') {
        return api.getProfile().then(profile => {
          if (profile && profile.privacyVersion === PRIVACY_VERSION) {
            this.setData({ loading: false })
            this.enterApp()
            return
          }
          return this.finishConsent()
        }).catch(() => this.finishConsent())
      }
      return this.finishConsent()
    }).catch(e => {
      this.setData({ loading: false, errorMsg: e && e.message ? e.message : '登录失败，请重试' })
    })
  },
  handleWxLoginFailure(error) {
    if (isLocalDevelopment()) {
      const fallbackCode = readMockCode() || LOCAL_LOGIN_CODE
      this.setData({ errorMsg: '开发工具未提供微信登录凭证，正在使用本地开发账号' })
      return this.exchangeCode(fallbackCode)
    }
    this.setData({ loading: false, errorMsg: wxLoginErrorMessage(error) })
  },
  handleLogin() {
    if (this.data.loading || this.data.checking) return
    if (!this.data.consent) { this.setData({ errorMsg: '请阅读并勾选同意隐私与使用说明' }); return }
    this.setData({ loading: true, errorMsg: '' })
    // Complete consent for the existing account instead of exchanging a new mock code.
    if (wx.getStorageSync('accessToken')) return this.finishConsent()
    // 本地 mock 模式下复用已持久化的 mock_login_code，避免 2 小时过期重登被后端哈希为新账号。
    if (isLocalDevelopment()) {
      const savedCode = readMockCode()
      if (savedCode) return this.exchangeCode(savedCode)
    }
    try {
      wx.login({
        success: loginRes => {
          if (!loginRes.code) return this.handleWxLoginFailure({ errMsg: '未取得登录凭证' })
          return this.exchangeCode(loginRes.code)
        },
        fail: error => this.handleWxLoginFailure(error)
      })
    } catch (error) {
      this.handleWxLoginFailure(error)
    }
  },
  finishConsent() {
    return api.getTargets().then(targets => api.updateTargets({ targetRevision: targets.targetRevision, privacyVersion: PRIVACY_VERSION }))
      .then(() => {
        wx.setStorageSync('profileCompleted', '1')
        this.enterApp()
      }).catch(e => {
        // Do not enter features until server-side consent succeeds. Retry keeps the account.
        this.setData({ errorMsg: e.message + '，请重试确认' })
      }).finally(() => this.setData({ loading: false }))
  }
})
