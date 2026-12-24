// Read-only contract check against the running local backend OpenAPI spec; does not log in or write records.
import assert from 'node:assert/strict'

const base = process.env.RUNTIME_BASE || 'http://127.0.0.1:8083'

async function check() {
  const response = await fetch(new URL('/v3/api-docs', base), { signal: AbortSignal.timeout(10000) })
  assert.equal(response.status, 200, '无法读取运行中后端的接口定义，请检查后端地址及服务状态')
  const schema = await response.json()
  const paths = schema.paths || {}

  // 1. 新增与编辑血糖记录时间契约
  const add = schema.components?.schemas?.AddReq
  const update = schema.components?.schemas?.UpdateReq
  assert.ok(add?.properties?.measuredAt, '运行服务缺少新增血糖接口定义')
  assert.ok(!add.required?.includes('measuredAt'), '运行中的后端仍强制填写 measuredAt，请重启本项目后端以加载最新代码')
  assert.ok(update?.required?.includes('measuredAt'), '编辑血糖记录仍须明确测量时间')

  // 2. 短期 CGM 预测接口（患者端与管理端）
  assert.ok(paths['/api/app/analysis/forecast']?.get, '缺少患者端短期趋势预测接口 GET /api/app/analysis/forecast')
  assert.ok(paths['/api/admin/analysis/patient/{patientId}/forecast']?.get, '缺少管理端短期趋势预测接口 GET /api/admin/analysis/patient/{patientId}/forecast')

  // 3. SSE 流式问答接口
  assert.ok(paths['/api/app/qa/ask/stream']?.post, '缺少患者端流式问答接口 POST /api/app/qa/ask/stream')

  // 4. 管理端问答引用溯源接口
  const adminSourcesPath = paths['/api/admin/qa/messages/{id}/sources'] || paths['/api/admin/qa/messages/{messageId}/sources']
  assert.ok(adminSourcesPath?.get, '缺少管理端问答引用溯源接口 GET /api/admin/qa/messages/{id}/sources')

  console.log('PASS 运行后端契约校验通过：血糖录入/编辑、短期预测、SSE 流式问答与管理端引用溯源接口均已就绪（只读检查）')
}

check().catch(error => {
  console.error('FAIL ' + error.message)
  process.exitCode = 1
})
