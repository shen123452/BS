import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { analysisWindow, completeDayRange, formatLocalDate } from '../src/utils/analysisDates.js'
import { localTimestamp, trendGeometry } from '../src/utils/trendGeometry.js'
import { alertEventStatusText, formatDateTime, safeRedirect } from '../src/utils/format.js'

function runSfcScript(relPath, expose, extra = {}) {
  const text = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8')
  const script = text.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
  const context = vm.createContext({
    ref: value => ({ value }),
    reactive: value => value,
    computed: fn => ({ get value() { return fn() } }),
    watch() {},
    onMounted() {},
    onBeforeUnmount() {},
    nextTick: cb => cb?.(),
    defineProps: () => extra.__props || {},
    defineEmits: () => extra.__emit || (() => {}),
    useAuthStore: () => ({ isAdmin: true, isDoctor: false }),
    ElMessage: { success() {}, error() {} },
    ElMessageBox: { confirm: () => Promise.resolve() },
    completeDayRange, analysisWindow, formatLocalDate,
    localTimestamp, trendGeometry,
    formatDateTime, safeRedirect, alertEventStatusText,
    ...extra
  })
  vm.runInContext(script + `\nglobalThis.exposed = { ${expose} };`, context)
  return { text, exposed: context.exposed }
}

test('AlertsView: 选择“实时数据”(isHistorical=0) 正确透传 0，不丢失为 undefined；配色按 level 统一并兼容 INVALIDATED', async () => {
  const listCalls = []
  const { text, exposed } = runSfcScript('../src/views/AlertsView.vue', 'query, load, openHandle, dialog', {
    alertsApi: { list: async q => { listCalls.push(q); return { records: [], total: 0 } } },
    patientsApi: { list: async () => ({ records: [] }) }
  })
  exposed.query.isHistorical = 0
  await exposed.load()
  assert.equal(listCalls[0].isHistorical, 0)

  exposed.query.isHistorical = ''
  await exposed.load()
  assert.equal(listCalls[1].isHistorical, undefined)

  assert.match(text, /row\.level === 3 \? 'st-danger' : 'st-warning'/)
  assert.doesNotMatch(text, /row\.alertType === 'LOW' \? 'st-danger' : 'st-warning'/)
  assert.match(text, /INVALIDATED/)
  assert.match(text, /handlerName/)
})

test('AlertHandleDrawer: 已处理或已失效预警阻止二次提交，模板展示 handlerName / handledAt / handleNote', async () => {
  let calls = 0
  const { text, exposed } = runSfcScript('../src/components/AlertHandleDrawer.vue', 'submit, isEditable', {
    __props: { modelValue: true, alert: { id: '1', version: '2', handleStatus: 'HANDLED', eventStatus: 'ENDED', handlerName: '王医生', handledAt: '2026-10-20 12:00:00', handleNote: '已电话随访' } },
    alertsApi: { handle: async () => { calls++ } }
  })
  assert.equal(exposed.isEditable({ handleStatus: 'HANDLED', eventStatus: 'ENDED' }), false)
  assert.equal(exposed.isEditable({ handleStatus: 'PENDING', eventStatus: 'INVALIDATED' }), false)
  assert.equal(exposed.isEditable({ handleStatus: 'PENDING', eventStatus: 'OPEN' }), true)
  await exposed.submit()
  assert.equal(calls, 0)
  assert.match(text, /alert\.handlerName/)
  assert.match(text, /alert\.handledAt/)
  assert.match(text, /alert\.handleNote/)
})

test('GlucoseView: 修复 LOW_SEVERE/HIGH_SEVERE、inTargetCount、SMBG 不画 CGM 绿带，且分页不与 loadAll 竞态卡死 loading', async () => {
  let resolveAll
  const { text, exposed } = runSfcScript('../src/views/GlucoseView.vue', 'filters, patientId, loading, recordsLoading, loadAll, loadRecords', {
    useRoute: () => ({ query: { patientId: '999', startDate: '2026-10-01', endDate: '2026-10-14' } }),
    glucoseApi: {
      summary: () => new Promise(r => { resolveAll = r }),
      daily: async () => [],
      trend: async () => ({ dataSource: 'SMBG', points: [{ time: '2026-10-10 08:00:00', value: 8.5 }] }),
      records: async q => ({ records: [{ measuredAt: '2026-10-10 08:00:00', riskFlag: 'HIGH_SEVERE' }], total: 40 })
    }
  })

  // 验证深链初始化
  assert.equal(exposed.patientId.value, '999')
  assert.deepEqual([...exposed.filters.dateRange], ['2026-10-01', '2026-10-14'])

  // 竞态测试：loadAll 未完成时触发 loadRecords，loading 必须正常恢复 false
  const allTask = exposed.loadAll()
  assert.equal(exposed.loading.value, true)
  await exposed.loadRecords()
  assert.equal(exposed.recordsLoading.value, false)
  resolveAll({ pointCount: 5, inTargetCount: 2, eligiblePointCount: 5 })
  await allTask
  assert.equal(exposed.loading.value, false)

  // 模板临床口径断言
  assert.match(text, /LOW_SEVERE:\s*\['st-danger',\s*'严重偏低'\]/)
  assert.match(text, /HIGH_SEVERE:\s*\['st-danger',\s*'严重偏高'\]/)
  assert.match(text, /filters\.summary\.inTargetCount/)
  assert.match(text, /:low="filters\.dataSource === 'CGM' \? filters\.summary\.targetLow : null"/)
  assert.match(text, /v-loading="recordsLoading"/)
})

