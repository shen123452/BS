Component({
  options: {
    styleIsolation: 'apply-shared',
    virtualHost: true
  },
  properties: {
    isTab: { type: Boolean, value: false },
    sessionId: { type: String, value: '' },
    messages: { type: Array, value: [] },
    input: { type: String, value: '' },
    generating: { type: Boolean, value: false },
    loading: { type: Boolean, value: false },
    errorMsg: { type: String, value: '' },
    scrollInto: { type: String, value: '' },
    pendingRequest: { type: Object, value: null },
    visibleSources: { type: null, value: null },
    sourceLoading: { type: Boolean, value: false },
    knowledgeHint: { type: String, value: '' },
    suggestions: { type: Array, value: [] },
    canStop: { type: Boolean, value: false }
  },
  methods: {
    onNew() { this.triggerEvent('new') },
    onHistory() { this.triggerEvent('history') },
    onChoose(e) {
      this.triggerEvent('choose', { question: e.currentTarget.dataset.question })
    },
    onViewSources(e) {
      this.triggerEvent('viewsources', { id: e.currentTarget.dataset.id })
    },
    onCloseSources() { this.triggerEvent('closesources') },
    onCopySource(e) {
      this.triggerEvent('copysource', { index: e.currentTarget.dataset.index })
    },
    onReload() { this.triggerEvent('reload') },
    onRetry() { this.triggerEvent('retry') },
    onDiscard() { this.triggerEvent('discard') },
    onStop() { this.triggerEvent('stop') },
    onInput(e) { this.triggerEvent('input', { value: e.detail.value }) },
    onSend() { this.triggerEvent('send') },
    stopTap() {}
  }
})
