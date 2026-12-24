<script setup>
import { computed, ref } from 'vue'
import { trendGeometry } from '../utils/trendGeometry'

const props = defineProps({ trend: Object, low: Number, high: Number, windowDays: Number })
const geometry = computed(() => trendGeometry(props.trend, props.low, props.high))
const hoveredPoint = ref(null)

const isSmbg = computed(() => props.trend?.dataSource === 'SMBG')

const isOutByBand = value => !isSmbg.value && geometry.value.band != null && Number.isFinite(Number(value)) && (
  (props.low != null && Number(value) < Number(props.low)) ||
  (props.high != null && Number(value) > Number(props.high))
)

const riskLabelMap = {
  LOW_SEVERE: '严重偏低',
  LOW: '偏低',
  HIGH_SEVERE: '严重偏高',
  HIGH: '偏高'
}

function pointTone(p) {
  if (isSmbg.value) {
    if (p.riskFlag === 'LOW_SEVERE' || p.riskFlag === 'HIGH_SEVERE' || p.riskFlag === 'LOW') return 'danger'
    if (p.riskFlag === 'HIGH') return 'warning'
    return 'normal'
  }
  if (p.riskFlag === 'LOW_SEVERE' || p.riskFlag === 'HIGH_SEVERE') return 'danger'
  if (isOutByBand(p.value)) return 'danger'
  return 'normal'
}

const windowNote = computed(() => {
  if (isSmbg.value) return '手工离散测量点，不插值连线'
  return props.windowDays ? `${props.windowDays}日完整窗口 · 缺测断线` : '完整日窗口 · 缺测断线'
})
</script>

