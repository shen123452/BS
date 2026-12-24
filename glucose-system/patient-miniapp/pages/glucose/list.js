const api = require('../../api/index')
const { ensureSession } = require('../../utils/session')

const MEASURE_TYPES = [
  { value: 1, label: '空腹' },
  { value: 2, label: '餐前' },
  { value: 3, label: '餐后2小时' },
  { value: 4, label: '睡前' },
  { value: 5, label: '随机' },
  { value: 6, label: '凌晨' }
]

Page({
  data: {
    loading: false,
    records: [],
    total: 0,
    date: '',
    dataSource: '',
    measureType: null,
    measureTypes: MEASURE_TYPES,
    emptyTitle: '',
    emptyTip: '',
    pageNum: 1, hasMore: false, loadingMore: false, errorMsg: '',
    editing: null
  },

  onLoad(options) {
    if (options && options.source) {
      this.setData({ dataSource: options.source })
    }
  },

  onShow() {
    const globalData = getApp().globalData
    if (globalData.recordSource !== undefined) {
      this.setData({ dataSource: globalData.recordSource })
      delete globalData.recordSource
    }
    return ensureSession().then(ready => { if (ready) return this.load() })
      .catch(e => this.setData({ loading: false, errorMsg: e.message }))
  },

  load() {
    this._loadVersion = (this._loadVersion || 0) + 1
    this.setData({ loading: true, loadingMore: false, pageNum: 1, errorMsg: '' })
    return this.fetchPage(1, false)
  },

  onReachBottom() { this.loadMore() },
  loadMore() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return
    this.setData({ loadingMore: true })
    return this.fetchPage(this.data.pageNum + 1, true)
  },

  fetchPage(pageNum, append) {
    const version = this._loadVersion
    return api.listGlucose({
      pageNum,
      pageSize: 20,
      dataSource: this.data.dataSource || undefined,
      measureType: this.data.measureType || undefined,
      date: this.data.date || undefined
    }).then(data => {
      if (version !== this._loadVersion) return
      const records = (data.records || []).map(r => ({
        ...r,
        isSmbg: r.dataSource === 'SMBG' && r.ingestMethod === 'MANUAL',
        readOnlyText: r.ingestMethod === 'GENERATOR' ? '演示生成' : '批次管理',
        riskText: r.riskFlag && r.riskFlag !== 'NONE'
          ? (r.riskFlag.includes('SEVERE') ? '严重' : '') + (r.riskFlag.indexOf('LOW') === 0 ? '低' : '高') + '提醒'
          : ''
      }))
      const filtered = this.data.date || this.data.dataSource || this.data.measureType
      const allRecords = append ? this.data.records.concat(records) : records
      this.setData({
        records: allRecords,
        pageNum,
        hasMore: allRecords.length < Number(data.total || 0),
        total: Number(data.total || 0),
        loading: false,
        loadingMore: false,
        emptyTitle: filtered ? '没有符合条件的记录' : '还没有任何记录',
        emptyTip: filtered ? '可以切换来源、测量类型或清除筛选' : '记下第一次测量，记录会按时间保存在这里'
      })
    }).catch(e => {
      if (version !== this._loadVersion) return
      this.setData({ loading: false, loadingMore: false, errorMsg: e.message })
    })
  },

  setSource(e) {
    const source = e.currentTarget.dataset.source
    const nextSource = this.data.dataSource === source ? '' : source
    this.setData({
      dataSource: nextSource,
      measureType: nextSource === 'CGM' ? null : this.data.measureType
    })
    this.load()
  },

  setMeasureType(e) {
    const raw = e.currentTarget.dataset.type
    const value = raw === '' || raw === null || raw === undefined ? null : Number(raw)
    this.setData({ measureType: this.data.measureType === value ? null : value })
    this.load()
  },

  onDateChange(e) {
    this.setData({ date: e.detail.value })
    this.load()
  },

  clearDate() {
    this.setData({ date: '' })
    this.load()
  },

  goRecord() { wx.navigateTo({ url: '/pages/glucose/record' }) },
  goImport() { wx.navigateTo({ url: '/subpackages/import/pages/preview' }) },
  clearFilters() { this.setData({ date: '', dataSource: '', measureType: null }); return this.load() },

  editRecord(e) {
    const r = this.data.records.find(x => String(x.id) === String(e.currentTarget.dataset.id))
    if (!r) return
    if (r.dataSource !== 'SMBG') {
      wx.showToast({ title: 'CGM 记录不支持单条编辑,请通过批次撤销纠正', icon: 'none', duration: 2500 })
      return
    }
    this.setData({
      editing: {
        id: r.id,
        measuredAt: r.measuredAt,
        glucose: String(r.glucoseMmol || ''),
        measureType: Number(r.measureType || 5),
        note: r.note || '',
        error: '',
        saving: false
      }
    })
  },

  closeEdit() {
    if (this.data.editing && this.data.editing.saving) return
    this.setData({ editing: null })
  },

  stopTap() {},

  onEditInput(e) {
    if (!this.data.editing) return
    const field = e.currentTarget.dataset.field
    this.setData({ editing: { ...this.data.editing, [field]: e.detail.value, error: '' } })
  },

  onEditPickType(e) {
    if (!this.data.editing) return
    this.setData({ editing: { ...this.data.editing, measureType: Number(e.currentTarget.dataset.value), error: '' } })
  },

  saveEdit() {
    const ed = this.data.editing
    if (!ed || ed.saving) return
    const raw = String(ed.glucose || '').trim()
    const v = Number(raw)
    if (raw === '' || Number.isNaN(v)) {
      this.setData({ editing: { ...ed, error: '请输入血糖值' } }); return
    }
    if (!/^\d+(\.\d?)?$/.test(raw)) {
      this.setData({ editing: { ...ed, error: '血糖值最多一位小数' } }); return
    }
    if (v < 0.5 || v > 40.0) {
      this.setData({ editing: { ...ed, error: '数值须在 0.5 – 40.0 mmol/L 之间' } }); return
    }
    this.setData({ editing: { ...ed, saving: true, error: '' } })
    return api.updateGlucose(ed.id, {
      measuredAt: ed.measuredAt,
      glucoseMmol: v,
      measureType: Number(ed.measureType),
      note: String(ed.note || '').trim() || undefined
    }).then(() => {
      this.setData({ editing: null })
      if (typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
        wx.showToast({ title: '已修改' })
      }
      return this.load()
    }).catch(err => {
      this.setData({ editing: { ...this.data.editing, saving: false, error: err.message || '修改失败' } })
    })
  },

  deleteRecord(e) {
    const r = this.data.records.find(x => String(x.id) === String(e.currentTarget.dataset.id))
    if (!r) return
    wx.showModal({
      title: '删除记录',
      content: '确认删除 ' + r.measuredAt + ' 的 ' + r.glucoseMmol + ' mmol/L 记录?删除后相关预警将重新计算,无法恢复。',
      confirmColor: '#B44D4D',
      success: res => {
        if (!res.confirm) return
        api.deleteGlucose(r.id).then(() => {
          wx.showToast({ title: '已删除' })
          this.load()
        }).catch(err => wx.showToast({ title: err.message, icon: 'none' }))
      }
    })
  }
})
