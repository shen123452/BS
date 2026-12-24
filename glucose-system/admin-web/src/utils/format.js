export function formatDateTime(value) {
  if (!value) return '—'
  const text = String(value).trim()
  if (!text) return '—'
  return text.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/, '$1 $2')
}

export function safeRedirect(path) {
  if (typeof path !== 'string') return '/'
  const trimmed = path.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/'
  if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed.startsWith('/login/')) return '/'
  return trimmed
}

export function alertEventStatusText(status) {
  return ({
    OPEN: '近期仍有异常',
    ENDED: '已平稳结束',
    END_UNKNOWN: '结束时间未知',
    INVALIDATED: '已失效（记录变更）'
  })[status] || '状态未知'
}
