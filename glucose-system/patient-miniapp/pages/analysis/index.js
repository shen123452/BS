const { ensureSession } = require('../../utils/session')
const api = require('../../api/index')
const { drawTrend } = require('../../utils/trendCanvas')
const { drawAgp } = require('../../utils/agpCanvas')
const { drawForecast } = require('../../utils/forecastCanvas')

const STATUS_MAP = {
  QUALIFIED: ['tag-success', '数据充足'],
  DESCRIPTIVE_ONLY: ['tag-real', '描述性统计'],
  INSUFFICIENT_CGM: ['tag-warn', 'CGM 数据不足'],
  NO_DATA: ['tag-warn', '暂无记录']
}
const REASON_TEXT = {
  SMBG_NOT_TIME_BASED: '指尖血糖为单点测量，不计算全天时间占比（TIR）',
  TARGET_NOT_CONFIGURED: '部分测量类型尚未设置目标，未计入达标率',
  SHORT_WINDOW: '统计周期不足 14 个完整日',
  LOW_COVERAGE: '连续监测覆盖率不足 70%',
  INSUFFICIENT_SAMPLES: '有效样本量不足',
  INSUFFICIENT_SLOT_DAYS: '部分半小时时段覆盖不足 7 天，已留白不做填补'
}

function buildPlainSummary(summary, dataSource) {
  if (!summary || !summary.pointCount) return ''
  const parts = []
  if (dataSource === 'CGM') {
    if (summary.tir != null) {
      if (summary.tir >= 70) parts.push('目标内时间达到 ' + summary.tir + '%（常见成人参考 ≥70%），整体控糖较稳定。')
      else if (summary.tir >= 50) parts.push('目标内时间为 ' + summary.tir + '%，仍有提升空间，可结合每日概览查看偏高或偏低时段。')
      else parts.push('目标内时间为 ' + summary.tir + '%，偏离目标区间时间较多，建议复诊时与医生核对方案。')
      if (summary.tbr != null && summary.tbr > 4) parts.push('低于目标时间占比 ' + summary.tbr + '%，需留意防范低血糖。')
    } else {
      parts.push('当前完整日数据尚未达到 14 天且覆盖率 70% 的门槛，仅展示均数与波动参考。')
    }
  } else {
    if (summary.measurementInRangeRate != null) {
      parts.push('已设目标的指尖血测量中，' + summary.measurementInRangeRate + '% 落在您设定的目标内（' + summary.inTargetCount + '/' + summary.eligiblePointCount + ' 次）。')
    } else {
      parts.push('已汇总 ' + summary.pointCount + ' 次指尖血记录，可到「我的 → 血糖目标范围」设置分时段目标以统计达标率。')
    }
  }
  if (summary.cv != null) {
    parts.push(summary.cv <= 36 ? '血糖相对波动 CV 为 ' + summary.cv + '%，整体较平稳。' : '血糖相对波动 CV 为 ' + summary.cv + '%（高于 36% 常见平稳线），波动偏大。')
  }
  return parts.join('')
}

function formatBaseTime(ts) {
  if (!ts) return ''
  return String(ts).replace('T', ' ').slice(0, 16)
}

function findHorizonRange(predictions, targetMinutes) {
  if (!Array.isArray(predictions) || !predictions.length) return ''
  let hit = predictions.find(p => Number(p.offsetMinutes) >= targetMinutes)
  if (!hit) hit = predictions[predictions.length - 1]
  if (!hit || hit.lower == null || hit.upper == null) return ''
  return hit.lower + '–' + hit.upper
}

