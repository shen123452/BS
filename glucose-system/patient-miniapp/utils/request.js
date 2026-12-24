// 网络层：环境地址由 config/env.js 统一管理
const { BASE_URL, getBaseUrl, isLocalDevelopment } = require('../config/env')
let directingToLogin = false

function isOnLoginPage() {
  try {
    if (typeof getCurrentPages === 'function') {
      const pages = getCurrentPages()
      const top = pages && pages.length ? pages[pages.length - 1] : null
      return !!(top && top.route === 'pages/login/index')
    }
  } catch (e) { /* ignore */ }
  return false
}

function handleUnauthorized() {
  if (typeof wx !== 'undefined' && typeof wx.removeStorageSync === 'function') {
    for (const key of ['accessToken', 'userId', 'dataMode', 'profileCompleted']) wx.removeStorageSync(key)
  }
  if (isOnLoginPage()) return
  if (!directingToLogin && typeof wx !== 'undefined' && typeof wx.reLaunch === 'function') {
    directingToLogin = true
    wx.reLaunch({
      url: '/pages/login/index',
      complete: () => { directingToLogin = false }
    })
  }
}

function makeError(message, extras) {
  const err = new Error(message || '请求失败,请稍后重试')
  if (extras) Object.assign(err, extras)
  return err
}

function createUtf8Decoder() {
  let pending = new Uint8Array(0)
  return {
    decode(chunk) {
      let incoming
      if (chunk instanceof Uint8Array) incoming = chunk
      else if (chunk instanceof ArrayBuffer) incoming = new Uint8Array(chunk)
      else if (typeof chunk === 'string') return chunk
      else if (chunk && chunk.buffer instanceof ArrayBuffer) incoming = new Uint8Array(chunk.buffer, chunk.byteOffset || 0, chunk.byteLength || chunk.length || 0)
      else return ''

      const bytes = new Uint8Array(pending.length + incoming.length)
      bytes.set(pending, 0)
      bytes.set(incoming, pending.length)
      pending = new Uint8Array(0)

      let out = ''
      let i = 0
      const len = bytes.length
      while (i < len) {
        const b0 = bytes[i]
        if (b0 < 0x80) {
          out += String.fromCharCode(b0)
          i += 1
        } else if ((b0 & 0xe0) === 0xc0) {
          if (i + 2 > len) { pending = bytes.slice(i); break }
          const cp = ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f)
          out += String.fromCharCode(cp)
          i += 2
        } else if ((b0 & 0xf0) === 0xe0) {
          if (i + 3 > len) { pending = bytes.slice(i); break }
          const cp = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
          out += String.fromCharCode(cp)
          i += 3
        } else if ((b0 & 0xf8) === 0xf0) {
          if (i + 4 > len) { pending = bytes.slice(i); break }
          const cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f)
          out += String.fromCodePoint(cp)
          i += 4
        } else {
          i += 1
        }
      }
      return out
    },
    flush() {
      pending = new Uint8Array(0)
      return ''
    }
  }
}

function createSseParser(onEvent) {
  let buffer = ''
  function dispatchBlock(block) {
    if (!block) return
    let eventName = 'message'
    const dataLines = []
    for (const rawLine of block.split('\n')) {
      if (!rawLine || rawLine.startsWith(':')) continue
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim() || 'message'
      } else if (rawLine.startsWith('data:')) {
        const val = rawLine.slice(5)
        dataLines.push(val.startsWith(' ') ? val.slice(1) : val)
      }
    }
    if (!dataLines.length) return
    const rawData = dataLines.join('\n')
    let parsed = rawData
    try { parsed = JSON.parse(rawData) } catch (e) { /* keep raw string */ }
    if (onEvent) onEvent(eventName, parsed)
  }
  return {
    feed(text) {
      if (!text) return
      buffer += text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      let boundary
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        dispatchBlock(block)
      }
    },
    flush() {
      if (buffer.trim()) {
        dispatchBlock(buffer)
      }
      buffer = ''
    }
  }
}

function request(options) {
  const { url, method = 'GET', data, timeout = 10000 } = options
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync('accessToken')
    wx.request({
      url: getBaseUrl() + url,
      method,
      data,
      timeout,
      header: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      },
      success(res) {
        if (res.statusCode === 401) {
          handleUnauthorized()
          reject(makeError('登录已过期,请重新登录', { statusCode: 401 }))
          return
        }
        const body = res.data
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0) {
          resolve(body.data)
          return
        }
        reject(makeError((body && body.message) || '请求失败,请稍后重试', {
          statusCode: res.statusCode,
          code: body && body.code
        }))
      },
      fail: () => reject(makeError('网络异常,请检查连接', { networkError: true }))
    })
  })
}

function requestText(options) {
  const { url, method = 'GET', timeout = 10000 } = options
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync('accessToken')
    wx.request({
      url: getBaseUrl() + url,
      method,
      timeout,
      responseType: 'text',
      dataType: 'other',
      header: {
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      },
      success(res) {
        if (res.statusCode === 401) {
          handleUnauthorized()
          reject(makeError('登录已过期,请重新登录', { statusCode: 401 }))
          return
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && typeof res.data === 'string') {
          resolve(res.data)
          return
        }
        reject(makeError('获取内容失败,请稍后重试', { statusCode: res.statusCode }))
      },
      fail: () => reject(makeError('网络异常,请检查连接', { networkError: true }))
    })
  })
}

