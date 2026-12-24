// 环境接口地址配置（非密钥）：
// - develop（开发工具）：默认本机 http://127.0.0.1:8083；真机联调可通过 Storage 写入 apiBaseUrlOverride 覆盖
// - trial / release：预留体验版与正式版地址映射（本地答辩演示默认回退本地地址）
const ENV_BASE_URLS = {
  develop: 'http://127.0.0.1:8083',
  trial: 'http://127.0.0.1:8083',
  release: 'http://127.0.0.1:8083'
}

const DEFAULT_BASE_URL = ENV_BASE_URLS.develop

function detectEnvVersion() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      const info = wx.getAccountInfoSync()
      const version = info && info.miniProgram && info.miniProgram.envVersion
      if (version && ENV_BASE_URLS[version]) return version
    }
  } catch (e) { /* ignore in non-miniapp runtime */ }
  return 'develop'
}

function getBaseUrl() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function') {
      const override = wx.getStorageSync('apiBaseUrlOverride')
      if (typeof override === 'string' && /^https?:\/\//i.test(override.trim())) {
        return override.trim().replace(/\/+$/, '')
      }
    }
  } catch (e) { /* ignore */ }
  const env = detectEnvVersion()
  return ENV_BASE_URLS[env] || DEFAULT_BASE_URL
}

const BASE_URL = getBaseUrl()

function isLocalDevelopment() {
  try {
    const url = getBaseUrl()
    const host = url.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].toLowerCase()
    return host === '127.0.0.1' || host === 'localhost'
  } catch (e) {
    return false
  }
}

module.exports = {
  ENV_BASE_URLS,
  BASE_URL,
  getBaseUrl,
  detectEnvVersion,
  isLocalDevelopment
}
