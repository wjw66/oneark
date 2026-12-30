const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  http = require('node:http'),
  path = require('node:path');
const assert = require('node:assert/strict');
const home = process.env.ONEARK_HOME;
assert.ok(home, 'Launch through workbench-runner.cjs');
app.setPath('userData', path.join(home, 'electron'));
const { WorkspaceStore } = require('../../dist/core/workspace/store');
const { readFavorites } = require('../../dist/core/modules/favorites/store');
const { registerIpcHandlers } = require('../../dist/desktop/ipc');
const { getDefaultConfig } = require('../../dist/desktop/config');
const { registerPreviewScheme, registerPreviewProtocol } = require('../../dist/desktop/preview-protocol');
const { attachHostWebviewGuards } = require('../../dist/desktop/webview-security');
const { createAppWindowIcon, createTrayNativeIcon } = require('../../dist/desktop/app-icon');
const { createTrayIcon } = require('../../dist/desktop/menu-tray');
registerPreviewScheme();
const store = new WorkspaceStore();
const vault = path.join(home, '收藏测试库');
fs.mkdirSync(vault);
const checklist = fs.readFileSync(path.join(__dirname, 'reader-checklist.md'), 'utf8');
const basics = fs.readFileSync(path.join(__dirname, 'reader-basics.md'), 'utf8');
const technicalSample = fs.readFileSync(path.join(__dirname, 'technical-reader.md'), 'utf8');
const markdown = [
  checklist, basics, '## 大纲测试', '### 可展开小节', '#### 深层小节', 'reader-check-482', technicalSample,
].join('\n\n');
const expectedChecks = [...markdown.matchAll(/^\s*(?:[-*+] |\d+\. )\[[ xX]\]/gm)].length;
fs.writeFileSync(path.join(vault, 'reference.md'), markdown);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let phase = 'starting Electron';
const watchdog = setTimeout(() => {
  console.error('Window smoke timed out during ' + phase);
  app.exit(1);
}, 50_000);
async function verify() {
  const localWebServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/popup') {
      res.end('<!doctype html><title>OneArk Popup Tab</title><h1>Popup Loaded</h1>');
      return;
    }
    res.end('<!doctype html><title>OneArk Web Tab Ready</title><h1>Local Article</h1><a id="popup-link" href="/popup" target="_blank">Open Popup</a>');
  });
  await new Promise((resolve) => localWebServer.listen(0, '127.0.0.1', resolve));
  const webPort = localWebServer.address().port;
  const localArticleUrl = `http://127.0.0.1:${webPort}/article`;

  fs.writeFileSync(
    path.join(vault, 'linked-note.md'),
    `# 关联笔记\n\n正文前段\n\n## 目标锚点\n\n锚点命中-771 · [打开内置网页](${localArticleUrl}) · [缺失死链](./ghost-missing.pdf)\n`,
  );
  fs.writeFileSync(
    path.join(vault, 'report.html'),
    `<!doctype html><html><head><meta charset="utf-8"><title>沙箱报告</title></head><body><h1>HTML 报告</h1><a id="html-to-md" href="./linked-note.md#目标锚点">跳到关联笔记</a> <a id="html-to-web" href="${localArticleUrl}" target="_blank">跳到网页</a></body></html>`,
  );
  fs.writeFileSync(
    path.join(vault, 'sample-range.pdf'),
    '%PDF-1.4\n%OneArk-Range-Smoke-Payload-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ\n%%EOF\n',
  );
  fs.appendFileSync(
    path.join(vault, 'reference.md'),
    `\n\n[打开HTML报告](./report.html) · [失效链接](./not-here.html)\n`,
  );

  phase = 'mounting the synthetic vault';
  store.open(vault);
  const pdfAssetId = store.getWorkbenchSnapshot(false).docs.find((d) => d.relPath === 'sample-range.pdf')?.assetId;
  assert.ok(pdfAssetId, 'Expected sample-range.pdf to be indexed');
  registerPreviewProtocol(store);
  let smokeConfig = getDefaultConfig(home, 'win32');
  const resolvedCloseEvents = [];
  registerIpcHandlers({
    store,
    getConfig: () => smokeConfig,
    getActiveBuildId: () => 'isolated',
    getWorkspaceError: () => null,
    getAppVersion: () => 'test',
    markUiReady: () => {},
    updatePreferences: (patch) => {
      smokeConfig = {
        ...smokeConfig,
        ...patch,
        ...(patch.closeBehavior
          ? { closeToTray: patch.closeBehavior !== 'quit' }
          : typeof patch.closeToTray === 'boolean'
            ? { closeBehavior: patch.closeToTray ? 'tray' : 'quit' }
            : {}),
      };
      return smokeConfig;
    },
    resolveWindowClose: (action, remember) => {
      resolvedCloseEvents.push({ action, remember });
      if (remember && (action === 'tray' || action === 'quit')) {
        smokeConfig = {
          ...smokeConfig,
          closeBehavior: action,
          closeToTray: action === 'tray',
        };
      }
      return smokeConfig;
    },
  });

  // Verify raster PNG tray & window NativeImage icons are non-empty across Windows and macOS
  assert.equal(createTrayIcon().isEmpty(), false, 'Current platform tray icon must not be empty');
  assert.equal(createTrayNativeIcon('win32').isEmpty(), false, 'Windows tray icon must not be empty');
  assert.equal(createTrayNativeIcon('darwin').isEmpty(), false, 'macOS tray icon must not be empty');
  assert.equal(createAppWindowIcon().isEmpty(), false, 'App window icon must not be empty');
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: {
      preload: path.resolve(__dirname, '../../dist/desktop/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });
  attachHostWebviewGuards(win.webContents);
  const errors = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') {
      errors.push(message);
      console.error(message);
    }
  });
  win.webContents.debugger.attach('1.3');
  const run = (code) => win.webContents.executeJavaScript(code);
  const wait = async (expr) => {
    for (let i = 0; i < 60; i++) {
      if (await run('Boolean(' + expr + ')')) return;
      await delay(70);
    }
    throw Error('Timeout ' + expr + ' ' + (await run('document.body.innerText.slice(-200)')));
  };
  const viewport = async (width, height) => {
    await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false,
    });
    await wait('window.innerWidth === ' + width);
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  };
  const click = async (selector) => {
    const expr = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await wait(expr);
    await run(expr + '.click()');
    await delay(80);
  };
  const verifyChecklist = async (selector) => {
    await wait('document.querySelector(' + JSON.stringify(selector + ' li input[type=checkbox]') + ')');
    const results = await run(`(() => {
      const root = document.querySelector(${JSON.stringify(selector)});
      return Array.from(root.querySelectorAll('li input[type=checkbox]'), input => {
        const rect = input.getBoundingClientRect();
        const parent = input.parentElement;
        const line = parseFloat(getComputedStyle(parent).lineHeight);
        const range = document.createRange();
        range.selectNodeContents(parent);
        range.setStartAfter(input);
        const first = Array.from(range.getClientRects()).find(r => r.width > 0 && r.height > 0);
        return !!first && input.disabled && rect.width > 0 && rect.width < line &&
          rect.right < first.left && Math.abs(rect.top + rect.height/2 - first.top - first.height/2) < 4;
      });
    })()`);
    assert.equal(results.length, expectedChecks);
    assert.ok(results.every(Boolean), 'Checklist markers must precede the first text line: ' + selector);
  };
  const verifyNarrowReader = async (selector) => {
    await viewport(390, 844);
    await verifyChecklist(selector);
    const layout = await run(`(() => {
      const root = document.querySelector(${JSON.stringify(selector)});
      const table = root.querySelector('.md-table-wrap');
      const image = root.querySelector('img.md-zoomable-img');
      return {
        viewportWidth: innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        proseWidth: root.clientWidth,
        proseScrollWidth: root.scrollWidth,
        tableScrolls: table.scrollWidth > table.clientWidth && table.tabIndex === 0,
        inlineIcon: getComputedStyle(image).display === 'inline',
      };
    })()`);
    assert.ok(layout.pageWidth <= layout.viewportWidth && layout.proseScrollWidth <= layout.proseWidth + 1 &&
      layout.tableScrolls && layout.inlineIcon, selector + ' ' + JSON.stringify(layout));
    if (selector.startsWith('.reader-paper')) {
      assert.ok(await run(`(() => {
        const actions = document.querySelector('.focus-chrome .workspace-actions');
        return actions.scrollWidth <= actions.clientWidth + 1 && [...actions.querySelectorAll('button')]
          .filter(button => button.getClientRects().length)
          .every(button => {
            const rect = button.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth;
          });
      })()`), 'Reader actions must fit the narrow window without horizontal scrolling');
      assert.equal(await run("getComputedStyle(document.querySelector('.reader-toc')).display"), 'none');
      await click('.workspace .reading-compact');
      await wait("document.querySelector('.reading-outline:popover-open [aria-label=\"折叠 大纲测试\"]')");
      assert.equal(await run("document.querySelector('.reading-outline:popover-open [aria-label=\"展开 可展开小节\"]').getAttribute('aria-expanded')"), 'false');
      await run("document.querySelector('.reading-outline:popover-open').hidePopover()");
      await click('.workspace .chrome-hide-btn');
      await wait("document.querySelector('.focus-chrome').inert && document.activeElement.classList.contains('focus-chrome-reveal-zone')");
      await click('.focus-chrome-reveal-zone');
      await wait("!document.querySelector('.focus-chrome').inert && document.activeElement.classList.contains('chrome-hide-btn')");
    }
    await viewport(1440, 900);
  };
  const submit = async (text) => {
    await wait("document.querySelector('dialog[open] #draft')");
    await run(
      "(()=>{const el=document.querySelector('#draft');el.value=" +
        JSON.stringify(text) +
        ";el.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#compose').requestSubmit()})()",
    );
    await wait("!document.querySelector('dialog[open]')");
  };
  phase = 'loading the workbench';
  await win.loadFile(path.resolve(__dirname, '../../dist/renderer/index.html'));
  await viewport(1440, 900);
  phase = 'rendering the reader and diagrams';
  await run(`Array.from(document.querySelectorAll('#filelist .file')).find(el => el.innerText.includes('reference'))?.click()`);
  await wait("document.body.innerText.includes('reader-check-482')");
  await wait("document.querySelector('.workspace .favorite-toggle:enabled')");
  await click('.workspace .favorite-toggle');
  await wait("document.querySelector('.workspace .favorite-toggle[aria-pressed=true]')");
  await wait("document.querySelectorAll('.md-mermaid-canvas > svg').length === 5 && document.querySelectorAll('.md-mermaid.failed').length === 1");
  for (const tone of ['mist', 'ink', 'pine']) {
    await click(`.reader-paper [data-tone-choice="${tone}"]`);
    await wait(`document.querySelectorAll('.md-mermaid-canvas[data-mermaid-done="${tone}"] > svg').length === 5`);
  }
  const outlineGeometry = () => run(`(() => {
    const area = document.querySelector('.workspace');
    const areaRect = area.getBoundingClientRect();
    const paper = area.querySelector('.reader-paper').getBoundingClientRect();
    const outline = area.querySelector('.reader-toc')?.getBoundingClientRect();
    const canvasRight = outline ? outline.left : area.clientWidth + areaRect.left;
    return {
      width: paper.width,
      canvasWidth: canvasRight - areaRect.left,
      offset: (paper.left + paper.right) / 2 - (areaRect.left + canvasRight) / 2,
      gap: outline ? outline.left - paper.right : null,
      tocWidth: outline ? outline.width : 0,
    };
  })()`);
  const docked = await outlineGeometry();
  assert.ok(Math.abs(docked.offset) < 1 && docked.gap >= 0 && docked.width >= 1080, JSON.stringify(docked));
  await viewport(1920, 1080);
  const docked1080p = await outlineGeometry();
  assert.ok(
    Math.abs(docked1080p.offset) < 1 && docked1080p.gap >= 0 && docked1080p.width >= 1500,
    'Focus reader must fill 27-inch 4K@2x (1920px) generously: ' + JSON.stringify(docked1080p),
  );
  await viewport(2560, 1440);
  const docked2k = await outlineGeometry();
  assert.ok(
    Math.abs(docked2k.offset) < 1 && docked2k.gap >= 0 && docked2k.width >= 2050,
    'Focus reader must scale generously on 27-inch 2K/5K (2560px): ' + JSON.stringify(docked2k),
  );
  // Test 1-click toolbar width cycle: Wide -> Full (100% canvas) -> Comfort -> Wide
  await click('.workspace .reading-width-btn');
  const full2k = await outlineGeometry();
  assert.ok(
    // Windows 常驻滚动条占用布局宽度，全宽以大纲左侧实际可用区域为准。
    full2k.tocWidth > 0 && Math.abs(full2k.width - full2k.canvasWidth) < 1.5 &&
      Math.abs(full2k.offset) < 1 && Math.abs(full2k.gap) < 1.5,
    'Full width mode must fill 100% of reading canvas beside docked outline: ' + JSON.stringify(full2k),
  );
  await click('.workspace .reading-width-btn');
  const comfort2k = await outlineGeometry();
  assert.ok(
    comfort2k.width >= 1200 && comfort2k.width <= 1360,
    'Comfort mode must constrain to focused book width: ' + JSON.stringify(comfort2k),
  );
  await click('.workspace .reading-width-btn');
  await viewport(1440, 900);
  assert.equal(await run("document.querySelector('.reader-toc [aria-label=\"展开 可展开小节\"]') === null"), true);
  await click('.reader-toc [aria-label="展开 大纲测试"]');
  await click('.workspace .reading-pin');
  assert.ok(Math.abs((await outlineGeometry()).offset) < 1);
  await click('.workspace .reading-pin');
  await wait("document.querySelector('.reader-toc [aria-label=\"折叠 大纲测试\"]')");
  await verifyChecklist('.reader-paper .md-prose');
  phase = 'checking narrow focus layout';
  await verifyNarrowReader('.reader-paper .md-prose');

  phase = 'verifying multi-tab links across Markdown, sandboxed HTML iframe, and isolated Web Tab';
  assert.equal(await run(`Boolean(document.querySelector('.md-internal-link.is-missing[data-internal-link="./not-here.html"]'))`), true);
  await click('.md-internal-link.is-missing[data-internal-link="./not-here.html"]');
  await wait("document.body.innerText.includes('not-here.html')");
  assert.equal(fs.existsSync(path.join(vault, 'not-here.html')), false);

  // 1. Markdown -> non-.md internal HTML link opens HTML tab
  await click('.md-internal-link[data-internal-link="./report.html"]');
  await wait("document.querySelectorAll('.focus-chrome .reader-tab-pill').length === 2");
  await wait("Boolean(document.querySelector('iframe.html-reader-frame'))");
  await delay(250);

  // 2. Click relative Markdown link INSIDE sandboxed HTML iframe via Electron webFrameMain
  const clickedInSandbox = await (async () => {
    for (let i = 0; i < 40; i++) {
      const subFrame = win.webContents.mainFrame.frames.find((f) => f.url.startsWith('oneark-preview://doc/'));
      if (subFrame) {
        const hasAnchor = await subFrame.executeJavaScript(`Boolean(document.getElementById('html-to-md'))`);
        if (hasAnchor) {
          await subFrame.executeJavaScript(`document.getElementById('html-to-md').click(); true;`);
          return true;
        }
      }
      await delay(70);
    }
    return false;
  })();
  assert.equal(clickedInSandbox, true, 'Must click link inside real sandboxed HTML preview iframe');
  await wait("document.body.innerText.includes('锚点命中-771')");
  assert.equal(await run("document.querySelectorAll('.focus-chrome .reader-tab-pill').length"), 3);

  // 3. Click external HTTP link in Markdown -> opens isolated built-in Web Tab (<webview>)
  await click(`a[href="${localArticleUrl}"]`);
  await wait("document.querySelectorAll('.focus-chrome .reader-tab-pill').length === 4");
  await wait("document.body.innerText.includes('OneArk Web Tab Ready')");

  // Verify strict guest security isolation (no window.oneark inside <webview>) & target="_blank" opening new OneArk tab!
  const guestWebContents = require('electron').webContents.getAllWebContents().find((wc) => wc.getType() === 'webview');
  assert.ok(guestWebContents, 'Expected attached Electron webview guest webContents');
  const guestBridgeType = await guestWebContents.executeJavaScript('typeof window.oneark');
  assert.equal(guestBridgeType, 'undefined', 'External webview must NEVER expose window.oneark');
  await guestWebContents.executeJavaScript(`document.getElementById('popup-link').click()`);
  await wait("document.querySelectorAll('.focus-chrome .reader-tab-pill').length === 5");
  await wait("document.body.innerText.includes('OneArk Popup Tab')");

  // Audit P0-1 & P1: verify SettingsView renders cleanly even while Web Tabs are open, and only 1 WebTabPane host is active
  assert.ok(
    (await run("document.querySelectorAll('webview').length")) <= 4,
    'Live webview instances must be capped and never duplicated across hosts',
  );
  await click('#navigation .profile-btn');
  await wait("Boolean(document.querySelector('.profile-popover'))");
  await run(`Array.from(document.querySelectorAll('.profile-popover .profile-pop-item')).find(el => el.querySelector('kbd'))?.click()`);
  await wait("document.body.innerText.includes('偏好设置') && document.body.innerText.includes('显示称呼')");
  // Verify close behavior selector (ask / tray / quit) in Settings → General
  assert.equal(
    await run("Array.from(document.querySelectorAll('#closeBehaviorSelect option')).map(o => o.value).join(',')"),
    'ask,tray,quit',
  );
  await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  await wait("document.body.innerText.includes('OneArk Popup Tab')");

  // Verify close confirmation dialog ('ui:request-close-choice') allows choosing tray vs quit & remembering preference
  win.webContents.send('ui:request-close-choice');
  await wait("Boolean(document.querySelector('#closeConfirmForm'))");
  await run(`(() => {
    const rememberBox = document.querySelector('#closeConfirmForm input[type="checkbox"]');
    rememberBox.click();
    document.querySelector('#closeConfirmForm').requestSubmit();
  })()`);
  await wait("!document.querySelector('#modal[open]')");
  assert.deepEqual(resolvedCloseEvents, [{ action: 'tray', remember: true }]);
  assert.equal(smokeConfig.closeBehavior, 'tray');

  // Audit P1: verify streaming HTTP Range 206 Partial Content on oneark-preview://media/ via Chromium net.fetch
  const rangeResp = await require('electron').net.fetch(
    `oneark-preview://media/${encodeURIComponent(pdfAssetId)}/sample-range.pdf`,
    { headers: { Range: 'bytes=0-15' } },
  );
  const rangeSlice = await rangeResp.text();
  assert.equal(rangeResp.status, 206, 'Expected 206 Partial Content from media preview protocol');
  assert.match(rangeResp.headers.get('content-range') || '', /^bytes 0-15\/\d+$/);
  assert.equal(rangeResp.headers.get('accept-ranges'), 'bytes');
  assert.equal(rangeSlice.length, 16);
  assert.ok(rangeSlice.startsWith('%PDF-1.4'));

  // 4. Test tab history back button & closing other tabs back to reference.md
  await click('.focus-chrome .reader-nav-step[aria-label*="后退"]');
  await wait("document.querySelector('.focus-chrome .reader-tab-pill.active')?.innerText.includes('OneArk Web Tab Ready')");
  await click('.focus-chrome .reader-tab-pill:first-child');
  await wait("document.body.innerText.includes('reader-check-482')");
  await click('.focus-chrome .reader-tab-bulk');
  await wait("document.querySelectorAll('.focus-chrome .reader-tab-pill').length === 1");
  await click('.workspace .reading-aa');
  await wait("document.querySelector('.reading-panel:popover-open')");
  await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  phase = 'saving favorites and quick actions';
  await wait("!document.querySelector('.reading-panel:popover-open') && document.querySelector('.reader-paper')");
  await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  await click('#quickBtn');
  await click('#modal .head > .btn');
  await wait("document.querySelector('#favorite-url')");
  await run(`(() => {
    const field = document.querySelector('#favorite-url');
    field.value = 'https://example.org/onboarding';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#favorite-link-form').requestSubmit();
  })()`);
  await wait("!document.querySelector('#modal[open]')");
  await click('#nav button[title="收藏夹"]');
  await wait("document.querySelector('.favorites-list')?.children.length === 2");
  await click('#nav button:nth-of-type(1)');
  await click('#quickBtn');
  await submit('capture-smoke');
  await click('.actions .link');
  await submit('task-smoke');
  await click('#nav button:nth-of-type(2)');
  await wait("document.body.innerText.includes('task-smoke')");

  // Verify subtask creation & PointerEvent drag-and-drop reordering in BOTH Detail Editor and Left List Stream
  for (const subTitle of ['Sub-Alpha', 'Sub-Beta', 'Sub-Gamma']) {
    await run(`(() => {
      const inp = document.querySelector('.subtask-add input');
      inp.value = ${JSON.stringify(subTitle)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait("Boolean(document.querySelector('.subtask-add button[type=\"submit\"]'))");
    await run("document.querySelector('.subtask-add').requestSubmit()");
    await wait(`document.body.innerText.includes(${JSON.stringify(subTitle)})`);
  }
  await wait("document.querySelectorAll('.subtasks-list .subtask-row').length === 3 && document.querySelectorAll('.tasks-row-children .tasks-sub-item').length === 3");
  assert.equal(
    await run("document.querySelectorAll('.subtasks-list .subtask-drag-grip').length"),
    3,
    'Detail panel subtasks should render drag grips when count > 1',
  );

  // Drag 1 (Right Detail Panel): drag 3rd subtask ('Sub-Gamma') above 1st subtask ('Sub-Alpha')
  const drag1Coords = await run(`(() => {
    const rows = Array.from(document.querySelectorAll('.subtasks-list .subtask-row'));
    const src = rows[2];
    const dst = rows[0];
    const sRect = src.getBoundingClientRect();
    const dRect = dst.getBoundingClientRect();
    const sx = sRect.left + 20;
    const sy = sRect.top + sRect.height / 2;
    const dx = dRect.left + 20;
    const dy = dRect.top + 2;
    src.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: sx, clientY: sy }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: dx, clientY: dy }));
    return { dx, dy };
  })()`);
  await wait(
    "document.querySelector('.subtasks-list.is-sorting') && document.querySelectorAll('.subtasks-list .subtask-row')[0]?.classList.contains('drop-before') && Boolean(document.querySelector('.subtask-drop-line.is-before')) && Boolean(document.querySelector('.subtask-floating-card'))",
  );
  await run(
    `window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: ${drag1Coords.dx}, clientY: ${drag1Coords.dy} }))`,
  );
  await wait(
    "Array.from(document.querySelectorAll('.subtasks-list .subtask-title')).map(el => el.textContent.trim()).join(',') === 'Sub-Gamma,Sub-Alpha,Sub-Beta'",
  );
  await wait(
    "Array.from(document.querySelectorAll('.tasks-row-children .tasks-sub-item-title')).map(el => el.textContent.trim()).join(',') === 'Sub-Gamma,Sub-Alpha,Sub-Beta'",
  );

  // Drag 2 (Left Inline Task Stream): drag 3rd subtask ('Sub-Beta') above 2nd subtask ('Sub-Alpha')
  const drag2Coords = await run(`(() => {
    const rows = Array.from(document.querySelectorAll('.tasks-row-children .tasks-sub-item'));
    const src = rows[2];
    const dst = rows[1];
    const sRect = src.getBoundingClientRect();
    const dRect = dst.getBoundingClientRect();
    const sx = sRect.left + 20;
    const sy = sRect.top + sRect.height / 2;
    const dx = dRect.left + 20;
    const dy = dRect.top + 3;
    src.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: sx, clientY: sy }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: dx, clientY: dy }));
    return { dx, dy };
  })()`);
  await wait(
    "document.querySelector('.tasks-row-children.is-sorting') && document.querySelectorAll('.tasks-row-children .tasks-sub-item')[1]?.classList.contains('drop-before') && Boolean(document.querySelector('.subtask-drop-line.is-before')) && Boolean(document.querySelector('.subtask-floating-card'))",
  );
  await run(
    `window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: ${drag2Coords.dx}, clientY: ${drag2Coords.dy} }))`,
  );
  await wait(
    "Array.from(document.querySelectorAll('.tasks-row-children .tasks-sub-item-title')).map(el => el.textContent.trim()).join(',') === 'Sub-Gamma,Sub-Beta,Sub-Alpha'",
  );
  await wait(
    "Array.from(document.querySelectorAll('.subtasks-list .subtask-title')).map(el => el.textContent.trim()).join(',') === 'Sub-Gamma,Sub-Beta,Sub-Alpha'",
  );
  await click('#nav button[title="目标规划"]');
  await wait("Boolean(document.querySelector('.goals-workspace'))");
  await click('#nav button[title="文件空间"]');
  phase = 'checking Files workspace layout and search';
  const referenceButton = "Array.from(document.querySelectorAll('.files-main-pane .file-row button.file')).find(el => el.querySelector('b')?.textContent === 'reference')";
  await wait(referenceButton);
  await run(referenceButton + '.click()');
  await verifyChecklist('.files-prose-card .md-prose');
  await viewport(1920, 1080);
  // 侧栏收起会过渡 180ms，窗口切换尺寸后须等内容区归位再检查正文宽度。
  await wait("document.querySelector('.sidebar-hidden main.is-files-view')?.getBoundingClientRect().left === 0");
  const files1080Width = await run("document.querySelector('.files-prose-card').getBoundingClientRect().width");
  assert.ok(files1080Width >= 1450, 'Files inline reader must scale generously on 27-inch 4K@2x (1920px): ' + files1080Width);
  await viewport(2560, 1440);
  const files2kWidth = await run("document.querySelector('.files-prose-card').getBoundingClientRect().width");
  assert.ok(files2kWidth >= 1980, 'Files inline reader must scale generously on 27-inch 2K/5K (2560px): ' + files2kWidth);
  // Test Obsidian-style resizable left directory tree + docked right inline Outline in FilesWorkspace
  await run(`(() => {
    const resizer = document.querySelector('.files-tree-resizer');
    const r = resizer.getBoundingClientRect();
    resizer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + 4, clientY: r.top + 80 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 56, clientY: r.top + 80 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 56, clientY: r.top + 80 }));
  })()`);
  await wait("Math.round(document.querySelector('.files-tree-pane').getBoundingClientRect().width) === 300");
  await run("document.querySelector('.files-tree-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await wait("Math.round(document.querySelector('.files-tree-pane').getBoundingClientRect().width) === 248");
  await click('.files-reader-actions .reading-pin');
  await wait("Boolean(document.querySelector('.files-inline-toc')) && document.querySelector('.files-inline-toc').getBoundingClientRect().width >= 200");
  await click('.files-reader-actions .reading-pin');
  await wait("!document.querySelector('.files-inline-toc')");
  await verifyNarrowReader('.files-prose-card .md-prose');
  // Verify multi-tab switching inside FilesWorkspace inline reader too!
  await click('.files-prose-card .md-internal-link[data-internal-link="./report.html"]');
  await wait("document.querySelectorAll('.files-main-chrome .reader-tab-pill').length === 2");
  await click('.files-main-chrome .reader-tab-pill:first-child');
  await wait("Boolean(document.querySelector('.files-prose-card .md-prose'))");
  phase = '回收站与文件空间';
  await click('.files-reader-actions .doc-more');
  await click('.remove-action');
  await wait("document.querySelector('#document-removal[open] input[value=local]:enabled')");
  await click('#document-removal input[value=local]');
  await click('#document-removal .foot .btn:first-child');
  assert.ok(fs.existsSync(path.join(vault, 'reference.md')));
  await click('.files-tree-tools .tiny-icon-btn');
  await run(`document.querySelector('.files-tree-pane [title="reference.md"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`);
  await click('.remove-action');
  await wait("document.querySelector('#document-removal[open] input[value=platform]:checked')");
  await click('#document-removal .primary');
  await wait("document.querySelector('#notice button')");
  assert.equal(store.searchWorkbench('reader-check-482').docs.length, 0);
  assert.ok(fs.existsSync(path.join(vault, 'reference.md')));
  await click('#notice button');
  await wait(`document.querySelector('.files-tree-pane [title="reference.md"]')`);
  assert.equal(store.searchWorkbench('reader-check-482').docs.length, 1);
  phase = '本地删除失败后保留原件和入口';
  const removeDocument = store.removeDocument.bind(store);
  store.removeDocument = (id, mode, token) => removeDocument(id, mode, token, async () => { throw Error('模拟废纸篓不可用'); });
  await run(`document.querySelector('.files-tree-pane [title="reference.md"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`);
  await click('.remove-action');
  await wait("document.querySelector('#document-removal[open] input[value=local]:enabled')");
  await click('#document-removal input[value=local]');
  await click('#document-removal .destructive');
  await wait("document.querySelector('#document-removal[open]')?.innerText.includes('模拟废纸篓不可用')");
  assert.ok(fs.existsSync(path.join(vault, 'reference.md')));
  assert.equal(store.getWorkbenchSnapshot(false).documentTrash.length, 0);
  await click('#document-removal .foot .btn:first-child');
  store.removeDocument = removeDocument;
  phase = '随手记移除与恢复';
  await click('#nav button[title="随手记"]');
  await click('.inbox-card .doc-more');
  await click('.remove-action');
  await click('#document-removal .primary');
  await wait("!document.querySelector('.inbox-card .doc-more')");
  assert.equal(store.searchWorkbench('capture-smoke').docs.length, 0);
  await click('#nav-trash');
  await wait("document.querySelector('.recycle .tasks-trash-row')");
  await viewport(390, 844);
  await wait("document.querySelector('.recycle').getBoundingClientRect().width > 320");
  assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'));
  await viewport(1440, 900);
  await click('.recycle .tasks-trash-actions .btn');
  await wait("!document.querySelector('.recycle .tasks-trash-row')");
  assert.equal(store.searchWorkbench('capture-smoke').docs.length, 1);
  await click('#nav button[title="待办事项"]');
  await click('.tasks-tabs button:last-child');
  await wait("document.querySelector('.recycle .tabs button:last-child.active')");
  for (const index of [5, 6, 1]) await click('#nav button:nth-of-type(' + index + ')');
  await click('#searchBtn');
  await wait("document.querySelector('#lookup input')===document.activeElement");
  phase = '搜索移除、清空及设置重新收录';
  await run(`(() => {
    const input = document.querySelector('#query');
    input.value = 'reader-check-482';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await wait("document.querySelector('#lookup .file-row')?.innerText.includes('reference')");
  await run(`document.querySelector('#lookup .file-row').dispatchEvent(new MouseEvent('contextmenu',{ bubbles:true }))`);
  await click('.remove-action');
  await click('#document-removal .primary');
  await click('#nav-trash');
  await click('.recycle .tasks-trash-head button');
  await click('.recycle dialog[open] .foot button:last-child');
  await wait("!document.querySelector('.recycle .tasks-trash-row')");
  assert.ok(fs.existsSync(path.join(vault, 'reference.md')));
  assert.equal(store.getWorkbenchSnapshot(false).documentTrash[0].cleared, true);
  await click('#navigation .profile-btn');
  await run(`Array.from(document.querySelectorAll('.profile-popover .profile-pop-item')).find(el => el.querySelector('kbd'))?.click()`);
  await click('.settings-tabs button:last-child');
  await wait("document.body.innerText.includes('重新收录')");
  await run(`Array.from(document.querySelectorAll('.settings-card button')).find(el => el.innerText.includes('重新收录')).click()`);
  await wait("!document.body.innerText.includes('重新收录')");
  store.close();
  store.open(vault);
  assert.equal(store.searchWorkbench('reader-check-482').docs.length, 1);
  assert.equal(readFavorites(vault).items.find(item => item.kind === 'document')?.relPath, 'reference.md');
  assert.equal(readFavorites(vault).items.find(item => item.kind === 'url')?.url, 'https://example.org/onboarding');
  assert.equal(store.searchWorkbench('capture-smoke').docs.length, 1);
  assert.equal(store.getDataDb().listTodos()[0].title, 'task-smoke');
  assert.deepEqual(
    store.getDataDb().listTodos()[0].subtasks.map((s) => s.title),
    ['Sub-Gamma', 'Sub-Beta', 'Sub-Alpha'],
  );
  assert.deepEqual(errors, []);
  localWebServer.closeAllConnections?.();
  localWebServer.close();
  win.destroy();
  await delay(250);
  console.log('PASS reader, multi-tab links, sandboxed HTML iframe links, isolated webview tabs, quick note, task, navigation, search, reopen');
}
app
  .whenReady()
  .then(verify)
  .then(() => app.exit(0))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
app.on('quit', () => {
  clearTimeout(watchdog);
  store.close();
});