<template>
  <section class="trend-section" aria-label="血糖趋势">
    <div class="trend-heading">
      <div class="trend-title-group">
        <h2 class="section-title">血糖时序趋势</h2>
        <span class="trend-badge" :class="isSmbg ? 'badge-smbg' : 'badge-cgm'">
          {{ isSmbg ? '指尖血糖 (SMBG) · 离散点' : '动态监测 (CGM) · 连续轨迹' }}
        </span>
      </div>
      <div class="trend-meta">
        <span class="meta-note">{{ windowNote }}</span>
        <span class="trend-unit-tag">单位: mmol/L</span>
      </div>
    </div>

    <div v-if="geometry.points.length" class="trend-plot">
      <svg viewBox="0 0 970 280" role="img" aria-label="血糖随测量时间的变化" class="trend-svg">
        <defs>
          <linearGradient id="trendAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#2563EB" stop-opacity="0.22" />
            <stop offset="65%" stop-color="#2563EB" stop-opacity="0.05" />
            <stop offset="100%" stop-color="#2563EB" stop-opacity="0" />
          </linearGradient>
          <linearGradient id="targetBandGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#10B981" stop-opacity="0.10" />
            <stop offset="100%" stop-color="#10B981" stop-opacity="0.03" />
          </linearGradient>
          <pattern id="gapStripe" width="8" height="8" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
            <line x1="0" y1="0" x2="0" y2="8" stroke="#E2E8F0" stroke-width="1.5" />
          </pattern>
        </defs>

        <!-- 目标范围带（仅 CGM 且已配置目标范围时绘制） -->
        <g v-if="geometry.band">
          <rect x="56" width="884" :y="geometry.band.y" :height="geometry.band.height" class="target-band" fill="url(#targetBandGrad)" rx="4" />
          <line x1="56" x2="940" :y1="geometry.band.y" :y2="geometry.band.y" class="target-limit-line" />
          <line x1="56" x2="940" :y1="geometry.band.y + geometry.band.height" :y2="geometry.band.y + geometry.band.height" class="target-limit-line" />
          <text x="935" :y="geometry.band.y - 4" text-anchor="end" class="target-limit-text">目标上限 {{ high }}</text>
          <text x="935" :y="geometry.band.y + geometry.band.height + 12" text-anchor="end" class="target-limit-text">目标下限 {{ low }}</text>
        </g>

        <!-- 水平标尺网格 -->
        <g v-for="tick in geometry.ticks" :key="tick.value">
          <line x1="56" x2="940" :y1="tick.y" :y2="tick.y" class="grid-line" />
          <text x="44" :y="tick.y + 4" text-anchor="end" class="axis-text">{{ tick.value }}</text>
        </g>

        <!-- 垂直时间格线 -->
        <g class="time-grid">
          <line x1="56" y1="22" x2="56" y2="230" />
          <line x1="277" y1="22" x2="277" y2="230" />
          <line x1="498" y1="22" x2="498" y2="230" />
          <line x1="719" y1="22" x2="719" y2="230" />
          <line x1="940" y1="22" x2="940" y2="230" />
        </g>

        <!-- 缺测区间阴影（窄缺口隐藏文字防重叠，悬停可读区间） -->
        <g v-for="(gap, i) in geometry.gaps" :key="'gap-'+i">
          <rect :x="gap.x" y="22" :width="Math.max(1.5, gap.width)" height="208" class="gap-band" fill="url(#gapStripe)">
            <title>无信号缺测：{{ gap.start }} 至 {{ gap.end }}</title>
          </rect>
          <text v-if="gap.width >= 34" :x="gap.x + gap.width / 2" y="125" text-anchor="middle" class="gap-text">缺测</text>
        </g>

        <!-- CGM 面积填充与折线 -->
        <template v-if="!isSmbg">
          <polygon v-for="(line, i) in geometry.lines" :key="'area-'+i"
                   :points="`${line.map(p => `${p.x},${p.y}`).join(' ')} ${line[line.length - 1].x},230 ${line[0].x},230`"
                   fill="url(#trendAreaGrad)" />
          <polyline v-for="(line, i) in geometry.lines" :key="'line-'+i"
                    :points="line.map(p => `${p.x},${p.y}`).join(' ')"
                    class="trend-line" />
        </template>

        <!-- 测量数据点 -->
        <g v-for="(p, i) in geometry.points" :key="'point-'+i"
           class="point-group"
           @mouseenter="hoveredPoint = p"
           @mouseleave="hoveredPoint = null">
          <circle v-if="pointTone(p) === 'danger'" :cx="p.x" :cy="p.y" r="6" class="point-halo" />
          <circle v-else-if="pointTone(p) === 'warning'" :cx="p.x" :cy="p.y" r="6" class="point-halo-warn" />
          <circle :cx="p.x" :cy="p.y"
                  :r="isSmbg ? 4.5 : (pointTone(p) !== 'normal' ? 3.5 : 2.2)"
                  class="trend-point"
                  :class="{
                    'point-out': pointTone(p) === 'danger',
                    'point-warn': pointTone(p) === 'warning',
                    'point-smbg': isSmbg
                  }">
            <title>{{ p.time }} · {{ p.value }} mmol/L{{ riskLabelMap[p.riskFlag] ? ` · ${riskLabelMap[p.riskFlag]}` : '' }}</title>
          </circle>
        </g>

        <!-- 时间刻度文字（含中间 3 个均分节点） -->
        <text v-for="(xt, idx) in geometry.xTicks" :key="'xt-'+idx"
              :x="xt.x" y="256" :text-anchor="xt.anchor" class="time-axis-text">
          {{ xt.label }}
        </text>

        <!-- 悬停高亮提示浮层（防边界裁切） -->
        <g v-if="hoveredPoint" class="hover-tooltip" :transform="`translate(${Math.min(860, Math.max(115, hoveredPoint.x))}, ${Math.max(46, hoveredPoint.y - 16)})`">
          <rect x="-86" y="-36" width="172" height="34" rx="6" class="tooltip-bg" />
          <text x="0" y="-21" text-anchor="middle" class="tooltip-text">
            {{ hoveredPoint.value }} mmol/L{{ riskLabelMap[hoveredPoint.riskFlag] ? ` · ${riskLabelMap[hoveredPoint.riskFlag]}` : '' }}
          </text>
          <text x="0" y="-8" text-anchor="middle" class="tooltip-time">{{ hoveredPoint.time }}</text>
        </g>
      </svg>

      <div class="trend-footer">
        <div class="legend-row">
          <span v-if="geometry.band" class="legend-item"><span class="legend-swatch band-swatch"></span>目标范围 ({{ low }}–{{ high }})</span>
          <span class="legend-item"><span class="legend-swatch line-swatch"></span>{{ isSmbg ? '离散实测点' : '连续监测曲线' }}</span>
          <span class="legend-item"><span class="legend-swatch out-swatch"></span>{{ isSmbg ? '偏低/严重提醒' : '异常读数 (偏高/偏低)' }}</span>
          <span v-if="isSmbg" class="legend-item"><span class="legend-swatch warn-swatch"></span>偏高提醒</span>
          <span v-if="geometry.gaps.length" class="legend-item"><span class="legend-swatch gap-swatch"></span>无信号缺测断线</span>
        </div>
        <div class="stat-note">
          展示 <strong class="mono-num">{{ trend.displayPoints ?? geometry.points.length }}</strong> / {{ trend.totalPoints ?? geometry.points.length }} 个采样点；区间全部记录已纳入有效计算。
        </div>
      </div>
    </div>
    <el-empty v-else description="所选日期区间暂无有效血糖测量点" :image-size="68" />
  </section>
