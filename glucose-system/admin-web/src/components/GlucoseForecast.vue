<script setup>
import { computed, ref } from 'vue'
import { localTimestamp } from '../utils/trendGeometry'

const props = defineProps({ forecast: Object, loading: Boolean, error: String })
const emit = defineEmits(['retry'])
const hoveredPt = ref(null)

function formatFullBaseTime(value) {
  if (!value) return '—'
  const text = String(value).replace('T', ' ').trim()
  return text.length >= 16 ? text.slice(0, 16) : text
}

function formatAxisDateTime(value) {
  if (!value) return ''
  const text = String(value).replace('T', ' ').trim()
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)) return text.slice(5, 16)
  return text.slice(0, 16)
}

const isHistoricalOrStale = computed(() => Boolean(props.forecast?.isHistoricalWindow || props.forecast?.stale))
const isSevere = computed(() => Boolean(props.forecast?.severe))

const trendLabel = computed(() => ({
  RISING: ['st-warning', '趋势上升'],
  FALLING: ['st-info', '趋势下降'],
  STABLE: ['st-success', '相对平稳']
}[props.forecast?.trendDirection] || ['st-muted', '—']))

const riskLabel = computed(() => {
  const f = props.forecast
  if (!f) return ['st-muted', '—']
  if (f.riskLevel === 'LOW_RISK') return ['st-danger', f.severe ? '预测严重低血糖风险' : '预测低于目标下限']
  if (f.riskLevel === 'HIGH_RISK') return [f.severe ? 'st-danger' : 'st-warning', f.severe ? '预测严重高血糖风险' : '预测高于目标上限']
  if (f.riskLevel === 'IN_RANGE' || f.riskLevel === 'NORMAL') return ['st-success', '预测在目标范围内']
  return ['st-muted', '—']
})

