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