test('GlucoseTrend & trendGeometry: SMBG 不绘制 CGM 目标带、保留 riskFlag、生成中间时间刻度、去掉硬编码14日文案', () => {
  const smbg = trendGeometry({
    dataSource: 'SMBG',
    points: [
      { time: '2026-10-10 08:00:00', value: 8.5, riskFlag: 'HIGH' },
      { time: '2026-10-12 08:00:00', value: 2.8, riskFlag: 'LOW_SEVERE' }
    ]
  }, 3.9, 10.0)
  assert.equal(smbg.band, null)
  assert.equal(smbg.points[0].riskFlag, 'HIGH')
  assert.equal(smbg.xTicks.length, 5)

  const trendText = fs.readFileSync(new URL('../src/components/GlucoseTrend.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(trendText, /14日完整窗口/)
  assert.match(trendText, /v-if="geometry\.band"/)
  assert.match(trendText, /gap\.width >= 34/)
})

test('GlucoseForecast: 展示完整基准日期、支持 stale/isHistoricalWindow/severe/NORMAL，且按真实时间戳计算 X 轴比例', () => {
  const sample = {
    status: 'READY',
    isHistoricalWindow: true,
    stale: true,
    severe: true,
    riskLevel: 'HIGH_RISK',
    trendDirection: 'RISING',
    horizonMinutes: 60,
    baseTime: '2026-10-23 23:30:00',
    latestGlucose: 11.2,
    pred30Min: 14.1,
    pred60Min: 15.0,
    targetLow: 3.9,
    targetHigh: 10.0,
    usedPoints: 12,
    mae: 0.3,
    rmse: 0.4,
    // 故意构造不等间隔：5 分钟 vs 25 分钟
    history: [
      { time: '2026-10-23 23:00:00', value: 9.0 },
      { time: '2026-10-23 23:05:00', value: 9.4 },
      { time: '2026-10-23 23:30:00', value: 11.2 }
    ],
    predictions: [
      { time: '2026-10-24 00:00:00', offsetMinutes: 30, predicted: 14.1, lower: 12.8, upper: 15.4 },
      { time: '2026-10-24 00:30:00', offsetMinutes: 60, predicted: 15.0, lower: 13.0, upper: 17.0 }
    ]
  }
  const { text, exposed } = runSfcScript('../src/components/GlucoseForecast.vue', 'geometry, isHistoricalOrStale, isSevere, riskLabel', {
    __props: { forecast: sample, loading: false, error: '' }
  })
  const g = exposed.geometry.value
  assert.equal(g.baseTimeFull, '2026-10-23 23:30')
  assert.equal(exposed.isHistoricalOrStale.value, true)
  assert.equal(exposed.isSevere.value, true)
  assert.equal(exposed.riskLabel.value[0], 'st-danger')
  // 按时间戳比例：23:00->23:05 (5min) 间距应远小于 23:05->23:30 (25min)（恰好 1:5）
  const dxShort = g.histPts[1].x - g.histPts[0].x
  const dxLong = g.histPts[2].x - g.histPts[1].x
  assert.ok(Math.abs(dxLong / dxShort - 5) < 0.01, `expected 5:1 time ratio, got ${dxLong / dxShort}`)
  assert.doesNotMatch(text, /\bbaseIdx\b/)

  // 校验 riskLevel='NORMAL' 兼容
  const normalCheck = runSfcScript('../src/components/GlucoseForecast.vue', 'riskLabel', {
    __props: { forecast: { ...sample, riskLevel: 'NORMAL', severe: false } }
  })
  assert.equal(normalCheck.exposed.riskLabel.value[0], 'st-success')
})

test('AgpProfile: 绘制目标范围带、单槽位孤立段渲染中位圆点并提供悬停分位数据', () => {
  const slots = Array.from({ length: 48 }, (_, i) => ({
    time: `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
    sampleCount: i === 10 ? 18 : 0,
    coveredDays: i === 10 ? 9 : 0,
    p5: i === 10 ? 4.2 : null,
    p25: i === 10 ? 5.1 : null,
    p50: i === 10 ? 6.0 : null,
    p75: i === 10 ? 7.2 : null,
    p95: i === 10 ? 8.8 : null
  }))
  const { exposed } = runSfcScript('../src/components/AgpProfile.vue', 'geometry', {
    __props: { profile: { qualifiedSlotCount: 1, targetLow: 3.9, targetHigh: 10.0, slots } }
  })
  const g = exposed.geometry.value
  assert.ok(g.targetBand && g.targetBand.low === 3.9 && g.targetBand.high === 10.0)
  assert.equal(g.runs.length, 1)
  assert.ok(g.runs[0].singlePoint, 'isolated single slot should emit singlePoint for visible median')
  assert.equal(g.hoverSlots.length, 1)
  assert.equal(g.hoverSlots[0].coveredDays, 9)
  assert.equal(g.hoverSlots[0].endTime, '05:30')
})

test('PendingAlerts: 患者列表请求失败时仍正常展示待处理预警', async () => {
  const { exposed } = runSfcScript('../src/components/PendingAlerts.vue', 'rows, error, load', {
    alertsApi: { list: async () => ({ records: [{ id: '11', patientId: '888', alertType: 'LOW', level: 3, dataSource: 'CGM', startAt: '2026-10-20 08:00:00' }] }) },
    patientsApi: { list: async () => { throw new Error('patients temporarily down') } }
  })
  await exposed.load()
  assert.equal(exposed.error.value, '')
  assert.equal(exposed.rows.value.length, 1)
  assert.equal(exposed.rows.value[0].patientName, '888')
})

test('QaView: 支持展开核验权威引用来源，失败可重试', async () => {
  let attempt = 0
  const { exposed } = runSfcScript('../src/views/QaView.vue', 'sourcesState, toggleSources, loadSources', {
    qaApi: {
      sources: async id => {
        attempt++
        if (attempt === 1) throw new Error('引用加载失败')
        return [{ citationId: 'S1', docId: '10', title: '低血糖处理指南', sourceTitle: 'CDS 2024', score: 0.91, excerpt: '立即补充15g快吸收碳水' }]
      }
    }
  })
  await exposed.toggleSources({ messageId: '5001', hasSources: true })
  assert.equal(exposed.sourcesState['5001'].open, true)
  assert.equal(exposed.sourcesState['5001'].error, '引用加载失败')

  await exposed.loadSources('5001')
  assert.equal(exposed.sourcesState['5001'].error, '')
  assert.equal(exposed.sourcesState['5001'].items.length, 1)
  assert.equal(exposed.sourcesState['5001'].items[0].citationId, 'S1')
})

test('router/index.js: 具备 404 兜底路由、权限守卫与 document.title 同步', () => {
  const source = fs.readFileSync(new URL('../src/router/index.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace(/^export default router\s*$/gm, '')
    .replace(/^export /gm, '')
  let beforeGuard, afterHook, registeredRoutes
  const fakeDoc = { title: '' }
  let fakeToken = '', fakeIsAdmin = false
  const context = vm.createContext({
    document: fakeDoc,
    createWebHistory: () => ({}),
    createRouter: ({ routes: r }) => {
      registeredRoutes = r
      return {
        beforeEach(fn) { beforeGuard = fn },
        afterEach(fn) { afterHook = fn }
      }
    },
    getToken: () => fakeToken,
    useAuthStore: () => ({ isAdmin: fakeIsAdmin, syncFromStorage() {} })
  })
  vm.runInContext(source, context)

  const layoutRoute = registeredRoutes.find(r => r.path === '/')
  assert.ok(layoutRoute.children.some(c => c.path === ':pathMatch(.*)*' && c.name === 'not-found'))

  assert.deepEqual(JSON.parse(JSON.stringify(beforeGuard({ meta: {}, fullPath: '/alerts' }))), { path: '/login', query: { redirect: '/alerts' } })
  fakeToken = 'valid-token'
  fakeIsAdmin = false
  assert.deepEqual(JSON.parse(JSON.stringify(beforeGuard({ meta: { adminOnly: true }, fullPath: '/kb' }))), { name: 'access-denied' })
  fakeIsAdmin = true
  assert.equal(beforeGuard({ meta: { adminOnly: true }, fullPath: '/kb' }), true)

  afterHook({ meta: { title: '预警中心' } })
  assert.equal(fakeDoc.title, '预警中心 · 血糖监测与智能问答管理端')
})

test('format 工具: 去除 ISO 时间 T 分隔、校验安全回跳路径、映射 INVALIDATED 状态', () => {
  assert.equal(formatDateTime('2026-10-20T14:30:05.123'), '2026-10-20 14:30:05')
  assert.equal(formatDateTime(''), '—')
  assert.equal(safeRedirect('/glucose?patientId=1'), '/glucose?patientId=1')
  assert.equal(safeRedirect('//evil.com'), '/')
  assert.equal(safeRedirect('https://evil.com'), '/')
  assert.equal(safeRedirect('/login?expired=1'), '/')
  assert.equal(alertEventStatusText('INVALIDATED'), '已失效（记录变更）')
})
