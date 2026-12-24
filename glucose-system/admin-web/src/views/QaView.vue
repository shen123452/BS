<script setup>
import { ref, reactive, onMounted, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index.mjs'
import { qaApi, patientsApi } from '../api'
import { useAuthStore } from '../stores/auth'
import { formatDateTime } from '../utils/format'

const route = typeof useRoute === 'function' ? useRoute() : { query: {} }
const auth = useAuthStore()
const loading = ref(false)
const loadError = ref('')
let loadVersion = 0
const sessions = ref([])
const total = ref(0)
const patients = ref([])
const query = reactive({
  pageNum: 1, pageSize: 20,
  patientId: route?.query?.patientId ? String(route.query.patientId) : ''
})
const drawer = reactive({ visible: false, sessionId: '', title: '', messages: [], patientId: '', loading: false, error: '' })
const reply = reactive({ content: '', requestId: '', saving: false, error: '' })
const sourcesState = reactive({})
const msgListEnd = ref(null)
let detailVersion = 0

const formatTime = val => typeof formatDateTime === 'function' ? formatDateTime(val) : (val || '—')

function patientOf(id) {
  return patients.value.find(x => String(x.userId) === String(id)) || null
}

function patientLabel(id) {
  const p = patientOf(id)
  return p ? (p.realName || p.username) : id
}

function safeExternalUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim() : ''
}

function drawerTitle() {
  const name = patientLabel(drawer.patientId)
  return drawer.title ? `${name} · ${drawer.title}` : `${name || '患者'}会话消息`
}

function scrollToBottom() {
  if (typeof nextTick !== 'function') return
  nextTick(() => {
    msgListEnd.value?.scrollIntoView?.({ block: 'end', behavior: 'smooth' })
  })
}

