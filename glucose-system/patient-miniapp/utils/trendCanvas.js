// The API uses local calendar timestamps. Avoid browser-specific string parsing.
function localTimestamp(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value || '')
  if (!m) return NaN
  const y = Number(m[1]), month = Number(m[2]), d = Number(m[3])
  const h = Number(m[4]), min = Number(m[5]), s = Number(m[6] || 0)
  const date = new Date(y, month - 1, d, h, min, s)
  return date.getFullYear() === y && date.getMonth() === month - 1 && date.getDate() === d && date.getHours() === h && date.getMinutes() === min && date.getSeconds() === s ? date.getTime() : NaN
}

function formatAxisLabel(ts, multiDay) {
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return multiDay
    ? pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    : pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function trendGeometry(trend, low, high) {
  const points = (trend && trend.points || []).map(p => ({ ...p, t: localTimestamp(p.time), v: Number(p.value) }))
    .filter(p => Number.isFinite(p.t) && p.value != null && Number.isFinite(p.v)).sort((a, b) => a.t - b.t)
  if (!points.length) return { points: [], lines: [], ticks: [], gaps: [], xLabels: [], band: null }
  const left = 56, right = 940, top = 22, bottom = 230
  const first = points[0].t, last = points[points.length - 1].t
  const isCgm = trend && trend.dataSource === 'CGM'
  const validBand = isCgm && low != null && high != null && Number.isFinite(Number(low)) && Number.isFinite(Number(high)) && Number(high) > Number(low)
  const min = Math.floor(Math.min(0, ...points.map(p => p.v)))
  const max = Math.ceil(Math.max(12, ...points.map(p => p.v), validBand ? Number(high) : 0) / 2) * 2
  const x = t => first === last ? (left + right) / 2 : left + (t - first) / (last - first) * (right - left)
  const y = v => bottom - (v - min) / (max - min) * (bottom - top)
  const gaps = (trend.gaps || []).map(g => ({ start: localTimestamp(g.start), end: localTimestamp(g.end) })).filter(g => Number.isFinite(g.start) && g.end > g.start)
  const lines = []
  let current = []
  const mapped = points.map((p, i) => {
    const dot = { ...p, x: x(p.t), y: y(p.v) }
    const prev = points[i - 1]
    const crossesGap = prev && (gaps.some(g => prev.t < g.end && p.t > g.start) || ((!trend.totalPoints || trend.totalPoints <= points.length) && p.t - prev.t > 15 * 60000))
    if (isCgm) {
      if (crossesGap && current.length) { lines.push(current); current = [] }
      current.push(dot)
    }
    return dot
  })
  if (current.length) lines.push(current)

  const multiDay = last - first >= 20 * 3600000
  const xLabels = first === last
    ? [{ x: (left + right) / 2, text: formatAxisLabel(first, false), align: 'center' }]
    : [
      { x: left, text: formatAxisLabel(first, multiDay), align: 'left' },
      { x: (left + right) / 2, text: formatAxisLabel((first + last) / 2, multiDay), align: 'center' },
      { x: right, text: formatAxisLabel(last, multiDay), align: 'right' }
    ]

  return {
    points: mapped, lines, first: points[0].time, last: points[points.length - 1].time,
    ticks: Array.from({ length: 5 }, (_, i) => { const value = min + (max - min) * i / 4; return { value: Number(value.toFixed(1)), y: y(value) } }),
    gaps: gaps.filter(g => g.end > first && g.start < last).map(g => ({ x: x(Math.max(first, g.start)), width: x(Math.min(last, g.end)) - x(Math.max(first, g.start)) })),
    band: validBand ? { y: y(Number(high)), height: y(Number(low)) - y(Number(high)), yLow: y(Number(low)), yHigh: y(Number(high)) } : null,
    xLabels
  }
}

function pointColor(p, isCgm, targetLow, targetHigh) {
  if (p.riskFlag && p.riskFlag !== 'NONE') {
    return p.riskFlag.indexOf('LOW') === 0 || p.riskFlag.indexOf('SEVERE') >= 0 ? '#DC2626' : '#D97706'
  }
  if (isCgm && targetLow != null && targetHigh != null) {
    if (p.v < Number(targetLow)) return '#DC2626'
    if (p.v > Number(targetHigh)) return '#D97706'
    return '#2563EB'
  }
  if (!isCgm) {
    if (p.v < 3.9 || p.v > 16.7) return '#DC2626'
    if (p.v > 13.9) return '#D97706'
  }
  return '#2563EB'
}

// Canvas 2D 现代精致绘制：CGM 渲染目标带与缺测断线，SMBG 按独立点及基础风险色绘制
function drawTrend(ctx, width, height, trend, targetLow, targetHigh) {
  const isCgm = trend && trend.dataSource === 'CGM'
  const g = trendGeometry(trend, isCgm ? targetLow : null, isCgm ? targetHigh : null)
  ctx.clearRect(0, 0, width, height)
  if (!g.points.length) return
  const padLeft = 36, padRight = 12, padTop = 14, padBottom = 26
  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom
  const x = value => padLeft + (value - 56) / 884 * plotW
  const y = value => padTop + (value - 22) / 208 * plotH

  // CGM 目标范围带
  if (g.band) {
    const byTop = y(g.band.yHigh)
    const byBot = y(g.band.yLow)
    ctx.fillStyle = 'rgba(16, 185, 129, 0.11)'
    ctx.fillRect(padLeft, byTop, plotW, Math.max(2, byBot - byTop))
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.55)'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 3])
    for (const py of [byTop, byBot]) {
      ctx.beginPath()
      ctx.moveTo(padLeft, py)
      ctx.lineTo(width - padRight, py)
      ctx.stroke()
    }
    ctx.setLineDash([])
  }

  // 缺测阴影（柔和灰蓝，白底清晰可辨）
  ctx.fillStyle = 'rgba(148, 163, 184, 0.22)'
  g.gaps.forEach(gap => ctx.fillRect(x(gap.x), padTop, Math.max(2, x(gap.x + gap.width) - x(gap.x)), plotH))

  // 标尺网格与 Y 轴刻度
  ctx.font = '11px -apple-system, sans-serif'
  ctx.textAlign = 'right'
  g.ticks.forEach(tick => {
    const py = y(tick.y)
    ctx.strokeStyle = '#E2E8F0'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(padLeft, py)
    ctx.lineTo(width - padRight, py)
    ctx.stroke()
    ctx.fillStyle = '#64748B'
    ctx.fillText(String(tick.value), padLeft - 6, py + 4)
  })

  // CGM 折线
  ctx.strokeStyle = '#2563EB'
  ctx.lineWidth = 2.2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  g.lines.forEach(line => {
    ctx.beginPath()
    line.forEach((p, i) => i ? ctx.lineTo(x(p.x), y(p.y)) : ctx.moveTo(x(p.x), y(p.y)))
    ctx.stroke()
  })

  // 数据点
  g.points.forEach(p => {
    ctx.fillStyle = pointColor(p, isCgm, targetLow, targetHigh)
    ctx.beginPath()
    const r = isCgm ? 2.4 : 4
    ctx.arc(x(p.x), y(p.y), r, 0, Math.PI * 2)
    ctx.fill()
  })

  // X 轴时间刻度
  ctx.fillStyle = '#64748B'
  ctx.font = '11px -apple-system, sans-serif'
  g.xLabels.forEach(lbl => {
    ctx.textAlign = lbl.align
    ctx.fillText(lbl.text, x(lbl.x), height - 7)
  })
}

module.exports = { trendGeometry, drawTrend, localTimestamp }