</template>

<style scoped>
.trend-section { margin-top: 24px; padding-top: 20px; border-top: 1px solid var(--color-border); }
.trend-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 14px; }
.trend-title-group { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.trend-title-group .section-title { margin: 0; }
.trend-badge {
  font-size: 12px; font-weight: 500; padding: 2px 10px; border-radius: var(--radius-xs);
}
.badge-cgm { background: var(--color-primary-subtle); color: var(--color-primary-strong); border: 1px solid #DBEAFE; }
.badge-smbg { background: var(--color-success-subtle); color: var(--color-success); border: 1px solid #A7F3D0; }
.trend-meta { display: flex; align-items: center; gap: 12px; font-size: 12.5px; color: var(--color-ink-muted); flex-wrap: wrap; }
.meta-note { color: var(--color-ink-faint); }
.trend-unit-tag {
  background: var(--color-surface-subtle); color: var(--color-ink-muted);
  padding: 2px 8px; border-radius: var(--radius-xs); font-weight: 500; font-size: 11px;
}

.trend-plot { overflow-x: auto; background: var(--color-surface); border-radius: var(--radius-sm); padding: 4px; }
.trend-svg { width: 100%; min-width: 600px; display: block; font: 11px var(--font-data); }

.grid-line { stroke: #F1F5F9; stroke-width: 1; }
.time-grid line { stroke: #F8FAFC; stroke-width: 1; stroke-dasharray: 4 4; }
.axis-text { fill: #94A3B8; font-size: 11px; font-variant-numeric: tabular-nums; }
.time-axis-text { fill: #64748B; font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }

.target-band { stroke: #D1FAE5; stroke-width: 1; }
.target-limit-line { stroke: #10B981; stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.6; }
.target-limit-text { fill: var(--color-success); font-size: 10px; font-weight: 500; }

.gap-band { opacity: 0.7; }
.gap-text { fill: #94A3B8; font-size: 11px; font-weight: 500; pointer-events: none; }

.trend-line {
  fill: none; stroke: var(--color-primary); stroke-width: 2;
  stroke-linecap: round; stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}

.trend-point { fill: var(--color-primary); cursor: pointer; }
.trend-point.point-smbg { fill: var(--color-primary); stroke: #FFFFFF; stroke-width: 1.8; }
.trend-point.point-out { fill: var(--color-danger); }
.trend-point.point-warn { fill: var(--color-warning); }
.point-halo { fill: rgba(220, 38, 38, 0.14); stroke: none; pointer-events: none; }
.point-halo-warn { fill: rgba(217, 119, 6, 0.16); stroke: none; pointer-events: none; }

.point-group:hover .trend-point { r: 5.5; }
.hover-tooltip { pointer-events: none; }
.tooltip-bg { fill: #0F172A; }
.tooltip-text { fill: #FFFFFF; font-size: 11px; font-weight: 600; }
.tooltip-time { fill: #CBD5E1; font-size: 9.5px; }

.trend-footer {
  margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--color-border);
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;
}
.legend-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.legend-item { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--color-ink-muted); }
.legend-swatch { width: 10px; height: 10px; border-radius: 2px; flex: 0 0 auto; }
.band-swatch { background: #D1FAE5; border: 1px solid #10B981; }
.line-swatch { background: var(--color-primary); }
.out-swatch { background: var(--color-danger); border-radius: 50%; }
.warn-swatch { background: var(--color-warning); border-radius: 50%; }
.gap-swatch { background: var(--color-border); }
.stat-note { font-size: 12px; color: var(--color-ink-faint); }
</style>
