const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-restart-'));
  const vault = path.join(root, '中文工作区');
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(vault, '样例指南.md'), '# 样例指南\n\n原文恢复检查。');
  try {
    const launch = (phase, target, home) => {
      const result = spawnSync(require('electron'), [__filename, '--vault', target], {
        env: { ...process.env, ONEARK_HOME: path.join(root, home), ONEARK_TEST_PHASE: phase,
          ONEARK_TEST_VAULT: fs.realpathSync(target) },
        stdio: 'inherit', timeout: 60_000, windowsHide: true,
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, `Electron ${phase} exited: ${result.signal ?? result.status}`);
    };
    launch('save', vault, 'home');
    launch('reopen', vault, 'home');
    const cli = path.resolve(__dirname, '../../dist/cli/index.js');
    const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }));
    const backup = path.join(root, '完整备份');
    const restored = path.join(root, '恢复 库');
    const before = run(vault, 'backup-workspace', backup);
    const after = run(backup, 'restore-workspace', restored);
    assert.ok(before.workspaceId);
    assert.equal(before.workspaceId, after.workspaceId);
    // A stale reference to the original folder must not pass the reader check.
    fs.renameSync(vault, path.join(root, '原库已移开'));
    launch('restore', restored, 'fresh-home');
    launch('restore-reopen', restored, 'fresh-home');
    assert.equal(run(restored, 'status').workspaceId, before.workspaceId);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  const home = process.env.ONEARK_HOME;
  assert.ok(home && process.env.ONEARK_TEST_PHASE);
  fs.mkdirSync(home, { recursive: true });
  app.setPath('userData', path.join(home, 'electron'));
  const errors = [];
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('render-process-gone', (_evt, details) => {
      errors.push(details.reason);
    });
  });
  require('../../dist/desktop/main.js');

  async function verify() {
    await app.whenReady();
    const delay = () => new Promise(resolve => setTimeout(resolve, 80));
    let win;
    for (let i = 0; i < 200 && !win; i++) {
      win = BrowserWindow.getAllWindows()[0];
      if (!win) await delay();
    }
    assert.ok(win, 'OneArk did not create a desktop window');
    const run = code => win.webContents.executeJavaScript(code);
    const wait = async expression => {
      for (let i = 0; i < 200; i++) {
        if (await run('Boolean(' + expression + ')')) return;
        await delay();
      }
      throw Error('Timeout: ' + expression);
    };
    const click = async selector => {
      const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
      await wait(target);
      await run(target + '.click()');
    };
    const field = async (selector, value) => {
      const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
      await wait(target);
      await run(`(() => {
        const field = ${target};
        field.value = ${JSON.stringify(value)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    };
    await wait("document.querySelector('#nav') && window.oneark");
    const opened = await run('window.oneark.app.getState()');
    assert.equal(opened.data.workspace.mode, 'real');
    assert.equal(fs.realpathSync(opened.data.workspace.vaultPath), process.env.ONEARK_TEST_VAULT);

    if (process.env.ONEARK_TEST_PHASE === 'save') {
      await click('#filelist .file');
      await wait("document.querySelector('.reader-paper .md-prose')?.textContent.includes('原文恢复检查')");
      await click('.workspace .favorite-toggle:enabled');
      await wait("document.querySelector('.favorite-toggle[aria-pressed=true]')");
      await click('.workspace-bar .back-arrow');
      await click('#nav button[title="收藏夹"]');
      await click('.favorites-folder-head .btn:enabled');
      await field('#favorite-folder-name', '入职准备');
      await field('#favorite-folder-purpose', '用资料完成首日环境自检。');
      await run("document.querySelector('#favorite-folder-form').requestSubmit()");
      await wait("document.querySelector('.favorites-purpose')?.textContent.includes('首日环境自检')");
      await click('.favorites-folder-actions .btn:first-child');
      await field('#favorite-folder-name', '开发工具');
      await run("document.querySelector('#favorite-folder-form').requestSubmit()");
      await wait("document.querySelector('.favorites-breadcrumbs')?.textContent.includes('入职准备')");
      await click('.favorites-header .primary');
      await field('#favorite-url', 'https://example.org/tools');
      await field('#favorite-title', '工具清单');
      await run("document.querySelector('#favorite-link-form').requestSubmit()");
      await wait("document.querySelector('.favorites-list')?.textContent.includes('工具清单')");
    } else {
      await click('#nav button[title="收藏夹"]');
      await wait("document.querySelector('.favorites-list')?.children.length === 2");
      await click('.favorites-tree-row .favorites-disclosure[aria-expanded=false]');
      await click('.favorites-folder[title="入职准备 / 开发工具"]');
      await wait("document.querySelector('.favorites-list')?.textContent.includes('工具清单')");
      const state = await run('window.oneark.favorites.list()');
      const parent = state.data.folders.find(folder => folder.title === '入职准备');
      const child = state.data.folders.find(folder => folder.title === '开发工具');
      assert.equal(child.parentId, parent.id);
      assert.equal(state.data.items.find(item => item.kind === 'url').folderId, child.id);
      await click('.favorites-folders > .favorites-folder:nth-of-type(2)');
      await click('.favorites-list .favorites-open');
      await wait("document.querySelector('.reader-paper .md-prose')?.textContent.includes('原文恢复检查')");
    }
    assert.deepEqual(errors, []);
    console.log(`PASS production desktop: ${process.env.ONEARK_TEST_PHASE}`);
  }

  verify().then(() => app.quit(), error => {
    console.error(error);
    app.exit(1);
  });
}
