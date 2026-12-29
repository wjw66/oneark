const $ = id => document.getElementById(id)
const box = $('box'), video = $('video'), photo = $('photo')
const ctx = photo.getContext('2d')
const messages = {
  0: '身份证信息有误', '-1': '身份证信息与人像不匹配', 2: '照片比对不一致',
  4: '姓名与身份证号不一致', 5: '证件不存在', 6: '照片质量不佳，请在光线充足处重拍',
  1001: '请检查请求参数格式', 1002: '平台账号认证失败', 1004: '签名校验未通过',
  1005: '照片大小不符合要求', 1006: '照片格式不受支持', 2002: '连接数过多，请稍后再试',
  2005: '平台处理超时，结果未知', 4001: '请检查业务码', 4002: '请检查是否已开通该服务及应用权限',
  9999: '平台系统或请求异常', 10002: '令牌异常或已过期，请重新获取',
  50000: '平台返回未知响应', 10001: '请检查应用参数', 10005: 'AppKey 已被冻结',
  10017: 'AppKey 不存在', 10030: 'AppKey 与 AppSecret 不匹配', 49999: '获取令牌失败',
}
let cameraVersion = 0
let pending = false

async function post(path, data) {
  try {
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(25000),
    })
    const result = await response.json()
    if (response.ok || result.error) return result
  } catch {}
  return { error: '本地服务未响应，结果未知。请检查启动窗口和网络。' }
}

function show(category, title, message, theme = '', flow = '') {
  $('category').textContent = category
  $('title').textContent = title
  $('title').className = theme
  $('message').textContent = message
  $('flow').hidden = !flow
  $('flow').open = false
  $('flow').querySelector('p').textContent = flow
  $('send').hidden = true
  $('back').hidden = false
  if (!box.open) box.showModal()
  $('back').focus()
}

function notice(text, target) {
  show('操作提示', text, '', 'bad')
  if (target) box.addEventListener('close', () => $(target).focus(), { once: true })
}
$('back').onclick = () => box.close()
box.oncancel = event => { if (pending) event.preventDefault() }
box.onclose = () => {
  $('send').onclick = null
  $('flow').querySelector('p').textContent = ''
}

$('obtain').onclick = async () => {
  const appKey = $('key').value.trim(), appSecret = $('secret').value.trim()
  if (!appKey || !appSecret) return notice('请填写 AppKey 和 AppSecret', !appKey ? 'key' : 'secret')
  $('obtain').disabled = true
  $('token').disabled = true
  $('authStatus').hidden = false
  $('authStatus').className = ''
  $('authStatus').textContent = '正在获取令牌…'
  const result = await post('/token', { appKey, appSecret })
  $('obtain').disabled = false
  $('token').disabled = false
  if ($('authStatus').hidden) return
  if (result.accessToken) {
    $('token').value = result.accessToken
    $('secret').value = $('key').value = ''
    $('keys').open = false
    $('authStatus').className = 'good'
    $('authStatus').textContent = '已填入访问令牌，本次打开期间可重复使用。'
  } else {
    $('authStatus').className = 'bad'
    $('authStatus').textContent = result.error || (messages[result.code] || '获取失败') + '（' + result.code + '）'
  }
}
$('token').oninput = () => { $('authStatus').hidden = true }

function stopCamera() {
  cameraVersion++
  video.srcObject?.getTracks().forEach(track => track.stop())
  video.srcObject = null
  video.hidden = true
  $('capture').disabled = false
}

function resetPhoto() {
  stopCamera()
  ctx.clearRect(0, 0, photo.width, photo.height)
  photo.hidden = $('face').hidden = $('cancel').hidden = true
  $('portrait').removeAttribute('hidden')
  $('capture').hidden = false
  $('capture').textContent = '打开摄像头'
  $('hint').textContent = '使用同一份身份信息，加拍一张正面照。'
}

