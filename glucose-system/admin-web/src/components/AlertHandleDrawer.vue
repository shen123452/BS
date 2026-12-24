<script setup>
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index.mjs'
import { ElMessageBox } from 'element-plus/es/components/message-box/index.mjs'
import { alertsApi } from '../api'
import { alertEventStatusText, formatDateTime } from '../utils/format'

const props = defineProps({ modelValue: Boolean, alert: Object })
const emit = defineEmits(['update:modelValue', 'handled', 'refresh'])
const note = ref(''), submitting = ref(false), error = ref('')

const isEditable = alert => !!alert && alert.handleStatus === 'PENDING' && alert.eventStatus !== 'INVALIDATED'
const eventStatusLabel = status => typeof alertEventStatusText === 'function'
  ? alertEventStatusText(status)
  : ({ OPEN: '近期仍有异常', ENDED: '已平稳结束', END_UNKNOWN: '结束时间未知', INVALIDATED: '已失效（记录变更）' }[status] || '状态未知')
const formatTime = val => typeof formatDateTime === 'function' ? formatDateTime(val) : (val || '—')

watch(() => props.modelValue, visible => { if (visible) { note.value = ''; error.value = '' } })

async function submit() {
  if (!props.alert || submitting.value) return
  if (props.alert.handleStatus && props.alert.handleStatus !== 'PENDING') return
  if (props.alert.eventStatus === 'INVALIDATED') return
  submitting.value = true; error.value = ''
  try {
    await alertsApi.handle(props.alert.id, { version: props.alert.version, handleNote: note.value })
    ElMessage.success('处理已保存'); emit('update:modelValue', false); emit('handled')
  } catch (e) {
    error.value = e.message || '保存失败，请重试'
    if (e.code === 40901) {
      try {
        await ElMessageBox.confirm('该事件已被更新，请刷新后核对最新情况。', '事件已更新', {
          confirmButtonText: '刷新事件', cancelButtonText: '稍后处理', type: 'warning'
        })
        emit('update:modelValue', false); emit('refresh')
      } catch { /* 用户保留当前备注 */ }
    }
  } finally { submitting.value = false }
}
</script>
<template>
  <el-drawer :model-value="modelValue" :title="isEditable(alert) ? '处理预警事件' : '预警事件详情'" size="480px"
             :close-on-click-modal="!submitting" :close-on-press-escape="!submitting" :show-close="!submitting"
             @update:model-value="emit('update:modelValue', $event)">
    <template v-if="alert">
      <div class="event-summary" :class="alert.eventStatus === 'INVALIDATED' ? 'event-muted' : (alert.level === 3 ? 'event-danger' : 'event-warning')">
        <div class="event-badge-row">
          <span class="status-tag" :class="alert.eventStatus === 'INVALIDATED' ? 'st-muted' : (alert.level === 3 ? 'st-danger' : 'st-warning')">
            {{ alert.eventStatus === 'INVALIDATED' ? '已失效' : (alert.level === 3 ? '严重预警' : '关注警告') }}
          </span>
          <span class="event-time-tag">{{ alert.startAt }}</span>
        </div>
        <h2>{{ alert.alertType === 'LOW' ? '低血糖事件' : '高血糖事件' }}</h2>
        <p>{{ alert.message || '请核对异常读数与患者近期情况。' }}</p>
      </div>

      <div class="quick-nav-row">
        <router-link :to="{ path: '/glucose', query: { patientId: alert.patientId } }" class="quick-nav-link" @click="emit('update:modelValue', false)">
          查看该患者血糖分析 →
        </router-link>
        <router-link :to="{ path: '/qa', query: { patientId: alert.patientId } }" class="quick-nav-link" @click="emit('update:modelValue', false)">
          查看问答记录 →
        </router-link>
      </div>

      <div class="details-card">
        <el-descriptions :column="1" class="event-details" border>
          <el-descriptions-item label="关联患者">
            <strong>{{ alert.patientName || alert.patientId }}</strong>
            <span class="status-tag" :class="alert.dataKind === 'DEMO' ? 'st-demo' : 'st-muted'" style="margin-left: 8px">
              {{ alert.dataKind === 'DEMO' ? '演示数据' : alert.dataKind === 'REAL' ? '真实数据' : '性质待确认' }}
            </span>
          </el-descriptions-item>
          <el-descriptions-item label="数据来源">{{ alert.dataSource }}</el-descriptions-item>
          <el-descriptions-item label="持续区间">
            {{ alert.startAt }} 至 {{ alert.endAt || (alert.eventStatus === 'OPEN' ? '近期仍有异常读数' : eventStatusLabel(alert.eventStatus)) }}
          </el-descriptions-item>
          <el-descriptions-item label="区间极值">
            <span class="extreme-value">{{ alert.alertType === 'LOW' ? alert.minGlucose : alert.maxGlucose }} mmol/L</span>
          </el-descriptions-item>
          <el-descriptions-item label="采样样本数"><span class="mono-num">{{ alert.sampleCount ?? '—' }}</span> 次</el-descriptions-item>
          <el-descriptions-item label="生命周期 / 状态">
            {{ eventStatusLabel(alert.eventStatus) }} ·
            <span :class="alert.handleStatus === 'PENDING' ? 'text-warn' : 'text-success'">
              {{ ({ PENDING: '待医生处理', HANDLED: '已随访处理' })[alert.handleStatus] || '状态未知' }}
            </span>
          </el-descriptions-item>
          <template v-if="alert.handleStatus === 'HANDLED'">
            <el-descriptions-item label="处理人员">{{ alert.handlerName || '—' }}</el-descriptions-item>
            <el-descriptions-item label="处理时间">
              <span class="mono-num">{{ formatTime(alert.handledAt) }}</span>
            </el-descriptions-item>
            <el-descriptions-item label="随访处理备注">
              <div class="readonly-note">{{ alert.handleNote || '（未填写随访备注）' }}</div>
            </el-descriptions-item>
          </template>
        </el-descriptions>
      </div>

      <div v-if="isEditable(alert)" class="form-section">
        <label class="handle-label" for="handle-note">随访处理备注</label>
        <el-input id="handle-note" v-model="note" type="textarea" :rows="4" maxlength="255" show-word-limit placeholder="记录已核实的情况、医嘱或随访安排（选填）…" :disabled="submitting" />
        <p class="handle-tip">提示：保存后事件标记为已处理。若后续读数发生升级，系统会重新自动置为待处理状态。</p>
        <div v-if="error" role="alert" class="handle-error">{{ error }}</div>
      </div>
      <div v-else-if="alert.eventStatus === 'INVALIDATED'" class="invalidated-tip">
        该预警关联的血糖记录已发生撤销或修改，事件已自动失效，无需继续处理。
      </div>
    </template>
    <template #footer>
      <div class="drawer-actions">
        <template v-if="isEditable(alert)">
          <el-button :disabled="submitting" @click="emit('update:modelValue', false)">取消</el-button>
          <el-button type="primary" :loading="submitting" @click="submit">确认保存处理</el-button>
        </template>
        <el-button v-else @click="emit('update:modelValue', false)">关闭</el-button>
      </div>
    </template>
  </el-drawer>
