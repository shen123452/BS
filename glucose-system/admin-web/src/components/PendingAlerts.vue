<script setup>
import { onMounted, ref } from 'vue'
import { alertsApi, patientsApi } from '../api'
import AlertHandleDrawer from './AlertHandleDrawer.vue'
import { Warning, ArrowRight } from '@element-plus/icons-vue'

const emit = defineEmits(['handled'])
const rows = ref([]), loading = ref(true), error = ref(''), selected = ref(null), drawer = ref(false)
let loadVersion = 0

async function load() {
  const version = ++loadVersion
  loading.value = true; error.value = ''
  try {
    const [alertsRes, patientsRes] = await Promise.allSettled([
      alertsApi.list({ handleStatus: 'PENDING', pageNum: 1, pageSize: 5 }),
      patientsApi.list({ pageNum: 1, pageSize: 100 })
    ])
    if (version !== loadVersion) return
    if (alertsRes.status === 'rejected') {
      throw alertsRes.reason || new Error('预警加载失败')
    }
    const patientMap = new Map()
    if (patientsRes.status === 'fulfilled') {
      for (const p of patientsRes.value?.records || []) {
        patientMap.set(String(p.userId), p.realName || p.username || String(p.userId))
      }
    }
    rows.value = (alertsRes.value?.records || []).map(a => ({
      ...a,
      patientName: patientMap.get(String(a.patientId)) || String(a.patientId)
    }))
  } catch (e) {
    if (version === loadVersion) {
      error.value = e.message || '预警加载失败'
      rows.value = []
    }
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

function handled() { load(); emit('handled') }
onMounted(load)
</script>

<template>
  <section class="panel pending-panel">
    <div class="pending-heading">
      <div class="title-with-icon">
        <el-icon class="panel-icon"><Warning /></el-icon>
        <h2>待处理预警</h2>
      </div>
      <router-link to="/alerts" class="view-all-link">
        查看全部预警 <el-icon><ArrowRight /></el-icon>
      </router-link>
    </div>
    <p class="muted pending-intro">按临床重要性排序，及时核实异常读数并记录随访处理。</p>

    <div v-if="error" role="alert" class="preview-error">
      <span>{{ error }}</span>
      <el-button link type="primary" @click="load">重新加载</el-button>
    </div>

    <div v-else class="table-container">
      <el-table :data="rows" v-loading="loading" empty-text="当前暂无待处理预警，情况良好" class="modern-table">
        <el-table-column label="患者" min-width="150">
          <template #default="{ row }">
            <div class="patient-cell">
              <span class="patient-name">{{ row.patientName }}</span>
              <span class="status-tag" :class="row.dataKind === 'DEMO' ? 'st-demo' : 'st-muted'">
                {{ row.dataKind === 'DEMO' ? '演示' : row.dataKind === 'REAL' ? '真实' : '待定' }}
              </span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="事件 / 级别" min-width="160">
          <template #default="{ row }">
            <span class="status-tag" :class="row.eventStatus === 'INVALIDATED' ? 'st-muted' : (row.level === 3 ? 'st-danger' : 'st-warning')">
              {{ row.alertType === 'LOW' ? '低血糖' : '高血糖' }} · {{ row.eventStatus === 'INVALIDATED' ? '已失效' : (row.level === 3 ? '严重' : '警告') }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="来源" prop="dataSource" width="85">
          <template #default="{ row }">
            <span class="source-badge">{{ row.dataSource }}</span>
          </template>
        </el-table-column>
        <el-table-column label="发生时间" prop="startAt" min-width="166">
          <template #default="{ row }">
            <span class="mono-num time-text">{{ row.startAt }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="128" fixed="right">
          <template #default="{ row }">
            <div class="table-actions">
              <el-button link type="primary" @click="selected = row; drawer = true">
                {{ row.eventStatus === 'INVALIDATED' ? '查看' : '处理' }}
              </el-button>
              <router-link class="row-link" :to="{ path: '/glucose', query: { patientId: row.patientId } }">分析</router-link>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <AlertHandleDrawer v-model="drawer" :alert="selected" @handled="handled" @refresh="load" />
  </section>
</template>

<style scoped>
.pending-panel { min-width: 0; }
.pending-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.title-with-icon { display: flex; align-items: center; gap: 8px; }
.panel-icon { font-size: 18px; color: var(--color-warning); }
.pending-heading h2 { font-size: 16px; font-weight: 600; margin: 0; color: var(--color-ink); }
.view-all-link {
  display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 500;
  text-decoration: none; color: var(--color-primary); transition: gap 0.2s ease;
}
.view-all-link:hover { gap: 6px; }
.pending-intro { font-size: 13px; margin: 6px 0 16px; }
.preview-error {
  padding: 20px; color: var(--color-danger); background: var(--color-danger-subtle);
  border-radius: var(--radius-sm); border: 1px solid #FECACA; display: flex; gap: 12px; align-items: center;
}
.table-container { border-radius: var(--radius-sm); overflow: hidden; }
.patient-cell { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.patient-name { font-weight: 600; color: var(--color-ink); font-size: 13px; }
.time-text { font-size: 12.5px; color: var(--color-ink-muted); }
.row-link { font-size: 13px; font-weight: 500; text-decoration: none; }
.row-link:hover { text-decoration: underline; }
</style>
