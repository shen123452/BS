const { localTimestamp } = require('./trendCanvas')

function shortHm(timeStr) {
  if (!timeStr) return ''
  const s = String(timeStr).replace('T', ' ')
  return s.length >= 16 ? s.slice(11, 16) : s
}

function forecastGeometry(forecast) {
  if (!forecast || forecast.status !== 'READY' || !forecast.predictions || !forecast.predictions.length) {
    return null
  }
  const histRaw = Array.isArray(forecast.history) ? forecast.history : []
  const predsRaw = forecast.predictions

  const hist = histRaw
    .map(p => ({ time: p.time, t: localTimestamp(p.time), v: Number(p.value) }))
    .filter(p => Number.isFinite(p.v))
  const preds = predsRaw
    .map(p => ({
      time: p.time,
      offsetMinutes: Number(p.offsetMinutes || 0),
      t: localTimestamp(p.time),
      v: Number(p.predicted),
      lo: Number(p.lower),
      hi: Number(p.upper)
    }))
    .filter(p => Number.isFinite(p.v))
  if (!preds.length) return null

  const low = forecast.targetLow != null && Number.isFinite(Number(forecast.targetLow)) ? Number(forecast.targetLow) : 3.9
  const high = forecast.targetHigh != null && Number.isFinite(Number(forecast.targetHigh)) ? Number(forecast.targetHigh) : 10.0

  const allVals = [low, high]
  hist.forEach(p => allVals.push(p.v))
  preds.forEach(p => {
    allVals.push(p.v)
    if (Number.isFinite(p.lo)) allVals.push(p.lo)
    if (Number.isFinite(p.hi)) allVals.push(p.hi)
  })
  const maxVal = Math.ceil(Math.max(12, high + 1, ...allVals) / 2) * 2
  const minVal = 0

  const allTimeValid = hist.every(p => Number.isFinite(p.t)) && preds.every(p => Number.isFinite(p.t))
  let tStart, tEnd
  if (allTimeValid && (hist.length || preds.length)) {
    const first = hist.length ? hist[0].t : preds[0].t
    const last = preds[preds.length - 1].t
    tStart = first
    tEnd = last > first ? last : first + 60 * 60000
  }

  return {
    hist,
    preds,
    low,
    high,
    minVal,
    maxVal,
    allTimeValid,
    tStart,
    tEnd,
    baseTime: forecast.baseTime || (hist.length ? hist[hist.length - 1].time : ''),
    latestGlucose: Number(forecast.latestGlucose)
  }
}

