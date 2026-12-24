const api = require('../api/index')
const { ensureSession } = require('./session')

const MODE_TEXT = { RAG: '有据回答', RETRIEVAL_ONLY: '资料摘录', NO_COVERAGE: '暂未找到依据', FIXED_NOTICE: '提示', HUMAN: '医生回复' }
const STREAM_THROTTLE_MS = 60
const SEEN_DOCTOR_REPLY_KEY = 'qaSeenDoctorReplyAt'

function markDoctorReplySeen(ts) {
  if (!ts) return
  try {
    if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function' && typeof wx.setStorageSync === 'function') {
      const prev = wx.getStorageSync(SEEN_DOCTOR_REPLY_KEY) || ''
      if (String(ts) > String(prev)) {
        wx.setStorageSync(SEEN_DOCTOR_REPLY_KEY, String(ts))
      }
    }
    if (typeof wx !== 'undefined' && typeof wx.hideTabBarRedDot === 'function') {
      wx.hideTabBarRedDot({ index: 3, fail: () => {} })
    }
  } catch (e) { /* ignore in test runtime */ }
}

function shouldFallbackToSync(err, receivedContent) {
  if (!err || err.aborted || receivedContent) return false
  if (err.canFallback === false) return false
  if (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 429) return false
  if (err.code === 42900 || err.code === 40001) return false
  return true
}

