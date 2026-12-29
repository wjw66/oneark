import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = 'https://open.ys7.com/api/'
const pages = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/guide', ['guide.html', 'text/html']],
])
const routes = new Set(['/token', '/cc', '/ccp'])
const file = name => readFile(new URL(name, import.meta.url), 'utf8')

function field(value, max) {
  return typeof value === 'string' && value.length <= max ? value.trim() : ''
}

function validCredential(value) {
  return value && !/[\s;\x00-\x1f]/.test(value) && !/^cookie:/i.test(value)
}

// 只允许固定的三个接口。不能把包含令牌的查询串转给重定向地址或写入日志。
export async function callPlatform(path, input, request = fetch) {
  if (!routes.has(path) || !input || typeof input !== 'object') return { error: '请求格式有误' }
  let url, body
  if (path === '/token') {
    const appKey = field(input.appKey, 256)
    const appSecret = field(input.appSecret, 512)
    if (![appKey, appSecret].every(validCredential)) return { error: '请检查 AppKey 和 AppSecret' }
    url = new URL('lapp/token/get', root)
    body = new URLSearchParams({ appKey, appSecret })
  } else {
    const bizCode = field(input.bizCode, 128)
    const accessToken = field(input.accessToken, 2048)
    const name = field(input.name, 80)
    const cardno = field(input.cardno, 18).toUpperCase()
    if (![bizCode, accessToken].every(validCredential)) return { error: '请填写业务码和访问令牌，请勿粘贴 Cookie' }
    if (!name || !/^\d{17}[0-9X]$/.test(cardno)) return { error: '请检查姓名和 18 位身份证号' }
    url = new URL('component/certificate/alp' + path, root)
    url.search = new URLSearchParams({ bizCode, accessToken })
    body = new URLSearchParams({ name, cardno })
    if (path === '/ccp') {
      const photo = field(input.photo, 256000)
      if (!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(photo) || photo.length % 4) return { error: '请重新拍摄照片' }
      body.set('photo', photo)
    }
  }
  try {
    const response = await request(url, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    if (!response.ok) return { error: '萤石服务返回 HTTP ' + response.status + '，未取得结果' }
    const data = await response.json()
    const code = String(data?.code)
    if (!/^-?\d{1,8}$/.test(code)) return { error: '平台响应缺少有效状态码' }
    if (path === '/token') {
      if (code !== '200') return { code }
      const token = field(data.data?.accessToken, 2048)
      return validCredential(token) ? { accessToken: token } : { error: '平台未返回有效令牌' }
    }
    // 不透传可能含个人信息的上游原文，前端按官方状态码说明结果。
    const result = { code }
    if (path === '/ccp' && /^\d{1,3}(\.\d+)?$/.test(String(data.similar))) result.similar = String(data.similar)
    if (/^[\w.-]{1,128}$/.test(field(data.resultflow, 128))) result.resultflow = data.resultflow
    return result
  } catch (error) {
    return { error: error.name === 'TimeoutError' ? '等待萤石响应超时，结果未知' : '未能读取萤石响应，请检查网络，结果未知' }
  }
}

export function createApp(request = fetch) {
  return createServer(async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=()')
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
    function send(status, data, mime = 'application/json') {
      res.writeHead(status, { 'Content-Type': mime + '; charset=utf-8' })
      res.end(typeof data === 'string' ? data : JSON.stringify(data))
    }
    if (req.headers.host !== host) return send(403, { error: '只允许本机访问' })
    try {
      if (req.method === 'GET' && pages.has(req.url)) {
        const [name, mime] = pages.get(req.url)
        let page = await file(name)
        if (req.url === '/') {
          const biz = await file('.env.bizcode').catch(() => '')
          page = page.replace('__BIZ__', /^[a-zA-Z0-9_-]{1,128}$/.test(biz.trim()) ? biz.trim() : '')
        }
        return send(200, page, mime)
      }
      if (req.method !== 'POST' || !routes.has(req.url)) return send(404, {})
      if (req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json') {
        return send(403, { error: '请求来源或格式不受支持' })
      }
      let body = ''
      req.setEncoding('utf8')
      for await (const part of req) {
        body += part
        if (body.length > 270000) return send(413, { error: '提交内容过大，请重拍' })
      }
      send(200, await callPlatform(req.url, JSON.parse(body), request))
    } catch {
      send(400, { error: '无法处理请求，请检查文件或输入' })
    }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = createApp()
  server.on('error', () => {
    console.error('本机端口 18765 无法使用，请检查程序是否已启动。')
    process.exitCode = 1
  })
  server.listen(18765, '127.0.0.1', async () => {
    const address = 'http://127.0.0.1:18765/'
    console.log('请打开 ' + address + '  使用结束后按 Control+C 停止服务。')
    if (process.argv.includes('--open') && ['darwin', 'win32'].includes(process.platform)) {
      const { execFile } = await import('node:child_process')
      const [command, ...args] = process.platform === 'win32'
        ? [process.env.ComSpec || 'cmd.exe', '/d', '/c', 'start', address]
        : ['/usr/bin/open', address]
      execFile(command, args, { windowsHide: true }, error => {
        if (error) console.log('请手动打开上方地址。')
      })
    }
  })
}