async function openCamera() {
  resetPhoto()
  if (!navigator.mediaDevices?.getUserMedia) return notice('请用浏览器打开本机服务地址以启用摄像头')
  const version = cameraVersion
  $('cancel').hidden = false
  $('cancel').textContent = '关闭'
  $('capture').disabled = true
  $('capture').textContent = '等待摄像头…'
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false,
    })
    // 权限弹窗尚未关闭时，用户也可能已经取消拍摄。
    if (version !== cameraVersion) return stream.getTracks().forEach(track => track.stop())
    video.srcObject = stream
    stream.getVideoTracks()[0].onended = () => {
      if (version === cameraVersion) {
        resetPhoto()
        notice('摄像头已断开，请重新打开')
      }
    }
    $('portrait').setAttribute('hidden', '')
    video.hidden = false
    await video.play()
    if (version !== cameraVersion) return
    $('hint').textContent = '请正视镜头，保持脸部居中，避免逆光。'
    $('capture').disabled = false
    $('capture').textContent = '拍照'
  } catch (error) {
    if (version !== cameraVersion) return
    resetPhoto()
    notice(error.name === 'NotAllowedError' ? '请在浏览器和系统设置中允许摄像头访问' : '摄像头不可用，请检查连接或关闭占用它的应用')
  }
}

$('capture').onclick = () => {
  if (!video.srcObject) return openCamera()
  const w = video.videoWidth, h = video.videoHeight
  if (!w || !h || video.readyState < 2) return notice('画面尚未就绪，请稍后拍照')
  // 居中裁切，预览镜像只作用于视频，不翻转提交的照片。
  const sw = Math.min(w, h * 3 / 4), sh = sw * 4 / 3
  ctx.drawImage(video, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 270, 360)
  stopCamera()
  photo.hidden = $('face').hidden = false
  $('capture').textContent = '重拍'
  $('cancel').textContent = '删除'
  $('hint').textContent = '摄像头已关闭。请检查正面照，确认后再提交。'
}
$('cancel').onclick = resetPhoto
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (video.srcObject || $('capture').disabled)) resetPhoto()
})

function confirmCheck(withFace) {
  const data = {
    name: $('name').value.trim(), cardno: $('card').value.trim().toUpperCase(),
    bizCode: $('biz').value.trim(), accessToken: $('token').value.trim(),
  }
  if (!data.bizCode) return notice('请填写业务码', 'biz')
  if ($('obtain').disabled) return notice('请等待令牌获取结束')
  if (!data.accessToken || /[;\s]/.test(data.accessToken)) return notice('请填写访问令牌，不能用 Cookie 代替', 'token')
  if (!data.name) return notice('请填写真实姓名', 'name')
  if (!/^\d{17}[0-9X]$/.test(data.cardno)) return notice('请填写 18 位身份证号，末位可以是 X', 'card')
  if (withFace && photo.hidden) return notice('请先拍摄正面照')
  if (!withFace && (video.srcObject || $('capture').disabled)) resetPhoto()
  const label = withFace ? '人像核验' : '身份证二要素核验'
  const fields = withFace ? '姓名、身份证号和这张正面照' : '姓名和身份证号'
  show(label, '确认提交本人资料？', '将' + fields + '发送至萤石开放平台进行核验，可能消耗一次额度。')
  $('send').hidden = false
  $('send').onclick = async () => {
    if (pending) return
    if (withFace) data.photo = photo.toDataURL('image/jpeg', 0.9).split(',')[1]
    pending = true
    $('send').hidden = $('back').hidden = true
    $('title').textContent = '正在核验…'
    $('message').textContent = '请等待平台响应，避免重复提交。'
    const result = await post(withFace ? '/ccp' : '/cc', data)
    pending = false
    const { code, error, similar, resultflow } = result
    const passed = code === '1'
    if (withFace && passed) resetPhoto()
    const title = passed ? '核验一致' : ['0', '-1', '2', '4', '5'].includes(code) ? '核验未通过' : '未取得核验结论'
    const reason = passed ? (withFace ? '身份信息与人像一致' : '姓名与身份证号一致') : (error || messages[code] || '请核对平台返回码')
    const info = [reason, similar && '相似度  ' + similar, code && '返回码  ' + code]
    show(label, title, info.filter(Boolean).join('\n'), passed ? 'good' : 'bad', resultflow)
    $('send').onclick = null
  }
}
$('identity').onclick = () => confirmCheck(false)
$('face').onclick = () => confirmCheck(true)

function clearAll() {
  resetPhoto()
  for (const input of document.querySelectorAll('input')) input.value = ''
  $('authStatus').hidden = true
  $('keys').open = false
  box.close()
}
$('clear').onclick = clearAll
window.addEventListener('pagehide', clearAll)