async function load() {
  const version = ++loadVersion
  loading.value = true
  loadError.value = ''
  try {
    const data = await qaApi.sessions({
      pageNum: query.pageNum, pageSize: query.pageSize,
      patientId: query.patientId || undefined
    })
    if (version !== loadVersion) return
    sessions.value = data.records || []
    total.value = Number(data.total || 0)
  } catch (e) {
    if (version === loadVersion) { loadError.value = e.message; sessions.value = []; total.value = 0 }
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

async function loadPatients() {
  try {
    const data = await patientsApi.list({ pageNum: 1, pageSize: 100 })
    patients.value = data.records || []
  } catch { /* ignore */ }
}

function clearSourcesCache() {
  for (const k of Object.keys(sourcesState)) delete sourcesState[k]
}

async function openSession(row) {
  if (reply.saving) return
  const version = ++detailVersion
  drawer.visible = true; drawer.sessionId = row.sessionId; drawer.patientId = row.patientId; drawer.title = row.title || ''
  drawer.messages = []; drawer.loading = true; drawer.error = ''
  reply.content = ''; reply.requestId = ''; reply.error = ''
  clearSourcesCache()
  await loadMessages(version)
}

async function loadMessages(version = detailVersion) {
  const sessionId = drawer.sessionId
  drawer.loading = true; drawer.error = ''
  try {
    const messages = await qaApi.messages(sessionId)
    if (version === detailVersion && sessionId === drawer.sessionId) {
      drawer.messages = messages
      scrollToBottom()
    }
  } catch (e) {
    if (version === detailVersion) drawer.error = e.message
  } finally {
    if (version === detailVersion) drawer.loading = false
  }
}

async function toggleSources(message) {
  const id = String(message.messageId)
  if (!sourcesState[id]) {
    sourcesState[id] = { open: false, loading: false, error: '', items: null }
  }
  const entry = sourcesState[id]
  if (entry.open && !entry.error) {
    entry.open = false
    return
  }
  entry.open = true
  if (entry.items !== null || entry.loading) return
  await loadSources(id)
}

async function loadSources(messageId) {
  const id = String(messageId)
  if (!sourcesState[id]) sourcesState[id] = { open: true, loading: false, error: '', items: null }
  const entry = sourcesState[id]
  if (!qaApi.sources) {
    entry.error = '当前环境未启用引用查询接口'
    return
  }
  const version = detailVersion
  entry.loading = true
  entry.error = ''
  try {
    const data = await qaApi.sources(id)
    if (version === detailVersion && sourcesState[id]) {
      entry.items = Array.isArray(data) ? data : []
    }
  } catch (e) {
    if (version === detailVersion && sourcesState[id]) {
      entry.error = e.message || '引用资料加载失败'
    }
  } finally {
    if (version === detailVersion && sourcesState[id]) {
      entry.loading = false
    }
  }
}

function newRequestId() {
  if (!reply.requestId) reply.requestId = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 36)
  return reply.requestId
}

async function sendReply() {
  const content = reply.content.trim()
  if (reply.saving || drawer.loading || drawer.error || !drawer.sessionId || !content) return
  const sessionId = drawer.sessionId, version = detailVersion
  reply.saving = true; reply.error = ''
  try {
    await qaApi.reply(sessionId, { requestId: newRequestId(), content })
    if (sessionId === drawer.sessionId) {
      reply.content = ''; reply.requestId = ''
      ElMessage.success('已发送人工回复')
      await loadMessages(version)
      if (typeof qaApi.sessions === 'function') load()
    }
  } catch (e) {
    reply.error = e.message
  } finally {
    reply.saving = false
  }
}

const modeText = {
  RAG: '有据回答', RETRIEVAL_ONLY: '资料降级', NO_COVERAGE: '未覆盖', FIXED_NOTICE: '固定提示', HUMAN: '人工回复'
}

onMounted(() => { load(); loadPatients() })
</script>

<template>
  <div class="panel">
    <div class="toolbar">
      <el-select v-model="query.patientId" clearable filterable placeholder="患者" style="width: 200px"
                 @change="query.pageNum = 1; load()">
        <el-option v-for="p in patients" :key="p.userId" :value="p.userId"
                   :label="p.realName || p.username" />
      </el-select>
      <div class="spacer" />
      <span class="muted" style="font-size: 13px">
        {{ auth.isDoctor ? '仅显示已绑定患者的会话' : '管理员查看留有审计' }}
      </span>
    </div>

    <div v-if="loadError" class="state-error" role="alert"><span>{{ loadError }}</span><el-button @click="load">重新加载</el-button></div>
    <el-table :empty-text="loading ? '正在加载…' : (loadError ? '加载失败，请重试' : '暂无数据')" :data="sessions" v-loading="loading">
      <el-table-column label="患者" min-width="150">
        <template #default="{ row }">
          <div class="person-name">{{ patientLabel(row.patientId) }}</div>
          <span v-if="patientOf(row.patientId)" class="status-tag" style="margin-top: 4px"
                :class="patientOf(row.patientId).dataMode === 'DEMO' ? 'st-demo' : 'st-muted'">
            {{ patientOf(row.patientId).dataMode === 'DEMO' ? '演示数据' : '真实数据' }}
          </span>
        </template>
      </el-table-column>
      <el-table-column prop="title" label="会话标题" min-width="200" />
      <el-table-column label="创建时间" width="170">
        <template #default="{ row }"><span class="mono-num">{{ formatTime(row.createdAt) }}</span></template>
      </el-table-column>
      <el-table-column label="最近更新" width="170">
        <template #default="{ row }"><span class="mono-num">{{ formatTime(row.updatedAt) }}</span></template>
      </el-table-column>
      <el-table-column label="操作" width="150" fixed="right">
        <template #default="{ row }">
          <div class="table-actions">
            <el-button link type="primary" @click="openSession(row)">查看消息</el-button>
            <router-link class="row-link" :to="{ path: '/glucose', query: { patientId: row.patientId } }">分析</router-link>
          </div>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination v-model:current-page="query.pageNum" :page-size="query.pageSize" :total="total"
                   layout="total, prev, pager, next" style="margin-top: 16px; justify-content: flex-end"
                   @current-change="load" />

    <el-drawer v-model="drawer.visible" :title="drawerTitle()" size="580px" :close-on-click-modal="!reply.saving" :close-on-press-escape="!reply.saving" :show-close="!reply.saving">
      <div v-if="drawer.patientId" class="session-context-bar">
        <span>关联患者：<strong>{{ patientLabel(drawer.patientId) }}</strong></span>
        <span v-if="patientOf(drawer.patientId)" class="status-tag" :class="patientOf(drawer.patientId).dataMode === 'DEMO' ? 'st-demo' : 'st-muted'">
          {{ patientOf(drawer.patientId).dataMode === 'DEMO' ? '演示数据' : '真实数据' }}
        </span>
        <router-link :to="{ path: '/glucose', query: { patientId: drawer.patientId } }" class="context-link" @click="drawer.visible = false">
          查看血糖分析 →
        </router-link>
      </div>
      <div v-if="drawer.loading" class="detail-loading" role="status">正在加载会话消息…</div>
      <div v-if="drawer.error" class="state-error" role="alert">{{ drawer.error }}<el-button @click="loadMessages()">重新加载消息</el-button></div>
      <div class="msg-list">
        <div v-for="m in drawer.messages" :key="m.messageId" class="msg-item" :class="[m.role, m.answerMode === 'HUMAN' ? 'human' : '']">
          <div class="msg-meta muted">
            <span class="msg-sender">{{ m.role === 'user' ? '患者' : (m.answerMode === 'HUMAN' ? '医生' : '助手') }}</span>
            <span class="mono-num">{{ formatTime(m.createdAt) }}</span>
            <template v-if="m.role === 'assistant' && m.answerMode">
              <span class="status-tag" :class="m.answerMode === 'HUMAN' ? 'st-success' : (m.degraded ? 'st-warning' : 'st-info')">
                {{ modeText[m.answerMode] || m.answerMode }}
              </span>
              <span v-if="m.degraded" class="status-tag st-warning">降级</span>
            </template>
          </div>
          <div class="msg-bubble">{{ m.content || (m.status === 'PENDING' ? '正在生成回答…' : '回答未完成') }}</div>
          <div v-if="m.failureReason" class="state-error">{{ m.failureReason }}</div>

          <div v-if="m.hasSources" class="sources-block">
            <div class="sources-trigger">
              <el-button link type="primary" @click="toggleSources(m)">
                {{ sourcesState[String(m.messageId)]?.open ? '收起权威引用来源' : '展开核验权威引用来源' }}
              </el-button>
            </div>
            <div v-if="sourcesState[String(m.messageId)]?.open" class="sources-panel">
              <div v-if="sourcesState[String(m.messageId)].loading" class="sources-loading" role="status">正在加载引用原文…</div>
              <div v-else-if="sourcesState[String(m.messageId)].error" class="state-error" role="alert">
                <span>{{ sourcesState[String(m.messageId)].error }}</span>
                <el-button size="small" @click="loadSources(m.messageId)">重试</el-button>
              </div>
              <template v-else-if="sourcesState[String(m.messageId)].items?.length">
                <article v-for="(s, idx) in sourcesState[String(m.messageId)].items" :key="s.chunkId || s.citationId || idx" class="source-card">
                  <div class="source-head">
                    <span class="source-cite">{{ s.citationId || `S${idx + 1}` }}</span>
                    <strong class="source-title">{{ s.title || s.sourceTitle || '知识文档' }}</strong>
                    <span v-if="s.score != null" class="source-score mono-num">相关度 {{ Number(s.score).toFixed(2) }}</span>
                  </div>
                  <div class="source-meta">
                    <span>来源：{{ s.sourceTitle || s.source || '—' }}<template v-if="s.sourceVersion">（{{ s.sourceVersion }}）</template></span>
                    <a v-if="safeExternalUrl(s.sourceUrl)" :href="safeExternalUrl(s.sourceUrl)" target="_blank" rel="noopener noreferrer">查看原文链接</a>
                  </div>
                  <p v-if="s.excerpt" class="source-excerpt">{{ s.excerpt }}</p>
                </article>
              </template>
              <p v-else class="muted" style="font-size: 12px; margin: 0">未返回引用切片明细。</p>
            </div>
          </div>
        </div>
        <el-empty v-if="!drawer.loading && !drawer.error && !drawer.messages.length" description="暂无消息" />
        <div ref="msgListEnd" />
      </div>
      <div class="reply-box">
        <div class="reply-label">人工回复患者</div>
        <el-input v-model="reply.content" type="textarea" :rows="4" maxlength="2000" show-word-limit
                  placeholder="仅发送健康管理建议和就医提示；不要替代诊断、处方或剂量调整" :disabled="reply.saving || drawer.loading || !!drawer.error"
                  @keydown.ctrl.enter="sendReply" @keydown.meta.enter="sendReply" />
        <div v-if="reply.error" class="state-error" role="alert">{{ reply.error }}；正文与提交编号已保留，可重试。</div>
        <div class="reply-actions">
          <span class="muted">发送后患者端会标记为“医生回复”（Ctrl / ⌘ + Enter 快捷发送）</span>
          <el-button type="primary" :loading="reply.saving" :disabled="!reply.content.trim() || drawer.loading || !!drawer.error" @click="sendReply">发送回复</el-button>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.row-link { font-size: 13px; font-weight: 500; text-decoration: none; }
.row-link:hover { text-decoration: underline; }
.session-context-bar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 10px 12px; margin-bottom: 12px; background: var(--color-canvas);
  border: 1px solid var(--color-border); border-radius: var(--radius-sm); font-size: 13px;
}
.context-link { margin-left: auto; font-weight: 500; text-decoration: none; }
.context-link:hover { text-decoration: underline; }