</template>
<style scoped>
.event-summary {
  padding: 16px 18px; border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
}
.event-warning { background: var(--color-warning-subtle); border-color: #FDE68A; }
.event-danger { background: var(--color-danger-subtle); border-color: #FECACA; }
.event-muted { background: var(--color-surface-subtle); border-color: var(--color-border); }
.event-badge-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.event-time-tag { font-size: 12px; color: var(--color-ink-muted); font-variant-numeric: tabular-nums; }
.event-summary h2 { font-size: 16px; margin: 10px 0 4px; font-weight: 600; color: var(--color-ink); }
.event-summary p { margin: 0; font-size: 13px; color: var(--color-ink-muted); line-height: 1.55; }

.quick-nav-row {
  display: flex; align-items: center; gap: 16px; flex-wrap: wrap;
  margin-top: 14px; padding: 10px 14px; background: var(--color-canvas);
  border: 1px solid var(--color-border); border-radius: var(--radius-sm);
}
.quick-nav-link { font-size: 13px; font-weight: 500; text-decoration: none; }
.quick-nav-link:hover { text-decoration: underline; }

.details-card { margin: 16px 0; }
.extreme-value { font-weight: 600; color: var(--color-danger); font-size: 14px; font-variant-numeric: tabular-nums; }
.text-warn { color: var(--color-warning); font-weight: 600; }
.text-success { color: var(--color-success); font-weight: 600; }
.readonly-note { white-space: pre-wrap; word-break: break-word; line-height: 1.65; color: var(--color-ink); }
.invalidated-tip {
  margin-top: 14px; padding: 12px 14px; border-radius: var(--radius-sm);
  background: var(--color-surface-subtle); border: 1px solid var(--color-border);
  font-size: 13px; color: var(--color-ink-muted); line-height: 1.6;
}

.form-section { margin-top: 18px; }
.handle-label { display: block; margin-bottom: 8px; font-weight: 600; font-size: 13px; color: var(--color-ink); }
.handle-tip { color: var(--color-ink-faint); font-size: 12px; line-height: 1.6; margin-top: 8px; }
.handle-error {
  margin-top: 12px; padding: 10px 14px; border-radius: var(--radius-sm);
  background: var(--color-danger-subtle); color: var(--color-danger);
  border: 1px solid #FECACA; font-size: 13px;
}
.drawer-actions { display: flex; justify-content: flex-end; gap: 8px; }
</style>