function createQaPage(isTab) {
  return {
    data: {
      isTab, sessionId: '', messages: [], input: '', generating: false, loading: false,
      errorMsg: '', scrollInto: '', pendingRequest: null, visibleSources: null,
      sourceLoading: false, knowledgeHint: '', canStop: false,
      suggestions: [
        '血糖是什么',
        '发生低血糖时应该怎么处理',
        '连续监测 CGM 和指尖血糖有什么区别',
        '糖尿病日常饮食与运动有哪些注意事项'
      ]
    },
    onLoad(options = {}) { this.setData({ sessionId: options.sessionId || '' }) },
    onShow() {
      const app = typeof getApp === 'function' ? getApp() : null
      if (app && app.globalData && app.globalData.deletedQaSessionIds && this.data.sessionId) {
        const key = String(this.data.sessionId)
        if (app.globalData.deletedQaSessionIds[key]) {
          delete app.globalData.deletedQaSessionIds[key]
          this.clearStreamResources()
          this.setData({ sessionId: '', messages: [], pendingRequest: null, errorMsg: '', visibleSources: null, loading: false, generating: false, canStop: false })
        }
      }
      if (app && app.globalData && app.globalData.latestDoctorReplyAt) {
        markDoctorReplySeen(app.globalData.latestDoctorReplyAt)
      }
      return ensureSession().then(ready => {
        if (!ready) return
        this.loadAvailability()
        if (this.data.sessionId && !this.data.generating) return this.loadMessages()
      }).catch(e => this.setData({ errorMsg: e.message }))
    },
    onUnload() {
      this._unloaded = true
      this.clearStreamResources(true)
    },
    clearStreamResources(abortStream) {
      if (this._streamTimer && typeof clearTimeout === 'function') {
        clearTimeout(this._streamTimer)
      }
      this._streamTimer = null
      this._streamBuffer = null
      if (abortStream && this._activeStream && typeof this._activeStream.abort === 'function') {
        this._activeStream.abort()
      }
      this._activeStream = null
    },
    loadAvailability() {
      return api.qaAvailability().then(status => {
        if (this._unloaded) return
        this.setData({
          knowledgeHint: !status.knowledgeReady ? '知识资料准备中。你仍可使用记录和分析功能，资料补齐后即可在这里提问。'
            : !status.modelReady ? '当前提供资料摘录，可查看原文和来源。' : ''
        })
      }).catch(() => {})
    },
    onInput(e) { this.setData({ input: e && e.detail ? e.detail.value : '' }) },
    chooseQuestion(e) {
      if (this.data.generating) return
      const question = (e && e.detail && e.detail.question) || (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.question) || ''
      if (!question) return
      this.setData({ input: question })
    },
    history() {
      if (!isTab && typeof getCurrentPages === 'function') {
        const pages = getCurrentPages()
        const prev = pages && pages.length >= 2 ? pages[pages.length - 2] : null
        if (prev && prev.route === 'subpackages/qa/pages/sessions') {
          wx.navigateBack({ fail: () => wx.redirectTo({ url: '/subpackages/qa/pages/sessions' }) })
          return
        }
        wx.redirectTo({
          url: '/subpackages/qa/pages/sessions',
          fail: () => wx.navigateTo({ url: '/subpackages/qa/pages/sessions' })
        })
        return
      }
      wx.navigateTo({
        url: '/subpackages/qa/pages/sessions',
        fail: () => wx.redirectTo({ url: '/subpackages/qa/pages/sessions' })
      })
    },
    newConversation() {
      if (this.data.generating || this.data.pendingRequest) {
        this.setData({ errorMsg: '请先重试或放弃上一条未完成问题，再开始新对话' }); return
      }
      this.clearStreamResources(true)
      this.setData({ sessionId: '', messages: [], input: '', errorMsg: '', visibleSources: null, loading: false, canStop: false })
    },
    discardPending() {
      if (this.data.generating) return
      this.clearStreamResources(true)
      const cleaned = (this.data.messages || []).filter(m => m.messageId !== 'local-processing' && m.messageId !== 'local-user')
      this.setData({
        pendingRequest: null,
        errorMsg: '',
        messages: cleaned,
        canStop: false
      })
    },
    stopGenerating() {
      if (!this.data.generating) return
      this.flushStreamUpdate()
      if (this._activeStream && typeof this._activeStream.abort === 'function') {
        this._activeStream.abort()
      }
    },
    loadMessages() {
      if (!this.data.sessionId) return Promise.resolve()
      this.setData({ loading: true })
      return api.messages(this.data.sessionId).then(messages => {
        if (this._unloaded) return
        let latestHumanAt = ''
        const decorated = messages.map(m => {
          if (m.answerMode === 'HUMAN' && m.createdAt && String(m.createdAt) > latestHumanAt) {
            latestHumanAt = String(m.createdAt)
          }
          return {
            ...m, isUser: m.role === 'user', isHuman: m.answerMode === 'HUMAN',
            hasSources: m.role === 'assistant' && m.status === 'COMPLETED' && m.hasSources === true && m.answerMode !== 'NO_COVERAGE',
            modeText: MODE_TEXT[m.answerMode] || '',
            isProcessing: m.status === 'PROCESSING',
            isStreaming: false
          }
        })
        if (latestHumanAt) markDoctorReplySeen(latestHumanAt)
        this.setData({
          messages: decorated,
          scrollInto: 'msg-bottom', loading: false, errorMsg: ''
        })
      }).catch(e => {
        if (!this._unloaded) this.setData({ errorMsg: e.message, loading: false })
      })
    },
    send() {
      const question = (this.data.input || '').trim()
      if (!question || this.data.generating || this.data.loading) return
      if (this.data.pendingRequest) { this.setData({ errorMsg: '请先重试或放弃上一条问题' }); return }
      if (question.length > 500) { this.setData({ errorMsg: '问题不能超过 500 字' }); return }
      const payload = { sessionId: this.data.sessionId, requestId: 'ask-' + Date.now() + '-' + Math.floor(Math.random() * 100000), question }
      this.setData({
        input: '', errorMsg: '', generating: true, canStop: false, pendingRequest: payload,
        messages: this.data.messages.concat([
          { messageId: 'local-user', role: 'user', isUser: true, content: question, status: 'COMPLETED' },
          { messageId: 'local-processing', role: 'assistant', isUser: false, status: 'PROCESSING', isProcessing: true, isStreaming: false, content: '' }
        ]), scrollInto: 'msg-bottom'
      })
      return this.submitRequest(payload)
    },
    retry() {
      if (this.data.generating || !this.data.pendingRequest) return
      const hasPlaceholder = this.data.messages.some(m => m.messageId === 'local-processing')
      const nextMessages = hasPlaceholder ? this.data.messages : this.data.messages.concat([
        { messageId: 'local-processing', role: 'assistant', isUser: false, status: 'PROCESSING', isProcessing: true, isStreaming: false, content: '' }
      ])
      this.setData({ generating: true, canStop: false, errorMsg: '', messages: nextMessages, scrollInto: 'msg-bottom' })
      return this.submitRequest(this.data.pendingRequest)
    },
    applyStreamPatch(text) {
      if (this._unloaded) return
      const idx = this.data.messages.findIndex(m => m.messageId === 'local-processing')
      if (idx === -1) return
      const patch = {}
      patch['messages[' + idx + '].isProcessing'] = false
      patch['messages[' + idx + '].isStreaming'] = true
      patch['messages[' + idx + '].content'] = text
      patch.scrollInto = 'msg-bottom'
      this.setData(patch)
      // 兼容测试桩 Object.assign 版 setData（不解析路径键），真机运行时 setData 已更新对应元素不会进入该分支
      if (this.data.messages[idx] && this.data.messages[idx].content !== text) {
        this.data.messages[idx] = { ...this.data.messages[idx], isProcessing: false, isStreaming: true, content: text }
      }
    },
    flushStreamUpdate() {
      if (this._streamTimer && typeof clearTimeout === 'function') {
        clearTimeout(this._streamTimer)
      }
      this._streamTimer = null
      if (this._streamBuffer != null) {
        const text = this._streamBuffer
        this._streamBuffer = null
        this._lastStreamFlushAt = Date.now()
        this.applyStreamPatch(text)
      }
    },
    queueStreamUpdate(nextText, immediate) {
      this._streamBuffer = nextText
      if (immediate || typeof setTimeout !== 'function') {
        this.flushStreamUpdate()
        return
      }
      const now = Date.now()
      const elapsed = now - (this._lastStreamFlushAt || 0)
      if (!this._streamTimer && elapsed >= STREAM_THROTTLE_MS) {
        this.flushStreamUpdate()
        return
      }
      if (!this._streamTimer) {
        this._streamTimer = setTimeout(() => this.flushStreamUpdate(), Math.max(16, STREAM_THROTTLE_MS - elapsed))
      }
    },
    async submitRequest(payload) {
      let receivedContent = false
      let currentStreamText = ''
      this._lastStreamFlushAt = 0
      try {
        if (!payload.sessionId) {
          const session = await api.createSession(payload.question.slice(0, 30))
          if (this._unloaded) return
          payload = { ...payload, sessionId: String(session.sessionId) }
          this.setData({ sessionId: payload.sessionId, pendingRequest: payload })
        }
        let result
        if (typeof api.askStream === 'function') {
          try {
            const streamPromise = api.askStream(payload, (eventName, eventData) => {
              if (this._unloaded) return
              if (eventName === 'delta' && eventData && typeof eventData.text === 'string' && eventData.text) {
                receivedContent = true
                currentStreamText += eventData.text
                this.queueStreamUpdate(currentStreamText, false)
              } else if (eventName === 'replace' && eventData && typeof eventData.text === 'string') {
                receivedContent = true
                currentStreamText = eventData.text
                this.queueStreamUpdate(currentStreamText, true)
              }
            })
            this._activeStream = streamPromise
            if (streamPromise && typeof streamPromise.abort === 'function') {
              this.setData({ canStop: true })
            }
            result = await streamPromise
            this.flushStreamUpdate()
          } catch (streamErr) {
            this.flushStreamUpdate()
            if (shouldFallbackToSync(streamErr, receivedContent) && typeof api.ask === 'function') {
              this._activeStream = null
              this.setData({ canStop: false })
              result = await api.ask(payload)
            } else {
              throw streamErr
            }
          }
        } else {
          result = await api.ask(payload)
        }
        if (this._unloaded) return
        if (result && result.status === 'COMPLETED') this.setData({ pendingRequest: null })
        await this.loadMessages()
      } catch (e) {
        if (this._unloaded) return
        if (e && e.aborted) {
          const kept = this.data.messages.map(m =>
            m.messageId === 'local-processing'
              ? { ...m, isProcessing: false, isStreaming: false, content: m.content || '已停止本次生成。' }
              : m
          )
          this.setData({
            messages: kept,
            pendingRequest: null,
            errorMsg: ''
          })
        } else {
          this.setData({
            messages: this.data.messages.filter(m => m.messageId !== 'local-processing'),
            errorMsg: (e && e.message ? e.message : '回答生成失败') + '，可重试查看结果或放弃本次问题'
          })
        }
      } finally {
        this.clearStreamResources(false)
        if (!this._unloaded) this.setData({ generating: false, canStop: false })
      }
    },
    viewSources(e) {
      const id = (e && e.detail && e.detail.id) || (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id)
      const message = this.data.messages.find(m => String(m.messageId) === String(id))
      if (!message?.hasSources || this.data.sourceLoading) return
      const version = this._sourceVersion = (this._sourceVersion || 0) + 1
      this.setData({ sourceLoading: true, visibleSources: [] })
      return api.sources(id).then(visibleSources => {
        if (version === this._sourceVersion && !this._unloaded) this.setData({ visibleSources })
      }).catch(e => {
        if (version === this._sourceVersion && !this._unloaded) this.setData({ visibleSources: null, errorMsg: e.message })
      }).finally(() => { if (version === this._sourceVersion && !this._unloaded) this.setData({ sourceLoading: false }) })
    },
    closeSources() { this._sourceVersion = (this._sourceVersion || 0) + 1; this.setData({ visibleSources: null, sourceLoading: false }) },
    stopTap() {},
    copySource(e) {
      const index = e && e.detail && e.detail.index !== undefined ? e.detail.index : e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index
      const source = (this.data.visibleSources || [])[Number(index)]
      if (source?.sourceUrl) wx.setClipboardData({ data: source.sourceUrl })
    }
  }
}

module.exports = { createQaPage, markDoctorReplySeen }
