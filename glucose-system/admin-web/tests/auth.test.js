import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { safeRedirect } from '../src/utils/format.js'

function client(status = 200, result = { code: 0, data: {} }, customFetch) {
  const storage = new Map([
    ['accessToken', 'expired-token'], ['userId', '1'], ['username', 'old-user'],
    ['realName', '旧医生'], ['role', 'ADMIN'], ['unrelated', 'keep']
  ])
  const calls = []
  let hrefAssignments = 0
  let hrefValue = ''
  const loc = {
    pathname: '/dashboard',
    search: '?tab=1',
    hash: '',
    get href() { return hrefValue },
    set href(v) { hrefAssignments++; hrefValue = v }
  }
  const context = vm.createContext({
    localStorage: { getItem: key => storage.get(key), removeItem: key => storage.delete(key), setItem: (key, value) => storage.set(key, value) },
    location: loc,
    fetch: customFetch || (async (url, options) => { calls.push({ url, ...options }); return { status, json: async () => result } })
  })
  const source = fs.readFileSync(new URL('../src/utils/request.js', import.meta.url), 'utf8').replace(/^export /gm, '')
  const api = fs.readFileSync(new URL('../src/api/index.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '')
  vm.runInContext(source + '\n' + api + '\nglobalThis.client = { request, authApi, resetRedirectGuard };', context)
  return { ...context.client, storage, calls, location: loc, getHrefCount: () => hrefAssignments }
}

test('验证码和账密登录不携带旧令牌或浏览器Cookie', async () => {
  const view = client()
  await view.authApi.captcha()
  await view.authApi.login({ username: 'doctor', password: 'test', captchaId: 'id', captchaCode: '1234' })
  assert.equal(view.calls.length, 2)
  for (const call of view.calls) {
    assert.equal(call.headers.Authorization, undefined)
    assert.equal(call.credentials, 'omit')
  }
})

test('登录接口401保留账号密码错误原文，不当作会话过期跳转', async () => {
  const view = client(401, { code: 40101, message: '用户名或密码错误' })
  await assert.rejects(view.authApi.login({}), error => error.message === '用户名或密码错误' && error.code === 40101)
  assert.equal(view.location.href, '')
})

test('受保护请求仍携带令牌，过期后只清理本系统会话并带来源页返回登录且并发401不重复跳转', async () => {
  const view = client(401, { code: 40101, message: '登录已失效' })
  await Promise.all([
    assert.rejects(view.request('GET', '/api/admin/patients'), /登录已失效/),
    assert.rejects(view.request('GET', '/api/admin/alerts'), /登录已失效/)
  ])
  assert.equal(view.calls[0].headers.Authorization, 'Bearer expired-token')
  assert.equal(view.location.href, `/login?expired=1&redirect=${encodeURIComponent('/dashboard?tab=1')}`)
  assert.equal(view.getHrefCount(), 1)
  for (const key of ['accessToken', 'userId', 'username', 'realName', 'role']) assert.equal(view.storage.has(key), false)
  assert.equal(view.storage.get('unrelated'), 'keep')
})

test('AbortError 透传不误报网络异常', async () => {
  const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' })
  const view = client(200, {}, async () => { throw abortErr })
  await assert.rejects(view.request('GET', '/api/admin/patients'), err => err.name === 'AbortError')
})

test('进入登录页清除旧会话，登录成功后按安全 redirect 回跳并对账号验证码去空格', async () => {
  const text = fs.readFileSync(new URL('../src/views/LoginView.vue', import.meta.url), 'utf8')
  const script = text.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
  let cleared = 0, captchas = 0, loginPayload = null
  const redirects = []
  const runLogin = (query) => {
    const context = vm.createContext({
      ref: value => ({ value }), reactive: value => value,
      useRouter: () => ({ replace: path => redirects.push(path) }),
      useRoute: () => ({ query }),
      useAuthStore: () => ({ logout: () => cleared++, setLogin() {} }),
      authApi: {
        captcha: async () => { captchas++; return { captchaId: 'cid', image: 'img' } },
        login: async body => { loginPayload = body; return { token: 't', userId: '1', username: body.username, realName: '张医生', role: 'DOCTOR' } }
      },
      safeRedirect,
      resetRedirectGuard() {},
      onMounted: callback => callback()
    })
    vm.runInContext(script + '\nglobalThis.view = { form, errorMsg, expiredNotice, handleLogin, refreshCaptcha };', context)
    return context.view
  }

  const v1 = runLogin({ redirect: '/alerts?level=3', expired: '1' })
  assert.equal(cleared, 1)
  assert.equal(captchas, 1)
  assert.equal(v1.expiredNotice.value, '登录已过期，请重新登录')
  v1.form.username = '  dr_zhang  '
  v1.form.password = 'secret123'
  v1.form.captchaCode = ' ab12 '
  await v1.handleLogin()
  assert.equal(loginPayload.username, 'dr_zhang')
  assert.equal(loginPayload.captchaCode, 'ab12')
  assert.equal(redirects.at(-1), '/alerts?level=3')

  const v2 = runLogin({ redirect: '//evil.example.com' })
  v2.form.username = 'admin'
  v2.form.password = 'secret123'
  v2.form.captchaCode = 'ab12'
  await v2.handleLogin()
  assert.equal(redirects.at(-1), '/')
})

test('登录保存 realName，支持 syncFromStorage，退出登录清空全部会话状态', () => {
  const storage = new Map()
  let store
  const context = vm.createContext({
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, val) => storage.set(key, val),
      removeItem: key => storage.delete(key)
    },
    defineStore: (_, definition) => { store = definition; return definition }
  })
  const source = fs.readFileSync(new URL('../src/stores/auth.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '')
  vm.runInContext(source, context)
  const state = { ...store.state(), $reset() { Object.assign(this, store.state()) } }
  store.actions.setLogin.call(state, { token: 'tok', userId: '2', username: 'dr_li', realName: '李医生', role: 'DOCTOR' })
  assert.equal(store.getters.displayName(state), '李医生')
  assert.equal(storage.get('realName'), '李医生')

  storage.set('role', 'ADMIN')
  store.actions.syncFromStorage.call(state)
  assert.equal(state.role, 'ADMIN')

  store.actions.logout.call(state)
  assert.equal(state.token, '')
  assert.equal(state.username, '')
  assert.equal(state.realName, '')
  assert.equal(state.role, '')
  assert.equal(storage.size, 0)
})
