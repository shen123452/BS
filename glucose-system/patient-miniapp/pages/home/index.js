const api = require('../../api/index')
const { ensureSession } = require('../../utils/session')

const DEFAULT_SOURCES = [
  { key: 'SMBG', label: '指尖血糖', empty: '还没有手工记录' },
  { key: 'CGM', label: '连续监测', empty: '尚未导入监测数据' }
]
const SEEN_DOCTOR_REPLY_KEY = 'qaSeenDoctorReplyAt'

function riskMeta(flag) {
  if (!flag || flag === 'NONE') return { riskClass: 'reading-normal', riskTagClass: 'tag-success', riskLabel: '基础范围' }
  if (flag === 'LOW_SEVERE') return { riskClass: 'reading-danger', riskTagClass: 'tag-danger', riskLabel: '严重偏低' }
  if (flag === 'LOW') return { riskClass: 'reading-danger', riskTagClass: 'tag-danger', riskLabel: '偏低' }
  if (flag === 'HIGH_SEVERE') return { riskClass: 'reading-danger', riskTagClass: 'tag-danger', riskLabel: '严重偏高' }
  if (flag === 'HIGH') return { riskClass: 'reading-warn', riskTagClass: 'tag-warn', riskLabel: '偏高' }
  return { riskClass: 'reading-normal', riskTagClass: 'tag-muted', riskLabel: '' }
}

function formatReadingTime(ts) {
  if (!ts) return ''
  const s = String(ts).replace('T', ' ')
  return s.length >= 16 ? s.slice(5, 16) : s
}

function checkDoctorReplyUnread(latestDoctorReplyAt) {
  if (!latestDoctorReplyAt) return false
  try {
    const seen = typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function'
      ? (wx.getStorageSync(SEEN_DOCTOR_REPLY_KEY) || '')
      : ''
    return String(latestDoctorReplyAt) > String(seen)
  } catch (e) {
    return false
  }
}

Page({
  data: {
    dataMode: 'REAL',
    todayLabel: '',
    loading: true,
    errorMsg: '',
    overview: null,
    sources: DEFAULT_SOURCES,
    selectedSource: 'SMBG',
    todayCount: 0,
    hasNewDoctorReply: false,
    latestDoctorReplyText: '',
    medication: null, medicationError: '', medicationLoading: true
  },

  onShow() {
    const now = new Date()
    const week = ['日', '一', '二', '三', '四', '五', '六']
    const patch = {
      dataMode: (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function' && wx.getStorageSync('dataMode')) || 'REAL',
      todayLabel: `${now.getMonth() + 1}月${now.getDate()}日 · 周${week[now.getDay()]}`
    }
    if (!this.data.sources || !this.data.sources.length) {
      patch.sources = DEFAULT_SOURCES
    }
    this.setData(patch)
    return ensureSession().then(ready => { if (ready) return this.load() })
      .catch(e => this.setData({ loading: false, errorMsg: e.message }))
  },

  load() {
    this.loadMedication()
    this.setData({ loading: !this.data.overview, errorMsg: '' })
    return api.latest().then(overview => {
      const baseSources = this.data.sources && this.data.sources.length ? this.data.sources : DEFAULT_SOURCES
      const sources = baseSources.map(s => {
        const item = (overview && overview[s.key]) || {}
        const latest = item.latest || null
        const risk = latest ? riskMeta(latest.riskFlag) : { riskClass: '', riskTagClass: '', riskLabel: '' }
        return {
          ...s,
          latest,
          latestTimeText: latest ? formatReadingTime(latest.measuredAt) : s.empty,
          riskClass: risk.riskClass,
          riskTagClass: risk.riskTagClass,
          riskLabel: risk.riskLabel,
          todayCount: item.todayCount || 0,
          todayAvg: item.todayAvg,
          todayMin: item.todayMin,
          todayMax: item.todayMax,
          sparseTip: s.key === 'SMBG' && item.todayCount > 0 && item.todayCount < 4
        }
      })
      const latestDoctorReplyAt = overview && overview.latestDoctorReplyAt ? String(overview.latestDoctorReplyAt) : ''
      const hasNewDoctorReply = checkDoctorReplyUnread(latestDoctorReplyAt)
      const app = typeof getApp === 'function' ? getApp() : null
      if (app && app.globalData && latestDoctorReplyAt) {
        app.globalData.latestDoctorReplyAt = latestDoctorReplyAt
      }
      if (typeof wx !== 'undefined') {
        if (hasNewDoctorReply && typeof wx.showTabBarRedDot === 'function') {
          wx.showTabBarRedDot({ index: 3, fail: () => {} })
        } else if (!hasNewDoctorReply && typeof wx.hideTabBarRedDot === 'function') {
          wx.hideTabBarRedDot({ index: 3, fail: () => {} })
        }
      }
      this.setData({
        overview,
        sources,
        todayCount: sources.reduce((total, item) => total + item.todayCount, 0),
        hasNewDoctorReply,
        latestDoctorReplyText: latestDoctorReplyAt ? formatReadingTime(latestDoctorReplyAt) : '',
        loading: false
      })
    }).catch(e => {
      this.setData({ loading: false, errorMsg: e.message })
    })
  },

  loadMedication() {
    this.setData({ medicationLoading: !this.data.medication, medicationError: '' })
    return api.medicationDay().then(medication => this.setData({ medication }))
      .catch(e => this.setData({ medicationError: e.message }))
      .finally(() => this.setData({ medicationLoading: false }))
  },
  goMedication() { wx.navigateTo({ url: '/subpackages/medication/pages/index' }) },

  goRecord() { wx.navigateTo({ url: '/pages/glucose/record' }) },
  pickSource(e) { this.setData({ selectedSource: e.currentTarget.dataset.source }) },
  goList(e) {
    getApp().globalData.recordSource = e.currentTarget.dataset.source
    wx.switchTab({ url: '/pages/glucose/list' })
  },
  goAlerts() { wx.navigateTo({ url: '/subpackages/alert/pages/list' }) },
  goQa() { wx.switchTab({ url: '/pages/qa/index' }) },
  goAnalysis() { wx.switchTab({ url: '/pages/analysis/index' }) },
  goImport() { wx.navigateTo({ url: '/subpackages/import/pages/preview' }) }
})