function drawForecast(ctx, width, height, forecast) {
  const g = forecastGeometry(forecast)
  ctx.clearRect(0, 0, width, height)
  if (!g) return

  const left = 36, right = width - 14, top = 16, bottom = height - 28
  const plotW = right - left
  const plotH = bottom - top
  const totalCount = Math.max(2, g.hist.length + g.preds.length)

  const xByIndex = idx => left + (idx / (totalCount - 1)) * plotW
  const xOf = (pt, idx) => {
    if (g.allTimeValid && Number.isFinite(pt.t) && g.tEnd > g.tStart) {
      return left + ((pt.t - g.tStart) / (g.tEnd - g.tStart)) * plotW
    }
    return xByIndex(idx)
  }
  const yOf = v => {
    const clamped = Math.max(g.minVal, Math.min(g.maxVal, Number(v)))
    return bottom - ((clamped - g.minVal) / (g.maxVal - g.minVal)) * plotH
  }

  // 目标范围绿带
  const byHigh = yOf(g.high)
  const byLow = yOf(g.low)
  ctx.fillStyle = 'rgba(16, 185, 129, 0.11)'
  ctx.fillRect(left, byHigh, plotW, Math.max(2, byLow - byHigh))
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.5)'
  ctx.lineWidth = 1
  ctx.setLineDash([4, 3])
  for (const py of [byHigh, byLow]) {
    ctx.beginPath()
    ctx.moveTo(left, py)
    ctx.lineTo(right, py)
    ctx.stroke()
  }
  ctx.setLineDash([])

  // 水平网格与 Y 轴刻度
  ctx.font = '11px -apple-system, sans-serif'
  ctx.textAlign = 'right'
  for (let i = 0; i <= 4; i++) {
    const val = Number((g.maxVal * i / 4).toFixed(1))
    const py = yOf(val)
    ctx.strokeStyle = '#E2E8F0'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(left, py)
    ctx.lineTo(right, py)
    ctx.stroke()
    ctx.fillStyle = '#64748B'
    ctx.fillText(String(val), left - 6, py + 4)
  }

  const histPts = g.hist.map((p, i) => ({ x: xOf(p, i), y: yOf(p.v), time: p.time, v: p.v }))
  const anchor = histPts.length
    ? histPts[histPts.length - 1]
    : { x: left, y: yOf(g.latestGlucose), time: g.baseTime, v: g.latestGlucose }
  const predPts = g.preds.map((p, i) => ({
    x: xOf(p, g.hist.length + i),
    y: yOf(p.v),
    yLo: yOf(Number.isFinite(p.lo) ? p.lo : p.v),
    yHi: yOf(Number.isFinite(p.hi) ? p.hi : p.v),
    time: p.time
  }))

  // 95% 预测置信区间阴影
  ctx.fillStyle = 'rgba(37, 99, 235, 0.16)'
  ctx.beginPath()
  ctx.moveTo(anchor.x, anchor.y)
  predPts.forEach(p => ctx.lineTo(p.x, p.yHi))
  for (let i = predPts.length - 1; i >= 0; i--) {
    ctx.lineTo(predPts[i].x, predPts[i].yLo)
  }
  ctx.closePath()
  ctx.fill()

  // 基准竖向虚线
  ctx.strokeStyle = '#94A3B8'
  ctx.lineWidth = 1
  ctx.setLineDash([3, 3])
  ctx.beginPath()
  ctx.moveTo(anchor.x, top)
  ctx.lineTo(anchor.x, bottom)
  ctx.stroke()
  ctx.setLineDash([])

  // 近期实测曲线
  if (histPts.length > 1) {
    ctx.strokeStyle = '#2563EB'
    ctx.lineWidth = 2.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    histPts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.stroke()
  }

  // 未来预测虚线
  ctx.strokeStyle = '#1D4ED8'
  ctx.lineWidth = 2.2
  ctx.setLineDash([5, 4])
  ctx.beginPath()
  ctx.moveTo(anchor.x, anchor.y)
  predPts.forEach(p => ctx.lineTo(p.x, p.y))
  ctx.stroke()
  ctx.setLineDash([])

  // 点标记
  ctx.fillStyle = '#2563EB'
  histPts.forEach(p => {
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2.3, 0, Math.PI * 2)
    ctx.fill()
  })
  predPts.forEach(p => {
    ctx.fillStyle = '#FFFFFF'
    ctx.strokeStyle = '#1D4ED8'
    ctx.lineWidth = 1.8
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2.8, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  })

  // X 轴时间刻度（避免重叠）
  ctx.fillStyle = '#64748B'
  ctx.font = '11px -apple-system, sans-serif'
  const firstLabel = shortHm(histPts.length ? histPts[0].time : g.baseTime)
  const baseLabel = shortHm(g.baseTime)
  const lastLabel = shortHm(predPts[predPts.length - 1].time)

  ctx.textAlign = 'left'
  ctx.fillText(firstLabel, left, height - 8)
  ctx.textAlign = 'right'
  ctx.fillText(lastLabel, right, height - 8)
  if (anchor.x - left > 48 && right - anchor.x > 48) {
    ctx.textAlign = 'center'
    ctx.fillText(baseLabel + ' 基准', anchor.x, height - 8)
  }
}

module.exports = { forecastGeometry, drawForecast }
