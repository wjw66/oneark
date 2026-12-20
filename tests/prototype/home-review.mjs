// 在本地浏览器打开输出文件。每个 iframe 直接使用同一份原型，无服务和业务依赖。
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Script } from 'node:vm'

const html = readFileSync(new URL('../../docs/v2/OneArk-Home.html', import.meta.url), 'utf8')
new Script(html.split('<script>')[1].split('</script>')[0])
const hash = createHash('sha256').update(html).digest('hex')
const output = join(mkdtempSync(join(tmpdir(), 'oneark-review-')), 'review.html')

function review(source) {
  const frame = document.querySelector('iframe')
  const results = document.querySelector('pre')
  const status = document.querySelector('output')
  const sizes = [[2560,1440],[1920,1080],[1440,900],[1220,800],[768,1024],[390,844],[1024,768],[789,760],[320,640]]
  const view = (w,h) => {
    frame.width = w
    frame.height = h
    frame.style.transform = 'scale('+Math.min(1,(innerWidth-16)/w,(innerHeight-60)/h)+')'
    status.textContent = w+' × '+h
  }
  const load = () => new Promise(resolve => {
    frame.onload = () => resolve(frame.contentDocument)
    frame.srcdoc = source
  })
  for (const [w,h] of sizes) {
    const b = document.createElement('button')
    b.textContent = w
    b.onclick = () => {
      results.hidden = true
      view(w,h)
      load()
    }
    document.querySelector('nav').append(b)
  }
  const adaptive = document.createElement('button')
  adaptive.textContent = '跟随窗口'
  adaptive.onclick = () => {
    results.hidden = true
    resizeAdaptive()
    load()
  }
  function resizeAdaptive() {
    view(innerWidth-16,Math.max(320,innerHeight-60))
    status.textContent = '跟随窗口 · '+frame.width+' × '+frame.height
  }
  window.addEventListener('resize', () => {
    if (status.textContent.startsWith('跟随窗口')) resizeAdaptive()
  })
  document.querySelector('nav').prepend(adaptive)
  async function run() {
    const report = []
    const check = (name,pass) => report.push((pass?'✓ ':'失败 ')+name)
    const page = await load()
    const find = sel => page.querySelector(sel)
    const action = (name,root='') => find(root+' [data-a="'+name+'"]')
    const click = (name,root) => {
      const b = action(name,root)
      b.focus()
      b.click()
    }
    const focused = name => page.activeElement.dataset.a===name
    const close = () => click('close','#modal')
    const back = async () => {
      if (frame.contentWindow.history.state?.oneArkPage) await browserStep('back',()=>click('back','#workspace'))
      else click('back','#workspace')
    }
    const browserStep = (direction,trigger) => new Promise((resolve,reject)=>{
      const window = frame.contentWindow
      if (direction==='back'&&!window.history.state?.oneArkPage) {
        reject(new Error('当前页没有可回退的样稿历史项'))
        return
      }
      const done = () => {
        clearTimeout(timeout)
        resolve()
      }
      const timeout = setTimeout(()=>{
        window.removeEventListener('popstate',done)
        reject(new Error('浏览器'+direction+'未触发 popstate'))
      },1500)
      window.addEventListener('popstate',done,{once:true})
      if(trigger) trigger()
      else window.history[direction]()
    })
    const workspace = () => find('#workspace[open]')
    const prompt = () => find('#modal[open]')
    const input = (sel,value) => {
      const field = find(sel)
      field.value = value
      field.dispatchEvent(new Event('input',{bubbles:true}))
    }
    const unload = () => !frame.contentWindow.dispatchEvent(new Event('beforeunload',{cancelable:true}))
    try {
      await page.fonts.ready
      for(const [w,h] of sizes) {
        view(w,h)
        const rect = sel => find(sel).getBoundingClientRect()
        const visible = sel => rect(sel).width>0 && rect(sel).top<h
        const file = rect('#filelist .file')
        const gap=rect('#filelist .file-row').right-rect('#filelist time').right
        check(w+' 文件日期右侧留白',gap>=5.9 && gap<=16.1)
        check(w+' 无横滚，首屏有示例标识、快记、搜索、晨报和待办',
          page.documentElement.scrollWidth<=w && ['header .pill','#quickBtn','#searchBtn','.banner','.actions'].every(visible))
        if(w>=1440) check(w+' 工作区延展到右侧边距',
          Math.abs(rect('main').right-page.documentElement.clientWidth)<2 &&
          Math.abs(rect('.grid').right-rect('header').right)<2)
        if(w>=1220) check(w+' 文件首行完整，主栏宽于行动栏，审查入口可见',
          file.bottom<=h && rect('.library').width>rect('.actions').width && visible('.confirm'))
        if(w>=390) check(w+' 首条文件完整可见',file.bottom<=h)
        if(w<=788) check(w+' 文件先于 AI 成果',rect('.library').bottom<=rect('.output').top)
        if(w<=788) check(w+' 单栏布局',rect('.library').top>=rect('.actions').bottom && visible('#hamb'))
      }
      view(1440,900)
      const css = node => frame.contentWindow.getComputedStyle(node)
      const plainField = node => {
        const style=css(node)
        return style.backgroundColor==='rgb(255, 255, 255)' && style.borderTopColor===style.color
      }
      // 在离线回归页临时替换伪类，逐项对照浏览器计算样式，不依赖指针所在位置。
      const style=find('style')
      const original=style.textContent
      const hoverStyle=original.replaceAll('(hover:hover) and (pointer:fine)','(min-width:0px)')
        .replaceAll(':hover','.test-hover')
      const settle=()=>page.getAnimations().forEach(animation=>animation.finish())
      const hit=(node,x=.5,y=.5)=>{
        const rect=node.getBoundingClientRect()
        return page.elementFromPoint(rect.left+x*rect.width,rect.top+y*rect.height)?.closest('button')?.dataset.a
      }
      check('湖景与卡片仅入场一次，无无限循环',
        ['.sail','.ripples','.output','.library','.actions','.confirm'].every(sel=>
          css(find(sel)).animationIterationCount==='1' && css(find(sel)).animationName!=='none'))
      settle()
      const win=frame.contentWindow
      const clearBackdrop=()=>{
        const style=win.getComputedStyle(find('#modal'),'::backdrop')
        return style.backgroundColor==='rgba(0, 0, 0, 0)' && style.backdropFilter==='none'
      }
      const layout=()=>['header','.library','.actions'].map(sel=>{
        const {x,y,width}=find(sel).getBoundingClientRect()
        return [x,y,width]
      }).flat().concat(win.scrollY)
      for(const [w,h] of [[1440,900],[2560,1440],[390,844]]) {
        view(w,h)
        settle()
        const before=layout()
        click('quick')
        const during=layout()
        const startClear=clearBackdrop()
        const cardTop=prompt().getBoundingClientRect().top
        settle()
        check(w+' 快记打开全程背景不变色',startClear && clearBackdrop())
        const shift=prompt().getBoundingClientRect().top-cardTop
        close()
        const after=layout()
        const drift=Math.max(...before.map((v,i)=>Math.max(Math.abs(during[i]-v),Math.abs(after[i]-v))))
        check(w+' 快记开关时背景最大偏移 '+drift+'px',drift===0)
        check(w+' 弹窗入场纵向偏移 '+shift+'px',shift===0)
      }
      view(1440,900)
      win.scrollTo(0,80)
      const scrolled=layout()
      click('newTask','.actions')
      settle()
      const withForm=layout()
      prompt().dispatchEvent(new win.Event('cancel',{cancelable:true}))
      const closed=layout()
      check('滚动后添加待办再取消，页面坐标和滚动位置保持不变',
        scrolled.at(-1)>0 && scrolled.every((v,i)=>v===withForm[i] && v===closed[i]))
      win.scrollTo(0,0)
      check('晨报插画与历史入口可分别点击',hit(find('.banner'),.9)==='brief' && hit(find('.history'))==='history')
      check('文件时间区域也能点击阅读',hit(find('.file-row time'))==='doc0')
      check('待办勾选和标题可独立点击',hit(find('.check'))==='tick0' && hit(find('.task b'))==='task0')
      try {
        style.textContent=hoverStyle
        settle()
        for (const selector of ['nav button','.arte','.folder','.file-row','.task','.proposal','#quickBtn','.search','.tabs button','.link']) {
          const node=find(selector)
          const snapshot=()=>{
            const c=css(node)
            return [c.color,c.backgroundColor,c.boxShadow].join('/')
          }
          const before=snapshot(),box=node.getBoundingClientRect()
          node.classList.add('test-hover')
          settle()
          if (selector==='.link'||selector==='.tabs button') {
            check(selector+' 文本悬停没有底色或阴影',css(node).backgroundColor==='rgba(0, 0, 0, 0)' && css(node).boxShadow==='none')
          }
          const changed=before!==snapshot()
          const after=node.getBoundingClientRect()
          node.classList.remove('test-hover')
          settle()
          check(selector+' 悬停可辨，位置稳定，移出还原',
            changed && box.x===after.x && box.y===after.y && snapshot()===before)
        }
        const targets=[action('brief'),action('folder0'),action('review0')]
        const icons=['.sail','.ripples','.folder-front','.proposal i:last-child']
        targets.forEach(node=>node.classList.add('test-hover'))
        settle()
        check('帆船、水纹、文件夹和审查箭头响应鼠标',icons.every(sel=>css(find(sel)).transform!=='none'))
        style.textContent=hoverStyle.replaceAll('(prefers-reduced-motion:no-preference)','(max-width:0px)')
        settle()
        check('模拟减少动态时禁用入场、悬停位移和进度过渡',
          icons.every(sel=>css(find(sel)).transform==='none') && css(find('.sail')).animationName==='none' &&
          css(find('#progress')).transitionDuration==='0s' && css(find('.library')).animationName==='none')
        targets.forEach(node=>node.classList.remove('test-hover'))
      } finally {
        style.textContent=original
        settle()
      }
      const appearance = node => {
        const style=css(node)
        return [style.backgroundColor,style.borderColor,style.color,style.fontWeight,style.boxShadow].join('/')
      }
      const currentNav=find('nav [aria-current=page]')
      const originalFolder=appearance(action('folder0'))
      click('folder0')
      check('分类仍可选，侧栏和分类没有自定义高亮',
        appearance(currentNav)===appearance(action('allTasks','nav')) &&
        action('folder0').getAttribute('aria-pressed')==='true' && appearance(action('folder0'))===originalFolder)
      const feedback = node => node?.getAnimations().some(animation=>animation.id==='oneark-feedback')
      check('初次入场结束后晨报无常驻动效',find('.banner').getAnimations({subtree:true}).length===0)
      const matchMedia=frame.contentWindow.matchMedia
      try {
        frame.contentWindow.matchMedia=query=>query==='(prefers-reduced-motion: reduce)'
          ? {matches:true} : matchMedia.call(frame.contentWindow,query)
        click('filter1')
        check('偏好减少动态时，筛选即时更新且无动画',
          focused('filter1') && !feedback(find('#filelist')))
      } finally {
        frame.contentWindow.matchMedia=matchMedia
      }
      click('filter0')
      check('主动筛选仅让结果区产生短反馈',
        feedback(find('#filelist')) && !feedback(find('.folders')) && !feedback(find('.banner')))
      click('folder0')
      click('expandFiles')
      check('展开后可见全部 8 项并定位新增首行',page.querySelectorAll('#filelist .file').length===8 && focused('doc5'))
      click('expandFiles')
      check('收起后返回展开按钮',page.querySelectorAll('#filelist .file').length===5 && focused('expandFiles'))
      click('brief')
      check('今日晨报',find('#pageTitle').textContent.includes('13 日'))
      check('主动打开页面时仅内容区轻入场',feedback(find('.workspace-body')) && !feedback(workspace()))
      click('history','dialog')
      click('past','dialog')
      check('历史晨报',find('#pageTitle').textContent.includes('12 日'))
      await browserStep('back')
      check('浏览器后退回历史晨报',focused('past'))
      await browserStep('forward')
      check('浏览器前进回上一份晨报',find('#pageTitle').textContent.includes('12 日'))
      await back()
      check('历史晨报回到上一层',focused('past'))
      await back()
      await back()
      check('返回晨报入口',focused('brief'))
      click('fixed0','.output')
      check('成果直接进入专注阅读',workspace()?.classList.contains('reader') &&
        find('#pageTitle').textContent.includes('需求访谈') && find('#workspace article').innerText.includes('文件空间') && !prompt())
      check('文档阅读页没有返回首页或标未读按钮',!action('back','#workspace') && !action('unread0','#workspace'))
      await browserStep('back')
      check('从成果使用浏览器后退回原入口',focused('fixed0') && !workspace())
      await browserStep('forward')
      check('浏览器前进恢复阅读',find('#pageTitle')?.textContent.includes('需求访谈'))
      await browserStep('back')
      click('folder0')
      check('长期领域 3 项，焦点保留',page.querySelectorAll('#filelist .file').length===3 && focused('folder0'))
      click('filter2')
      check('只看未读 2，焦点保留',find('#filelist').children.length===2 && focused('filter2'))
      frame.contentWindow.scrollTo(0,90)
      const homeScroll=frame.contentWindow.scrollY
      click('doc1','#filelist')
      check('已读从未读列表移出',find('#filelist').children.length===1)
      check('文件单击显示示例正文',workspace()?.classList.contains('reader') && find('#workspace article').innerText.includes('上下文范围'))
      await browserStep('back')
      const restoredTop=frame.contentWindow.scrollY
      check('阅读后保留首页滚动位置 '+homeScroll+' → '+restoredTop,homeScroll>0 && Math.abs(restoredTop-homeScroll)<2)
      check('浏览器后退保留目录、未读筛选和邻近焦点',
        (focused('doc2')||focused('filter2')) && find('#folders .active')?.dataset.a==='folder0' && find('#tabs .active')?.dataset.a==='filter2')
      check('只看未读时返回可撤销已读',!!action('unread1','#notice') && !find('#notice').hidden)
      click('unread1','#notice')
      check('撤销后找回原行',focused('doc1') && find('#filelist').children.length===2)
      click('doc1','#filelist')
      await browserStep('back',()=>workspace().dispatchEvent(new Event('cancel',{cancelable:true})))
      check('Esc 与后退一致',!workspace() && find('#filelist').children.length===1)
      click('filter0')
      check('已读文件行提供独立的标未读按钮',action('unread1','#filelist')?.closest('.file-row').contains(action('doc1','#filelist')))
      click('unread1','#filelist')
      check('文件列表标为未读并保持焦点',focused('doc1') && action('doc1','#filelist').classList.contains('unread') && !workspace())
      click('filter2')
      click('folder3')
      check('空分类',find('#filelist .empty'))
      check('筛选范围与空结果可理解',/归档 · 只看未读 · 0 项/.test(find('#scope').textContent))
      click('resetFiles')
      check('重置回默认文件和焦点',focused('filter0') && find('#filelist').children.length===5 && !find('#scope').textContent)
      click('folder3')
      click('filter2')
      click('files','.library')
      check('全部文件独立页面',workspace() && !prompt() && page.querySelectorAll('#workspace .file').length===8)
      click('doc0','#workspace')
      await browserStep('back')
      check('浏览器后退回到原文件列表',focused('doc0') && find('#pageTitle').textContent==='全部文件')
      check('已读行操作按钮未被整行点击区域遮挡',hit(action('unread0','#workspace'))==='unread0')
      click('unread0','#workspace')
      check('反馈提示在当前整页之内',workspace().contains(find('#notice')) && !find('#notice').hidden)
      check('全部文件内标未读后仍在原列表',focused('doc0') && action('doc0','#workspace').classList.contains('unread') && workspace())
      await back()
      const bar=find('#progress')
      const oldProgress=css(bar).transform
      click('tick0','#tasks')
      check('完成待办与焦点',find('#left').textContent==='5' && focused('tick0'))
      check('绘制勾号时列表保持稳定',feedback(action('tick0','#tasks').querySelector('path')) && !feedback(find('#tasks')))
      check('复用进度条并平滑更新',bar===find('#progress') && bar.getAnimations().some(a=>a.transitionProperty==='transform'))
      settle()
      check('完成率实际变化',css(bar).transform!==oldProgress && find('#completion').textContent==='已完成 2 / 7')
      check('标签和复选框保留操作状态，去掉选中高亮',
        appearance(action('filter2'))===appearance(action('filter0')) &&
        appearance(action('tick0','#tasks'))===appearance(action('tick1','#tasks')) &&
        action('tick0','#tasks').getAttribute('aria-checked')==='true' &&
        action('tick0','#tasks').querySelector('svg'))
      click('allTasks','.actions')
      check('全部待办占满视口',workspace() && !prompt() && workspace().getBoundingClientRect().width===1440)
      click('tick0','#workspace')
      check('全部待办撤销后仍在原行',find('#left').textContent==='6' && focused('tick0') && workspace())
      await back()
      click('review0','#proposals')
      check('变更前后与依据',prompt()?.classList.contains('comparison') && /原内容/.test(prompt().innerText)&&/建议/.test(prompt().innerText)&&/依据/.test(prompt().innerText))
      close()
      check('暂缓未扣数',find('#reviewCount').textContent==='3')
      click('review0','#proposals')
      click('yes0','dialog')
      check('采纳后回列表',find('#reviewCount').textContent==='2' && focused('review0'))
      click('review0','#proposals')
      click('no0','dialog')
      check('拒绝后数量',find('#reviewCount').textContent==='1')
      const drafts = { quick:'快记 <&> T03', newTask:'待办 T03', question:'回顾 T03' }
      for(const [name,text] of Object.entries(drafts)) {
        click(name,'main')
        check(name+' 初始空白且聚焦',find('#draft').value==='' && page.activeElement===find('#draft'))
        input('#draft',text)
        close()
        check(name+' 关闭后说明草稿去向',find('#notice').textContent.includes('草稿暂留本页'))
        check(name+' 返回焦点及离开保护',focused(name) && unload())
      }
      for(const [name,text] of Object.entries(drafts)) {
        click(name,'main')
        check(name+' 草稿恢复',find('#draft').value===text)
        find('#compose button[type=submit]').click()
        check(name+' 保存提示轻入场',feedback(find('#notice')))
        if (name==='newTask') check('新待办单独入场',feedback(find('#tasks .task')) && !feedback(find('#tasks')))
        if (name==='quick') {
          click('doc0','#notice')
          check('快记确认后直达原文',find('article').textContent===text)
          await browserStep('back')
        }
        if (name==='question') check('保存回顾后卡片显示原文',find('#answer').textContent===text && !find('#answer').hidden)
        check(name+' 保存后按剩余草稿提示',unload()===(name!=='question'))
      }
      check('快记后保留原筛选',find('#folders .active')?.dataset.a==='folder3' && find('#tabs .active')?.dataset.a==='filter2')
      check('首页收件箱计数更新',find('#inboxBtn').textContent==='收件箱 1')
      click('inbox','.library')
      check('可在收件箱找到刚保存的记录',find('#workspace .file').innerText.includes('快记 <&> T03'))
      click('doc0','#workspace')
      check('快记正文原样显示',find('#workspace article').textContent==='快记 <&> T03')
      await browserStep('back')
      await back()
      const key=(target,key,options={})=>target.dispatchEvent(new win.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}))
      const previousHistory=win.history.length
      const beforeSearch=layout()
      click('search')
      const lookup=()=>find('#lookup:not([hidden])')
      check('搜索就地展开，不跳页、不更改历史或挤动布局',
        lookup() && !workspace() && !prompt() && win.history.length===previousHistory &&
        beforeSearch.every((v,i)=>layout()[i]===v) && page.activeElement===find('#query'))
      check('搜索输入框白底、边线与文字同色',plainField(find('#query')))
      input('#query','T03')
      check('快记与待办可检索',page.querySelectorAll('#hits .entry,#hits .file').length===2)
      key(find('#query'),'ArrowDown')
      check('方向键定位搜索结果',focused('doc0'))
      key(page.activeElement,'ArrowUp')
      check('方向键返回输入框',page.activeElement===find('#query'))
      click('doc0','#hits')
      check('阅读时收起搜索',!lookup() && workspace()?.classList.contains('reader'))
      await browserStep('back')
      check('返回后保留搜索词及原行',find('#query').value==='T03' && focused('doc0'))
      input('#query','绝无此条T03')
      check('搜索无结果',find('#hits .empty'))
      click('clearQuery','#lookup')
      check('搜索一键清空并继续输入',!find('#query').value && page.activeElement===find('#query') && find('#hits .file'))
      input('#query','<&>')
      check('特殊字符安全匹配',find('#hits mark')?.textContent==='<&>')
      input('#query','下一次检索')
      check('正文命中给出上下文',find('#hits .file small mark')?.textContent==='下一次检索')
      key(find('#query'),'Enter')
      check('回车打开首条搜索结果',find('#workspace article')?.textContent.includes('下一次检索'))
      await browserStep('back')
      check('回退搜索结果保留关键词和原行',find('#query').value==='下一次检索' && focused('doc2'))
      key(page.activeElement,'Escape')
      check('Esc 收起搜索并返回搜索入口',!lookup() && !workspace() && focused('search'))
      key(page.body,'k',{metaKey:true})
      check('快捷键也就地展开',!!lookup() && page.activeElement===find('#query') && !workspace())
      find('.banner').dispatchEvent(new win.PointerEvent('pointerdown',{bubbles:true}))
      check('点击外部收起搜索',!lookup())
      click('quick')
      input('#draft','   ')
      find('#compose button[type=submit]').click()
      check('空白提交不关闭且说明原因',prompt() && find('#draft').validationMessage)
      input('#draft','')
      close()
      click('question')
      input('#draft','')
      close()
      check('清除已保存回顾也保护',unload())
      click('question')
      input('#draft',drafts.question)
      close()
      check('回到原文后解除保护',!unload())
      click('allTasks','.actions')
      click('newTask','#workspace')
      check('弹窗轻入场，标题输入立即可用',feedback(prompt()) && page.activeElement===find('#draft'))
      check('列表打开新建待办，聚焦标题',page.activeElement===find('#draft') && find('#draft').value==='')
      check('标题、日期和备注输入框白底、边线与文字同色',
        ['#draft','#taskDue','#taskDescription'].every(selector=>plainField(find(selector))))
      check('添加待办使用三个字段和两个按钮',
        find('#taskDue')?.type==='date' && find('#taskDescription')?.tagName==='TEXTAREA' &&
        [...prompt().querySelectorAll('button')].map(button=>button.textContent).join('/')==='关闭/确认')
      input('#taskDue','2026-12-15')
      input('#taskDescription','保留这段备注')
      close()
      click('newTask','#workspace')
      check('可恢复只填了截止日期和备注的草稿',find('#taskDue').value==='2026-12-15' && find('#taskDescription').value==='保留这段备注')
      const todayCount=find('#left').textContent
      input('#draft','确认原型')
      find('#compose button[type=submit]').click()
      check('确认后保留完整待办页并显示日期',!prompt() && workspace() && /确认原型[\s\S]*2026-12-15/.test(find('#workspace .task').textContent))
      click('task0','#workspace')
      check('待办详情显示备注',prompt().textContent.includes('保留这段备注'))
      close()
      check('未来待办不进入今日计数及列表',find('#left').textContent===todayCount && !action('task0','#tasks'))
      click('mode1','#workspace')
      check('仅显示待完成',!find('#taskList .done') && action('task0','#taskList'))
      click('tick0','#taskList')
      check('勾选从结果移除并可撤销',!action('task0','#taskList') && action('tick0','#notice'))
      click('tick0','#notice')
      check('撤销回到待办行',focused('tick0') && action('task0','#taskList'))
      click('mode2','#workspace')
      check('仅显示已完成',!find('#taskList .task:not(.done)') && find('#taskList .done'))
      await back()
      click('search')
      input('#query','这段备注')
      check('备注命中展示上下文',find('#hits .entry mark')?.textContent==='这段备注')
      click('task0','#hits')
      click('tick0','#modal')
      check('从搜索操作待办后更新状态',focused('task0') && find('#hits').textContent.includes('已完成'))
      key(page.activeElement,'Escape')
      view(390,844)
      click('search')
      const panel=lookup().getBoundingClientRect()
      check('窄屏搜索保留边距与页面上下文',panel.left>=10 && panel.right<=380 && panel.bottom<=834 && !workspace())
      key(find('#query'),'Escape')
      click('files','.library')
      key(page.activeElement,'k',{ctrlKey:true})
      check('在全部文件上方搜索',lookup() && find('#pageTitle').textContent==='全部文件')
      input('#query','下一次检索')
      key(find('#query'),'Enter')
      await browserStep('back')
      check('从正文返回底层列表上的搜索',lookup() && focused('doc2') && find('#query').value==='下一次检索' && find('#pageTitle').textContent==='全部文件')
      click('unread2','#hits')
      check('搜索结果标为未读后原列表同步',find('#workspace .workspace-body [data-a="doc2"]').classList.contains('unread') &&
        action('doc2','#hits').classList.contains('unread') && focused('doc2'))
      key(page.activeElement,'Escape')
      check('收起搜索仍在全部文件',!lookup() && find('#pageTitle').textContent==='全部文件')
      await back()
      click('newTask','main')
      input('#draft','a'.repeat(120))
      input('#taskDue','2026-12-12')
      find('#compose button[type=submit]').click()
      check('逾期待办显示提醒，长标题不横滚',find('#tasks .urgent')?.textContent.includes('逾期') && page.documentElement.scrollWidth<=390)
      click('newTask','main')
      input('#draft','明天安排')
      input('#taskDue','2026-12-14')
      find('#compose button[type=submit]').click()
      click('allTasks','#notice')
      check('未来待办可直达全部待办',find('#workspace .task').textContent.includes('明天安排') && workspace().scrollWidth<=390)
      await back()
      view(390,520)
      click('files','.library')
      settle()
      const readButton=find('#workspace .file-unread')
      check('窄屏无须悬停即可标为未读',css(readButton).opacity==='1')
      const barBox=find('.workspace-bar').getBoundingClientRect()
      const readBox=readButton.getBoundingClientRect()
      workspace().scrollTop=readBox.top+readBox.height/2-barBox.height/2
      const underPointer=page.elementFromPoint(readBox.left+readBox.width/2,barBox.height/2)
      check('长列表滚动时行操作留在工具栏下层',!!underPointer?.closest('.workspace-bar'))
      workspace().scrollTop=150
      const oldScroll=workspace().scrollTop
      click('doc6','#workspace')
      await browserStep('back')
      check('窄屏返回文件页恢复滚动与焦点',oldScroll>0 && Math.abs(workspace().scrollTop-oldScroll)<2 && focused('doc6'))
      await back()
      view(768,1024)
      click('menu')
      check('窄屏菜单键盘可达',find('aside').contains(page.activeElement))
      check('移除湖景开关，保留晨报插画',!action('scene') && find('.banner>svg').getBoundingClientRect().width>0)
      click('inbox','aside')
      await back()
      check('从窄屏导航进入页面后返回导航按钮',focused('menu'))
      const browserHistory=frame.contentWindow.history
      const pushState=browserHistory.pushState
      browserHistory.pushState=()=>{throw new Error('预览宿主不支持写入历史')}
      try {
        click('files','.library')
        click('doc0','#workspace')
        check('历史受限时仍可打开正文',workspace()?.classList.contains('reader'))
        workspace().dispatchEvent(new Event('cancel',{cancelable:true}))
        check('历史受限时 Esc 回原列表',find('#pageTitle')?.textContent==='全部文件' && focused('doc0'))
        await back()
      } finally {
        browserHistory.pushState=pushState
      }
    } catch(e) {
      report.push('失败 '+e.message+' '+e.stack)
    }
    const failures = report.filter(line=>line.startsWith('失败'))
    results.textContent = [report.length+' 项，失败 '+failures.length, ...failures, ...report.filter(line=>line.startsWith('✓'))].join('\n')
    results.hidden = false
    resizeAdaptive()
    await load()
  }
  document.querySelector('#test').onclick = run
  resizeAdaptive()
  load()
}

writeFileSync(output,`<!doctype html><meta charset="utf-8"><title>OneArk · T04 · ${hash.slice(0,12)}</title>
<style>body{margin:8px;background:#ddd;font:14px system-ui}nav{display:inline}button{margin:2px;padding:4px 9px}iframe{display:block;transform-origin:top left;border:0;margin-top:6px}pre{background:white;padding:12px;white-space:pre-wrap}</style>
<nav></nav> <button id="test">运行回归</button> <output></output> · ${hash.slice(0,12)}
<pre hidden></pre><iframe title="首页"></iframe>
<script>(${review})(${JSON.stringify(html).replaceAll('<','\\u003c')})</script>`)
console.log(hash,output)