const geometry = computed(() => {
  const f = props.forecast
  if (!f || f.status !== 'READY' || !f.predictions?.length) return null
  const hist = f.history || []
  const preds = f.predictions || []
  const allVals = [
    ...hist.map(p => Number(p.value)),
    ...preds.flatMap(p => [Number(p.predicted), Number(p.lower), Number(p.upper)])
  ].filter(Number.isFinite)
  const low = Number(f.targetLow ?? 3.9)
  const high = Number(f.targetHigh ?? 10.0)
  const maxVal = Math.ceil(Math.max(12, high + 1, ...allVals) / 2) * 2
  const minVal = 0

  const padL = 48, padR = 24, padT = 22, padB = 34
  const w = 780, h = 234
  const plotW = w - padL - padR
  const plotH = h - padT - padB
  const yAt = v => padT + (1 - (Math.max(minVal, Math.min(maxVal, v)) - minVal) / (maxVal - minVal)) * plotH

  const baseTsParsed = localTimestamp(f.baseTime)
  const histTs = hist.map(p => localTimestamp(p.time))
  const fallbackBaseTs = Number.isFinite(baseTsParsed) ? baseTsParsed : (histTs.length && Number.isFinite(histTs[histTs.length - 1]) ? histTs[histTs.length - 1] : NaN)
  const predTs = preds.map(p => {
    const parsed = localTimestamp(p.time)
    if (Number.isFinite(parsed)) return parsed
    if (Number.isFinite(fallbackBaseTs) && Number.isFinite(Number(p.offsetMinutes))) return fallbackBaseTs + Number(p.offsetMinutes) * 60_000
    return NaN
  })
  const allValidTs = [...histTs, ...predTs].filter(Number.isFinite)
  const useTimestampAxis = allValidTs.length === (hist.length + preds.length) && allValidTs.length >= 2 && Math.max(...allValidTs) > Math.min(...allValidTs)
  const minTs = useTimestampAxis ? Math.min(...allValidTs) : 0
  const maxTs = useTimestampAxis ? Math.max(...allValidTs) : Math.max(1, hist.length + preds.length - 1)
  const xAtTs = (ts, fallbackIdx) => {
    if (!useTimestampAxis) return padL + (fallbackIdx / Math.max(1, hist.length + preds.length - 1)) * plotW
    return padL + ((ts - minTs) / (maxTs - minTs)) * plotW
  }

  const histPts = hist.map((p, i) => ({
    kind: 'hist',
    x: xAtTs(histTs[i], i),
    y: yAt(p.value),
    time: formatFullBaseTime(p.time),
    value: p.value
  }))
  const anchor = histPts.length
    ? histPts[histPts.length - 1]
    : { x: xAtTs(fallbackBaseTs, 0), y: yAt(f.latestGlucose), value: f.latestGlucose, time: formatFullBaseTime(f.baseTime) }

  const predPts = preds.map((p, i) => ({
    kind: 'pred',
    x: xAtTs(predTs[i], hist.length + i),
    y: yAt(p.predicted),
    yLo: yAt(p.lower),
    yHi: yAt(p.upper),
    offsetMinutes: p.offsetMinutes,
    time: formatFullBaseTime(p.time),
    predicted: p.predicted,
    lower: p.lower,
    upper: p.upper
  }))

  const histLine = histPts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const predLine = [anchor, ...predPts].map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const bandPoly = [
    `${anchor.x.toFixed(1)},${anchor.y.toFixed(1)}`,
    ...predPts.map(p => `${p.x.toFixed(1)},${p.yHi.toFixed(1)}`),
    ...predPts.slice().reverse().map(p => `${p.x.toFixed(1)},${p.yLo.toFixed(1)}`),
    `${anchor.x.toFixed(1)},${anchor.y.toFixed(1)}`
  ].join(' ')

  const ticks = Array.from({ length: 5 }, (_, i) => {
    const val = Number((maxVal * i / 4).toFixed(1))
    return { value: val, y: yAt(val) }
  })

  const bandY = yAt(high)
  const bandH = Math.max(2, yAt(low) - bandY)

  const rightEdge = w - padR
  const showFirstLabel = (anchor.x - padL) >= 120
  const showBaseLabel = (rightEdge - anchor.x) >= 130

  return {
    w, h, padL, padR, padT, plotH,
    ticks,
    band: { y: bandY, height: bandH, low, high },
    baseX: anchor.x,
    baseTimeFull: formatFullBaseTime(f.baseTime),
    baseAxisLabel: formatAxisDateTime(f.baseTime) || '基准',
    firstAxisLabel: formatAxisDateTime(hist[0]?.time),
    lastAxisLabel: formatAxisDateTime(preds[preds.length - 1]?.time) || `+${f.horizonMinutes}分`,
    showFirstLabel,
    showBaseLabel,
    histPts, predPts, histLine, predLine, bandPoly
  }
})
</script>

