import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloseToTrayController } from '../../dist/desktop/window-close.js';

function createFakeWindow({ fullScreen = false, simpleFullScreen = false } = {}) {
  const calls = [];
  const listeners = [];
  let destroyed = false;
  let fs = fullScreen;
  let sfs = simpleFullScreen;

  return {
    calls,
    listeners,
    isDestroyed: () => destroyed,
    isFullScreen: () => fs,
    isSimpleFullScreen: () => sfs,
    setFullScreen(flag) {
      fs = flag;
      calls.push(`setFullScreen:${flag}`);
    },
    setSimpleFullScreen(flag) {
      sfs = flag;
      calls.push(`setSimpleFullScreen:${flag}`);
    },
    hide() {
      calls.push('hide');
    },
    once(event, listener) {
      calls.push(`once:${event}`);
      listeners.push(listener);
    },
    emitLeaveFullScreen() {
      const batch = listeners.splice(0, listeners.length);
      for (const fn of batch) fn();
    },
    destroy() {
      destroyed = true;
    },
  };
}

test('macOS fullscreen close exits fullscreen first and hides only after leave-full-screen (prevents black Space)', () => {
  let quitting = false;
  const ctrl = createCloseToTrayController(() => quitting);
  const win = createFakeWindow({ fullScreen: true });
  let prevented = false;

  ctrl.handleClose(
    { preventDefault: () => { prevented = true; } },
    win,
    { isQuitting: false, closeToTray: true, platform: 'darwin' },
  );

  assert.equal(prevented, true);
  assert.equal(ctrl.isPendingHide(), true);
  assert.deepEqual(win.calls, ['once:leave-full-screen', 'setFullScreen:false']);

  // Rapid second close click before transition completes must not register duplicate listeners or hide early
  ctrl.handleClose(
    { preventDefault: () => {} },
    win,
    { isQuitting: false, closeToTray: true, platform: 'darwin' },
  );
  assert.equal(win.listeners.length, 1);
  assert.equal(win.calls.includes('hide'), false);

  win.emitLeaveFullScreen();
  assert.equal(ctrl.isPendingHide(), false);
  assert.equal(win.calls.at(-1), 'hide');
});

test('cancelling pending hide on re-focus or quit prevents unexpected hide after leave-full-screen', () => {
  let quitting = false;
  const ctrl = createCloseToTrayController(() => quitting);
  const win = createFakeWindow({ fullScreen: true });

  ctrl.handleClose(
    { preventDefault: () => {} },
    win,
    { isQuitting: false, closeToTray: true, platform: 'darwin' },
  );
  ctrl.cancelPendingHide();
  win.emitLeaveFullScreen();
  assert.equal(win.calls.includes('hide'), false);

  // Also check quitting mid-transition
  const win2 = createFakeWindow({ fullScreen: true });
  ctrl.handleClose(
    { preventDefault: () => {} },
    win2,
    { isQuitting: false, closeToTray: true, platform: 'darwin' },
  );
  quitting = true;
  win2.emitLeaveFullScreen();
  assert.equal(win2.calls.includes('hide'), false);
});

test('non-fullscreen closeToTray hides immediately; quit or closeToTray=false allows close', () => {
  const ctrl = createCloseToTrayController(() => false);
  const win = createFakeWindow({ fullScreen: false });
  let prevented = false;

  ctrl.handleClose(
    { preventDefault: () => { prevented = true; } },
    win,
    { isQuitting: false, closeToTray: true, platform: 'darwin' },
  );
  assert.equal(prevented, true);
  assert.deepEqual(win.calls, ['hide']);

  const win2 = createFakeWindow({ fullScreen: true });
  let prevented2 = false;
  ctrl.handleClose(
    { preventDefault: () => { prevented2 = true; } },
    win2,
    { isQuitting: true, closeToTray: true, platform: 'darwin' },
  );
  assert.equal(prevented2, false);
  assert.deepEqual(win2.calls, []);
});

test('Windows & macOS raster PNG icon buffers are non-empty valid RGBA PNGs and closeBehavior migrates/persists cleanly', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    generateOneArkColorPngBuffer,
    generateOneArkTemplatePngBuffer,
  } = await import('../../dist/desktop/app-icon.js');
  const { loadConfig, updateConfig, getConfigFilePath } = await import('../../dist/desktop/config.js');

  for (const [buf, expectedSize] of [
    [generateOneArkColorPngBuffer(32), 32],
    [generateOneArkColorPngBuffer(64), 64],
    [generateOneArkTemplatePngBuffer(36), 36],
  ]) {
    assert.equal(buf[0], 0x89);
    assert.equal(buf.subarray(1, 4).toString('ascii'), 'PNG');
    // IHDR width & height at bytes 16..24
    assert.equal(buf.readUInt32BE(16), expectedSize);
    assert.equal(buf.readUInt32BE(20), expectedSize);
    assert.ok(buf.length > 120, 'PNG buffer must carry compressed non-empty image data');
  }

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-win-close-cfg-'));
  try {
    // 1. Fresh Windows config defaults to 'ask' while keeping closeToTray=true
    const winFresh = loadConfig(tmpHome, 'win32');
    assert.equal(winFresh.closeBehavior, 'ask');
    assert.equal(winFresh.closeToTray, true);

    // 2. Legacy v0.4.1/v0.4.2 config on Windows without closeBehavior field upgrades to 'ask'
    fs.writeFileSync(
      getConfigFilePath(tmpHome),
      JSON.stringify({ closeToTray: true, locale: 'zh-CN' }, null, 2),
      'utf-8',
    );
    const winMigrated = loadConfig(tmpHome, 'win32');
    assert.equal(winMigrated.closeBehavior, 'ask');
    assert.equal(winMigrated.closeToTray, true);

    // 3. Explicit closeBehavior updates sync closeToTray bidirectionally
    const setQuit = updateConfig({ closeBehavior: 'quit' }, tmpHome, 'win32');
    assert.equal(setQuit.closeBehavior, 'quit');
    assert.equal(setQuit.closeToTray, false);

    const setTray = updateConfig({ closeBehavior: 'tray' }, tmpHome, 'win32');
    assert.equal(setTray.closeBehavior, 'tray');
    assert.equal(setTray.closeToTray, true);

    const setAsk = updateConfig({ closeBehavior: 'ask' }, tmpHome, 'win32');
    assert.equal(setAsk.closeBehavior, 'ask');
    assert.equal(setAsk.closeToTray, true);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
