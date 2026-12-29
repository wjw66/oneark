import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { callPlatform, createApp } from './server.mjs'

const sample = {
  bizCode: 'EXAMPLE', accessToken: 'at.example+token',
  name: '虚拟姓名', cardno: '00000000000000000x', photo: '/9j/AA==',
}

test('二要素只发送姓名和证号，不携带照片或会话', async () => {
  const result = await callPlatform('/cc', { ...sample, cookie: 'unused' }, async (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://open.ys7.com/api/component/certificate/alp/cc')
    assert.deepEqual(Object.fromEntries(url.searchParams), { bizCode: sample.bizCode, accessToken: sample.accessToken })
    assert.deepEqual(Object.fromEntries(init.body), { name: sample.name, cardno: sample.cardno.toUpperCase() })
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(init.headers, { 'Content-Type': 'application/x-www-form-urlencoded' })
    return Response.json({ code: 1, msg: sample.cardno, resultflow: 'flow-01', similar: 98 })
  })
  assert.deepEqual(result, { code: '1', resultflow: 'flow-01' })
})

test('人像只请求一次，保留零相似度及不一致结果', async () => {
  let count = 0
  const result = await callPlatform('/ccp', sample, async (url, init) => {
    count++
    assert.equal(url.pathname, '/api/component/certificate/alp/ccp')
    assert.equal(init.body.get('photo'), sample.photo)
    assert.equal(init.body.get('cardno'), sample.cardno.toUpperCase())
    assert.equal(init.body.get('name'), sample.name)
    return Response.json({ code: '-1', similar: 0 })
  })
  assert.equal(count, 1)
  assert.deepEqual(result, { code: '-1', similar: '0' })
})

test('令牌申请只传应用凭据，错误不回显密钥', async () => {
  const keys = { appKey: 'example', appSecret: 'test-only' }
  const result = await callPlatform('/token', { ...sample, ...keys }, async (url, init) => {
    assert.equal(url.href, 'https://open.ys7.com/api/lapp/token/get')
    assert.deepEqual(Object.fromEntries(init.body), keys)
    return Response.json({ code: '200', data: { accessToken: sample.accessToken } })
  })
  assert.deepEqual(result, { accessToken: sample.accessToken })
  assert.deepEqual(await callPlatform('/token', keys, async () => Response.json({ code: '10030', ...keys })), { code: '10030' })
})

test('缺照片、身份证号格式错误或把 Cookie 当作令牌均不外发', async () => {
  let calls = 0
  for (const patch of [{ photo: '' }, { cardno: '1' }, { accessToken: 'a=1;b=2' }, { bizCode: '' }]) {
    assert.ok((await callPlatform('/ccp', { ...sample, ...patch }, () => calls++)).error)
  }
  assert.equal(calls, 0)
})

test('超时、非 JSON 和缺少状态码均不报告通过', async () => {
  for (const request of [
    async () => { throw new DOMException('test', 'TimeoutError') },
    async () => new Response('invalid'), async () => Response.json({}),
    async () => new Response('fail', { status: 500 }),
  ]) {
    assert.ok((await callPlatform('/cc', sample, request)).error)
  }
})

test('本地服务拒绝跨站请求、非 JSON、配置文件读取和过大请求', async t => {
  let calls = 0
  const app = createApp(async () => { calls++; return Response.json({ code: '10002' }) })
  t.after(() => app.close())
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const origin = 'http://127.0.0.1:' + app.address().port
  const post = (source, type, body = JSON.stringify(sample)) => fetch(origin + '/cc', {
    method: 'POST', body, headers: { Origin: source, 'Content-Type': type },
  })
  assert.equal((await fetch(origin + '/.env.bizcode')).status, 404)
  assert.equal((await post('https://example.org', 'application/json')).status, 403)
  assert.equal((await post(origin, 'text/plain')).status, 403)
  assert.equal((await post(origin, 'application/json', '0'.repeat(280000))).status, 413)
  assert.equal(calls, 0)
  const response = await post(origin, 'application/json')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { code: '10002' })
  assert.equal(calls, 1)
})