<template>
  <section class="panel forecast-panel" :class="{ 'forecast-severe': isSevere }" aria-label="短期血糖时序预测">
    <div class="forecast-head">
      <div class="forecast-title-group">
        <h2>短期时序预测（30 / 60 分钟）</h2>
        <span class="forecast-pill">{{ forecast?.modelName || '阻尼 Holt 双指数平滑' }}</span>
        <span v-if="forecast?.status === 'READY' && isHistoricalOrStale" class="status-tag st-warning">
          {{ forecast.isHistoricalWindow ? '历史窗口末尾推算' : '基准数据已超 2 小时' }}
        </span>
      </div>
      <div v-if="forecast?.status === 'READY'" class="forecast-tags">
        <span class="status-tag" :class="trendLabel[0]">{{ trendLabel[1] }}</span>
        <span class="status-tag" :class="riskLabel[0]">{{ riskLabel[1] }}</span>
      </div>
    </div>

    <div v-if="loading" class="forecast-loading">
      <div class="loading-spinner-sm"></div>
      <p class="muted">正在基于近期连续 CGM 序列计算短期趋势预测…</p>
    </div>

    <div v-else-if="error" role="alert" class="forecast-error">
      <span>{{ error }}</span>
      <el-button type="primary" size="small" @click="emit('retry')">重新加载预测</el-button>
    </div>

    <template v-else-if="forecast?.status === 'READY' && geometry">
      <div v-if="isHistoricalOrStale || forecast.riskNote" class="forecast-banner" :class="isSevere ? 'banner-danger' : 'banner-warn'" role="status">
        <span v-if="isHistoricalOrStale">
          基准时刻为 <strong class="mono-num">{{ geometry.baseTimeFull }}</strong>（{{ forecast.isHistoricalWindow ? '所选历史区间末尾，非当前实时预测' : '距今已超过 2 小时，请结合最新监测核实' }}）。
        </span>
        <span v-if="forecast.riskNote">{{ forecast.riskNote }}</span>
      </div>

      <div class="forecast-metrics">
        <div class="f-metric">
          <span class="f-label">基准读数 (<span class="mono-num">{{ geometry.baseTimeFull }}</span>)</span>
          <strong class="f-val mono-num">{{ forecast.latestGlucose }} <small>mmol/L</small></strong>
        </div>
        <div class="f-metric">
          <span class="f-label">{{ isHistoricalOrStale ? '基准后 +30 分钟推算' : '未来 30 分钟预测' }}</span>
          <strong class="f-val mono-num" :class="isSevere ? 'f-danger' : 'f-primary'">{{ forecast.pred30Min }} <small>mmol/L</small></strong>
        </div>
        <div class="f-metric">
          <span class="f-label">{{ isHistoricalOrStale ? '基准后 +60 分钟推算' : '未来 60 分钟预测' }}</span>
          <strong class="f-val mono-num" :class="isSevere ? 'f-danger' : 'f-primary'">{{ forecast.pred60Min }} <small>mmol/L</small></strong>
        </div>
        <div class="f-metric">
          <span class="f-label">近期回测误差 (n={{ forecast.usedPoints }})</span>
          <strong class="f-val mono-num f-err">MAE {{ forecast.mae }} / RMSE {{ forecast.rmse }}</strong>
        </div>
      </div>

      <div class="forecast-scroll" tabindex="0" aria-label="短期血糖预测曲线">
        <svg :viewBox="`0 0 ${geometry.w} ${geometry.h}`" class="forecast-svg" role="img" aria-label="近期实测与未来60分钟预测趋势曲线">
          <!-- 目标范围带 -->
          <rect :x="geometry.padL" :y="geometry.band.y" :width="geometry.w - geometry.padL - geometry.padR" :height="geometry.band.height" class="target-band" />

          <!-- 水平刻度线 -->
          <g v-for="t in geometry.ticks" :key="t.value">
            <line :x1="geometry.padL" :x2="geometry.w - geometry.padR" :y1="t.y" :y2="t.y" class="grid" />
            <text :x="geometry.padL - 8" :y="t.y + 4" text-anchor="end" class="tick-text">{{ t.value }}</text>
          </g>

          <!-- 当前基准分割线 -->
          <line :x1="geometry.baseX" :x2="geometry.baseX" :y1="geometry.padT" :y2="geometry.padT + geometry.plotH" class="divider-line" />
          <text :x="Math.min(geometry.w - 48, Math.max(geometry.padL + 28, geometry.baseX))" :y="geometry.padT - 6" text-anchor="middle" class="divider-label">基准点</text>

          <!-- 95% 预测置信区间 -->
          <polygon :points="geometry.bandPoly" class="ci-band" />

          <!-- 近期实测曲线 + 预测虚线 -->
          <polyline :points="geometry.histLine" class="hist-line" />
          <polyline :points="geometry.predLine" class="pred-line" :class="{ 'pred-line-danger': isSevere }" />

          <!-- 实测点 -->
          <circle v-for="(p, i) in geometry.histPts" :key="'h-'+i" :cx="p.x" :cy="p.y" r="3" class="hist-dot"
                  @mouseenter="hoveredPt = p" @mouseleave="hoveredPt = null">
            <title>实测 {{ p.time }} · {{ p.value }} mmol/L</title>
          </circle>

          <!-- 预测点 -->
          <circle v-for="(p, i) in geometry.predPts" :key="'p-'+i" :cx="p.x" :cy="p.y" r="3.4"
                  class="pred-dot" :class="{ 'pred-dot-danger': isSevere }"
                  @mouseenter="hoveredPt = p" @mouseleave="hoveredPt = null">
            <title>+{{ p.offsetMinutes }}分钟 ({{ p.time }}) · 预测 {{ p.predicted }} [{{ p.lower }}–{{ p.upper }}] mmol/L</title>
          </circle>

          <!-- 悬停提示浮层 -->
          <g v-if="hoveredPt" class="f-tooltip" :transform="`translate(${Math.min(675, Math.max(135, hoveredPt.x))}, ${Math.max(46, hoveredPt.y - 12)})`">
            <rect x="-92" y="-36" width="184" height="34" rx="6" class="f-tip-bg" />
            <text x="0" y="-21" text-anchor="middle" class="f-tip-val">
              <template v-if="hoveredPt.kind === 'pred'">+{{ hoveredPt.offsetMinutes }}分 · {{ hoveredPt.predicted }} [{{ hoveredPt.lower }}–{{ hoveredPt.upper }}]</template>
              <template v-else>实测 {{ hoveredPt.value }} mmol/L</template>
            </text>
            <text x="0" y="-8" text-anchor="middle" class="f-tip-time">{{ hoveredPt.time }}</text>
          </g>

          <!-- 时间轴（防重叠避让） -->
          <text v-if="geometry.showFirstLabel && geometry.firstAxisLabel" :x="geometry.padL" :y="geometry.h - 10" class="axis-label">{{ geometry.firstAxisLabel }}</text>
          <text v-if="geometry.showBaseLabel" :x="geometry.baseX" :y="geometry.h - 10" text-anchor="middle" class="axis-label">{{ geometry.baseAxisLabel }} (基准)</text>
          <text :x="geometry.w - geometry.padR" :y="geometry.h - 10" text-anchor="end" class="axis-label">{{ geometry.lastAxisLabel }} (+{{ forecast.horizonMinutes }}分)</text>
        </svg>
      </div>

      <div class="forecast-footer">
        <div class="legend-items">
          <span class="legend-item"><span class="sw sw-hist"></span>近期实测 CGM</span>
          <span class="legend-item"><span class="sw sw-pred"></span>预测趋势（虚线）</span>
          <span class="legend-item"><span class="sw sw-ci"></span>95% 预测区间</span>
          <span class="legend-item"><span class="sw sw-target"></span>目标范围 ({{ geometry.band.low }}–{{ geometry.band.high }})</span>
        </div>
        <p class="forecast-disclaimer">{{ forecast.disclaimer }}</p>
      </div>
    </template>

    <div v-else class="forecast-empty">
      <p class="empty-title">当前窗口暂不满足短期时序预测条件</p>
      <p class="empty-desc">需要尾部连续至少 8 个无缺测（间隔 ≤ 30 分钟）的 CGM 采样点；遇到数据缺口或仅使用 SMBG 时不强行外推。</p>
    </div>
  </section>