Page({
  data: {
    days: 7,
    dataSource: 'SMBG',
    loading: true,
    errorMsg: '',
    summary: null,
    plainSummary: '',
    daily: [],
    trend: null,
    statusTag: [],
    reasons: [],
    adequacyPct: null,
    validHours: null,
    showAgpDetails: false,
    agp: null, agpLoading: false, agpError: '', agpTimes: [], selectedAgp: null, selectedAgpIndex: 0,
    forecast: null, forecastLoading: false, forecastError: '', forecastTrendText: '', forecastRiskTag: [],
    forecastBaseTime: '', forecastWindowTag: '', forecastWindowClass: 'tag-info',
    forecastRange30: '', forecastRange60: '', forecastNoteText: ''
  },

  onShow() { return ensureSession().then(ready => { if (ready) return this.load() }).catch(e => this.setData({ errorMsg: e.message, loading: false })) },
  goRecord() { wx.navigateTo({ url: '/pages/glucose/record' }) },
  goImport() { wx.navigateTo({ url: '/subpackages/import/pages/preview' }) },

  load() {
    const version = this._loadVersion = (this._loadVersion || 0) + 1
    this.setData({
      loading: true, errorMsg: '', plainSummary: '',
      agp: null, agpLoading: false, agpError: '', selectedAgp: null,
      forecast: null, forecastLoading: false, forecastError: '', forecastTrendText: '', forecastRiskTag: [],
      forecastBaseTime: '', forecastWindowTag: '', forecastRange30: '', forecastRange60: '', forecastNoteText: ''
    })
    const end = new Date()
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate())
    start.setDate(start.getDate() - this.data.days)
    const fmt = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
    const params = { startDate: fmt(start), endDate: fmt(end), dataSource: this.data.dataSource }
    this._lastParams = params
    return Promise.all([api.summary(params), api.daily(params), api.trend(params)]).then(([summary, daily, trend]) => {
      if (version !== this._loadVersion) return
      this.setData({
        summary,
        plainSummary: buildPlainSummary(summary, params.dataSource),
        daily,
        trend,
        loading: false,
        statusTag: STATUS_MAP[summary.metricStatus] || ['', summary.metricStatus],
        reasons: (summary.reasonCodes || []).map(r => REASON_TEXT[r] || r),
        adequacyPct: summary.dataAdequacy != null ? Math.round(summary.dataAdequacy * 1000) / 10 : null,
        validHours: summary.validMonitoringMinutes != null ? Math.round(summary.validMonitoringMinutes / 60) : null
      }, () => this.drawChart())
      if (params.dataSource === 'CGM') {
        this.loadForecast(params, version)
        return this.loadAgp(params, version)
      }
    }).catch(e => {
      if (version !== this._loadVersion) return
      this.setData({ loading: false, errorMsg: e.message })
    })
  },

  loadAgp(params, version) {
    const reqParams = params || this._lastParams || { dataSource: this.data.dataSource }
    const reqVersion = version != null ? version : this._loadVersion
    this.setData({ agpLoading: true, agpError: '' })
    return api.agp(reqParams).then(agp => {
      if (reqVersion !== this._loadVersion) return
      const index = Math.max(0, (agp.slots || []).findIndex(s => s.p50 != null))
      this.setData({ agp, agpTimes: (agp.slots || []).map(s => s.time), selectedAgpIndex: index, selectedAgp: (agp.slots || [])[index] || null, agpLoading: false }, () => this.drawAgpChart())
    }).catch(e => {
      if (reqVersion === this._loadVersion) this.setData({ agpLoading: false, agpError: e.message })
    })
  },
  loadForecast(params, version) {
    if (typeof api.forecast !== 'function') return Promise.resolve()
    const reqParams = params || this._lastParams || { dataSource: this.data.dataSource }
    const reqVersion = version != null ? version : this._loadVersion
    this.setData({ forecastLoading: true, forecastError: '' })
    const trendMap = { RISING: '趋势上升', FALLING: '趋势下降', STABLE: '相对平稳' }
    return api.forecast(reqParams).then(forecast => {
      if (reqVersion !== this._loadVersion) return
      const severe = !!forecast.severe
      const riskMap = {
        LOW_RISK: ['tag-danger', severe ? '预测显著偏低' : '预测偏低'],
        HIGH_RISK: [severe ? 'tag-danger' : 'tag-warn', severe ? '预测显著偏高' : '预测偏高'],
        IN_RANGE: ['tag-success', '预测在目标内'],
        NORMAL: ['tag-success', '预测在目标内']
      }
      const isHist = !!forecast.isHistoricalWindow
      const isStale = !!forecast.stale
      const forecastWindowTag = isHist
        ? '历史窗口末尾推算'
        : isStale
          ? '基准数据已滞后'
          : '实时趋势推算'
      const forecastWindowClass = isHist || isStale ? 'tag-warn' : 'tag-real'
      const errParts = []
      if (forecast.mae != null && forecast.rmse != null) {
        errParts.push('近期回测误差 MAE ' + forecast.mae + ' / RMSE ' + forecast.rmse + ' mmol/L')
      }
      if (forecast.riskNote) errParts.push(forecast.riskNote)
      if (forecast.disclaimer) errParts.push(forecast.disclaimer)
      this.setData({
        forecast,
        forecastLoading: false,
        forecastTrendText: trendMap[forecast.trendDirection] || '',
        forecastRiskTag: riskMap[forecast.riskLevel] || [],
        forecastBaseTime: formatBaseTime(forecast.baseTime),
        forecastWindowTag,
        forecastWindowClass,
        forecastRange30: findHorizonRange(forecast.predictions, 30),
        forecastRange60: findHorizonRange(forecast.predictions, 60),
        forecastNoteText: errParts.join('。')
      }, () => this.drawForecastChart())
    }).catch(e => {
      if (reqVersion === this._loadVersion) this.setData({ forecastLoading: false, forecastError: e.message || '预测加载失败' })
    })
  },
  retryAgp() { return this._lastParams ? this.loadAgp(this._lastParams, this._loadVersion) : this.load() },
  retryForecast() { return this._lastParams ? this.loadForecast(this._lastParams, this._loadVersion) : this.load() },
  toggleAgpDetails() { this.setData({ showAgpDetails: !this.data.showAgpDetails }, () => this.drawAgpChart()) },
  drawAgpChart() {
    if (!this.data.agp || !this.data.agp.qualifiedSlotCount || !this.data.showAgpDetails) return
    if (typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') return
    const version = this._loadVersion
    wx.createSelectorQuery().select('#agp-chart').fields({ node: true, size: true, rect: true }).exec(result => {
      if (version !== this._loadVersion || !result || !result[0] || !result[0].node) return
      const { node, width, height, left } = result[0]
      const ratio = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio
      this._agpBounds = { left, width }
      node.width = width * ratio; node.height = height * ratio
      const context = node.getContext('2d'); context.scale(ratio, ratio)
      drawAgp(context, width, height, this.data.agp, this.data.selectedAgpIndex)
    })
  },
  drawForecastChart() {
    const forecast = this.data.forecast
    if (!forecast || forecast.status !== 'READY' || !forecast.predictions || !forecast.predictions.length) return
    if (typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') return
    const version = this._loadVersion
    wx.createSelectorQuery().select('#forecast-chart').fields({ node: true, size: true }).exec(result => {
      if (version !== this._loadVersion || !result || !result[0] || !result[0].node) return
      const { node, width, height } = result[0]
      const ratio = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio
      node.width = width * ratio; node.height = height * ratio
      const context = node.getContext('2d'); context.scale(ratio, ratio)
      drawForecast(context, width, height, forecast)
    })
  },
  selectAgp(e) {
    const index = Number(e.detail.value)
    if (!this.data.agp || !this.data.agp.slots[index]) return
    this.setData({ selectedAgpIndex: index, selectedAgp: this.data.agp.slots[index] }, () => this.drawAgpChart())
  },
  touchAgp(e) {
    const touch = (e.changedTouches || [])[0], bounds = this._agpBounds
    if (!touch || !bounds || !Number.isFinite(touch.clientX) || !Number.isFinite(bounds.left)) return
    const index = Math.max(0, Math.min(47, Math.floor((touch.clientX - bounds.left - 36) / (bounds.width - 48) * 48)))
    this.selectAgp({ detail: { value: index } })
  },
  onResize() { if (!this.data.loading) { this.drawChart(); this.drawForecastChart(); this.drawAgpChart() } },
  onUnload() { this._loadVersion = (this._loadVersion || 0) + 1 },

  drawChart() {
    if (!this.data.trend?.points?.length) return
    if (typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') return
    const version = this._loadVersion
    wx.createSelectorQuery().select('#glucose-trend').fields({ node: true, size: true }).exec(result => {
      if (version !== this._loadVersion || !result?.[0]?.node) return
      const { node, width, height } = result[0]
      const ratio = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio
      node.width = width * ratio; node.height = height * ratio
      const context = node.getContext('2d'); context.scale(ratio, ratio)
      const isCgm = this.data.dataSource === 'CGM'
      const low = isCgm && this.data.summary ? this.data.summary.targetLow : null
      const high = isCgm && this.data.summary ? this.data.summary.targetHigh : null
      drawTrend(context, width, height, this.data.trend, low, high)
    })
  },

  setDays(e) { this.setData({ days: Number(e.currentTarget.dataset.days) }); this.load() },
  setSource(e) { this.setData({ dataSource: e.currentTarget.dataset.source }); this.load() }
})