.msg-list { display: flex; flex-direction: column; border-top: 1px solid var(--color-border); }
.msg-item { padding: 16px 0; border-bottom: 1px solid var(--color-border); }
.msg-item .msg-meta { font-family: var(--font-data); font-size: 12px; flex-wrap: wrap; margin-bottom: 8px; display: flex; gap: 8px; align-items: center; color: var(--color-ink-muted); }
.msg-sender { font-weight: 600; color: var(--color-ink); }
.msg-bubble { white-space: pre-wrap; word-break: break-word; font-size: 14px; line-height: 1.75; }
.msg-item.user { display: flex; flex-direction: column; align-items: flex-end; }
.msg-item.user .msg-bubble { max-width: 88%; background: var(--color-primary); color: #FFFFFF; padding: 10px 14px; border-radius: var(--radius-sm); }
.msg-item.assistant .msg-bubble { padding: 12px 14px; background: var(--color-canvas); border: 1px solid var(--color-border); border-radius: var(--radius-sm); color: var(--color-ink); }
.msg-item.human .msg-bubble { background: var(--color-success-subtle); border-color: #A7F3D0; }

.sources-block { margin-top: 10px; }
.sources-trigger { display: flex; align-items: center; }
.sources-panel {
  margin-top: 8px; padding: 10px 12px; background: var(--color-info-subtle);
  border: 1px solid #BAE6FD; border-radius: var(--radius-sm); display: flex; flex-direction: column; gap: 8px;
}
.sources-loading { font-size: 12px; color: var(--color-ink-muted); }
.source-card {
  padding: 10px 12px; background: var(--color-surface); border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}
.source-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.source-cite {
  font-size: 11px; font-weight: 600; color: var(--color-primary-strong);
  background: var(--color-primary-subtle); border: 1px solid #DBEAFE;
  padding: 1px 6px; border-radius: var(--radius-xs);
}
.source-title { font-size: 13px; color: var(--color-ink); }
.source-score { margin-left: auto; font-size: 11.5px; color: var(--color-ink-faint); }
.source-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-top: 4px; font-size: 12px; color: var(--color-ink-muted); }
.source-excerpt { margin: 8px 0 0; font-size: 12.5px; line-height: 1.65; color: var(--color-ink); white-space: pre-wrap; }

.reply-box { border-top: 1px solid var(--color-border); margin-top: 20px; padding-top: 16px; }
.reply-label { font-size: 13px; font-weight: 600; color: var(--color-ink); margin-bottom: 8px; }
.reply-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; font-size: 12px; }
@media (max-width: 560px) { .reply-actions { align-items: stretch; flex-direction: column; } }
</style>