</template>

<style scoped>
.forecast-panel { margin-top: 20px; }
.forecast-severe { border-color: #FECACA; }
.forecast-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 14px; }
.forecast-title-group { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.forecast-head h2 { margin: 0; font-size: 16px; font-weight: 600; color: var(--color-ink); }
.forecast-pill {
  font-size: 11.5px; font-weight: 500; background: var(--color-primary-subtle); color: var(--color-primary-strong);
  padding: 2px 8px; border-radius: var(--radius-xs); border: 1px solid #DBEAFE;
}
.forecast-tags { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.forecast-banner {
  margin-bottom: 14px; padding: 9px 14px; border-radius: var(--radius-sm);
  font-size: 12.5px; line-height: 1.55; display: flex; flex-wrap: wrap; gap: 8px;
}
.banner-warn { background: var(--color-warning-subtle); color: var(--color-warning); border: 1px solid #FDE68A; }
.banner-danger { background: var(--color-danger-subtle); color: var(--color-danger); border: 1px solid #FECACA; }

.forecast-metrics {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px;
  border: 1px solid var(--color-border); border-radius: var(--radius-sm);
  background: var(--color-border); margin-bottom: 14px; overflow: hidden;
}
.f-metric { padding: 12px 16px; background: var(--color-canvas); display: flex; flex-direction: column; gap: 4px; }
.f-label { font-size: 12px; color: var(--color-ink-muted); }
.f-val { font-size: 20px; font-weight: 600; color: var(--color-ink); line-height: 1.2; }
.f-val small { font-size: 11.5px; font-weight: 400; color: var(--color-ink-faint); }
.f-primary { color: var(--color-primary-strong); }
.f-danger { color: var(--color-danger); }
.f-err { font-size: 14px; padding-top: 4px; color: var(--color-ink-muted); }

.forecast-scroll { overflow-x: auto; }
.forecast-svg { display: block; width: 100%; min-width: 600px; }
.target-band { fill: rgba(16, 185, 129, 0.08); }
.grid { stroke: #F1F5F9; stroke-width: 1; }
.tick-text { font: 11px var(--font-data); fill: #94A3B8; font-variant-numeric: tabular-nums; }
.axis-label { font: 11px var(--font-data); fill: #64748B; font-variant-numeric: tabular-nums; }
.divider-line { stroke: #94A3B8; stroke-width: 1; stroke-dasharray: 4 3; }
.divider-label { font: 10.5px var(--font-ui); fill: #64748B; }

.ci-band { fill: rgba(37, 99, 235, 0.14); stroke: none; }
.hist-line { fill: none; stroke: var(--color-primary); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.pred-line { fill: none; stroke: var(--color-primary-strong); stroke-width: 2; stroke-dasharray: 6 4; stroke-linecap: round; }
.pred-line-danger { stroke: var(--color-danger); }
.hist-dot { fill: var(--color-primary); cursor: pointer; }
.pred-dot { fill: #FFFFFF; stroke: var(--color-primary-strong); stroke-width: 2; cursor: pointer; }
.pred-dot-danger { stroke: var(--color-danger); }

.f-tooltip { pointer-events: none; }
.f-tip-bg { fill: #0F172A; }
.f-tip-val { fill: #FFFFFF; font: 600 10.5px var(--font-data); }
.f-tip-time { fill: #CBD5E1; font: 9.5px var(--font-data); }

.forecast-footer { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--color-border); }
.legend-items { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 6px; }
.legend-item { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--color-ink-muted); }
.sw { width: 14px; height: 3px; border-radius: 2px; display: inline-block; }
.sw-hist { background: var(--color-primary); }
.sw-pred { border-top: 2px dashed var(--color-primary-strong); height: 0; }
.sw-ci { height: 10px; background: rgba(37, 99, 235, 0.18); border: 1px solid #93C5FD; }
.sw-target { height: 10px; background: rgba(16, 185, 129, 0.15); border: 1px solid #6EE7B7; }
.forecast-disclaimer { margin: 4px 0 0; font-size: 12px; color: var(--color-ink-faint); line-height: 1.5; }

.forecast-loading { padding: 24px 0; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; }
.loading-spinner-sm {
  width: 20px; height: 20px; border-radius: 50%;
  border: 2px solid var(--color-border); border-top-color: var(--color-primary);
  animation: forecast-spin 0.8s linear infinite;
}
@keyframes forecast-spin { to { transform: rotate(360deg); } }
.forecast-error {
  padding: 14px 16px; background: var(--color-danger-subtle); border: 1px solid #FECACA;
  border-radius: var(--radius-sm); color: var(--color-danger); display: flex; align-items: center; justify-content: space-between;
}
.forecast-empty {
  padding: 20px; background: var(--color-canvas); border: 1px dashed var(--color-border);
  border-radius: var(--radius-sm); text-align: center;
}
.empty-title { margin: 0 0 6px; font-size: 13.5px; font-weight: 600; color: var(--color-ink-muted); }
.empty-desc { margin: 0; font-size: 12px; color: var(--color-ink-faint); line-height: 1.6; }

@media (max-width: 1000px) {
  .forecast-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .forecast-metrics { grid-template-columns: 1fr; }
}
</style>
