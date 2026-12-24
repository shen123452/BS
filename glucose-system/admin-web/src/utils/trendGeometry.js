// The API uses local calendar timestamps. Avoid browser-specific string parsing.
export function localTimestamp(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value || '')
  if (!m) return NaN
  const y = Number(m[1]), month = Number(m[2]), d = Number(m[3])
  const h = Number(m[4]), min = Number(m[5]), s = m[6] ? Number(m[6]) : 0
  const date = new Date(y, month - 1, d, h, min, s)
  return date.getFullYear() === y && date.getMonth() === month - 1 && date.getDate() === d && date.getHours() === h && date.getMinutes() === min && date.getSeconds() === s ? date.getTime() : NaN
}

function formatAxisTick(ts, multiDay) {
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return multiDay
    ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function trendGeometry(trend, low, high) {
  const points = (trend?.points || []).map(p => ({ ...p, t: localTimestamp(p.time), v: Number(p.value) }))
    .filter(p => Number.isFinite(p.t) && p.value != null && Number.isFinite(p.v)).sort((a, b) => a.t - b.t)
  if (!points.length) return { points: [], lines: [], ticks: [], xTicks: [], gaps: [], band: null }
  const left = 56, right = 940, top = 22, bottom = 230
  const first = points[0].t, last = points.at(-1).t
  const min = Math.floor(Math.min(0, ...points.map(p => p.v)))
  const max = Math.ceil(Math.max(12, ...points.map(p => p.v), trend?.dataSource !== 'SMBG' ? (Number(high) || 0) : 0) / 2) * 2
  const x = t => first === last ? (left + right) / 2 : left + (t - first) / (last - first) * (right - left)
  const y = v => bottom - (v - min) / (max - min) * (bottom - top)
  const gaps = (trend.gaps || []).map(g => ({ start: localTimestamp(g.start), end: localTimestamp(g.end), rawStart: g.start, rawEnd: g.end }))
    .filter(g => Number.isFinite(g.start) && g.end > g.start)
  const lines = []
  let current = []
  const mapped = points.map((p, i) => {
    const dot = { ...p, x: x(p.t), y: y(p.v) }
    const prev = points[i - 1]
    const crossesGap = prev && (gaps.some(g => prev.t < g.end && p.t > g.start) || ((!trend.totalPoints || trend.totalPoints <= points.length) && p.t - prev.t > 15 * 60_000))
    if (trend.dataSource === 'CGM') {
      if (crossesGap && current.length) { lines.push(current); current = [] }
      current.push(dot)
    }
    return dot
  })
  if (current.length) lines.push(current)
  const validBand = trend?.dataSource !== 'SMBG' && low != null && high != null && Number.isFinite(Number(low)) && Number.isFinite(Number(high)) && Number(high) > Number(low)
  const multiDay = (last - first) >= 24 * 60 * 60_000 || new Date(first).toDateString() !== new Date(last).toDateString()
  const xTicks = first === last
    ? [{ x: (left + right) / 2, label: formatAxisTick(first, true), anchor: 'middle' }]
    : Array.from({ length: 5 }, (_, i) => {
      const ratio = i / 4
      const ts = first + (last - first) * ratio
      return {
        x: left + (right - left) * ratio,
        label: formatAxisTick(ts, multiDay),
        anchor: i === 0 ? 'start' : (i === 4 ? 'end' : 'middle')
      }
    })
  return {
    points: mapped, lines, first: points[0].time, last: points.at(-1).time,
    ticks: Array.from({ length: 5 }, (_, i) => { const value = min + (max - min) * i / 4; return { value: Number(value.toFixed(1)), y: y(value) } }),
    xTicks,
    gaps: gaps.filter(g => g.end > first && g.start < last).map(g => ({
      x: x(Math.max(first, g.start)),
      width: x(Math.min(last, g.end)) - x(Math.max(first, g.start)),
      start: g.rawStart,
      end: g.rawEnd
    })),
    band: validBand ? { y: y(Number(high)), height: y(Number(low)) - y(Number(high)) } : null
  }
}