// SSE 流式请求适配器(wx.request enableChunked + onChunkReceived)，返回带 abort() 的 Promise
function requestStream(options) {
  const { url, method = 'POST', data, timeout = 30000, onEvent } = options
  let task = null
  let aborted = false
  let settled = false
  let rejectPromise = null

  const promise = new Promise((resolve, reject) => {
    rejectPromise = reject
    const finishResolve = val => {
      if (settled) return
      settled = true
      resolve(val)
    }
    const finishReject = err => {
      if (settled) return
      settled = true
      reject(err)
    }

    const token = wx.getStorageSync('accessToken')
    const decoder = createUtf8Decoder()
    let donePayload = null
    let streamError = null
    let receivedAnyChunk = false
    let receivedContent = false

    const parser = createSseParser((eventName, payload) => {
      if (aborted) return
      if (eventName === 'delta' || eventName === 'replace') receivedContent = true
      if (eventName === 'done') donePayload = payload
      if (eventName === 'error') {
        streamError = makeError((payload && payload.message) || '回答生成失败,请重试', {
          code: payload && payload.code,
          canFallback: false
        })
      }
      if (onEvent) onEvent(eventName, payload)
    })

    try {
      task = wx.request({
        url: getBaseUrl() + url,
        method,
        data,
        timeout,
        enableChunked: true,
        responseType: 'text',
        header: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(token ? { Authorization: 'Bearer ' + token } : {})
        },
        success(res) {
          if (aborted) return
          if (res.statusCode === 401) {
            handleUnauthorized()
            finishReject(makeError('登录已过期,请重新登录', { statusCode: 401, canFallback: false }))
            return
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let body = res.data
            if (typeof body === 'string') {
              try { body = JSON.parse(body) } catch (e) { /* */ }
            }
            const nonFallback = res.statusCode === 400 || res.statusCode === 403 || res.statusCode === 404 || res.statusCode === 429
            finishReject(makeError((body && body.message) || '请求失败,请稍后重试', {
              statusCode: res.statusCode,
              code: body && body.code,
              canFallback: !receivedContent && !nonFallback
            }))
            return
          }
          if (!receivedAnyChunk && typeof res.data === 'string' && res.data) {
            parser.feed(res.data)
          }
          decoder.flush()
          parser.flush()
          if (streamError) {
            finishReject(streamError)
            return
          }
          if (donePayload !== null) {
            finishResolve(donePayload)
            return
          }
          finishReject(makeError('流式连接提前结束,请重试', {
            canFallback: !receivedContent
          }))
        },
        fail(err) {
          if (aborted) return
          const msg = err && err.errMsg ? String(err.errMsg) : ''
          const unsupported = /chunk|not support/i.test(msg)
          finishReject(makeError(unsupported ? '当前环境不支持流式传输' : '网络异常,请检查连接', {
            networkError: !unsupported,
            canFallback: !receivedContent
          }))
        }
      })

      if (task && typeof task.onChunkReceived === 'function') {
        task.onChunkReceived(res => {
          if (aborted) return
          receivedAnyChunk = true
          const text = decoder.decode(res && res.data)
          if (text) parser.feed(text)
        })
      }
    } catch (e) {
      finishReject(makeError(e && e.message ? e.message : '流式请求启动失败', {
        canFallback: true
      }))
    }
  })

  promise.abort = () => {
    if (aborted || settled) return
    aborted = true
    settled = true
    try {
      if (task && typeof task.abort === 'function') task.abort()
    } catch (e) { /* ignore */ }
    if (rejectPromise) rejectPromise(makeError('已停止生成', { aborted: true, canFallback: false }))
  }

  return promise
}

// 上传使用单独的 uploadFile 适配器;JSON 封装不能当 multipart 用
function uploadFile(options) {
  const { url, filePath, name = 'file', formData = {}, timeout = 30000 } = options
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync('accessToken')
    wx.uploadFile({
      url: getBaseUrl() + url,
      filePath,
      name,
      formData,
      timeout,
      header: token ? { Authorization: 'Bearer ' + token } : {},
      success(res) {
        if (res.statusCode === 401) {
          handleUnauthorized()
          reject(makeError('登录已过期,请重新登录', { statusCode: 401 }))
          return
        }
        let body = {}
        try { body = JSON.parse(res.data) } catch (e) { /* */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && body.code === 0) {
          resolve(body.data)
        } else {
          reject(makeError((body && body.message) || '上传失败', {
            statusCode: res.statusCode,
            code: body && body.code
          }))
        }
      },
      fail: () => reject(makeError('网络异常,请检查连接', { networkError: true }))
    })
  })
}

function qs(params) {
  const parts = []
  for (const k in params || {}) {
    const v = params[k]
    if (v !== undefined && v !== null && v !== '') parts.push(k + '=' + encodeURIComponent(v))
  }
  return parts.length ? parts.join('&') : ''
}

module.exports = {
  request,
  requestText,
  requestStream,
  uploadFile,
  qs,
  BASE_URL,
  getBaseUrl,
  isLocalDevelopment,
  createUtf8Decoder,
  createSseParser
}
