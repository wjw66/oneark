import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getDefaultConfig, loadConfig, updateConfig } = require('../../dist/desktop/config.js');
const { WorkspaceStore } = require('../../dist/desktop/storage/workspace-store.js');
const {
  createUiSnapshot,
  ensureActiveUiBootstrapped,
  getActiveUiDir,
  listUiSnapshots,
  resetUiToFactory,
  resolveActiveUiEntry,
  rollbackUiSnapshot,
} = require('../../dist/desktop/ui-manager.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('M1-07 US2 & AC12: displayName defaults empty (no hardcoded personal name), supports Agent data.db write and survives index.db rebuild', () => {
  const tmpHome = makeTempDir('oneark-m107-home-');
  const tmpVault = makeTempDir('oneark-m107-vault-');
  try {
    // 1. Default config must never hardcode any personal name
    const defaults = getDefaultConfig(tmpHome);
    assert.equal(defaults.displayName, '');
    const loaded0 = loadConfig(tmpHome);
    assert.equal(loaded0.displayName, '');

    // 2. Updating & clearing config.displayName
    const updated = updateConfig({ displayName: '  Alex  ' }, tmpHome);
    assert.equal(updated.displayName, 'Alex');
    assert.equal(loadConfig(tmpHome).displayName, 'Alex');
    const cleared = updateConfig({ displayName: '   ' }, tmpHome);
    assert.equal(cleared.displayName, '');

    // 3. Vault-level user_display_name (writable by user OR external Agent/Dream)
    fs.writeFileSync(path.join(tmpVault, 'welcome.md'), '# Welcome\nHello OneArk.\n', 'utf-8');
    let store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const snap0 = store.getWorkbenchSnapshot();
    assert.equal(snap0.displayName, '');
    assert.equal(snap0.artifacts.length, 0, 'Real vault must not leak demo artifacts');
    assert.equal(snap0.reviews.length, 0, 'Real vault must not leak demo reviews');

    // Simulate external Agent / Dream or Settings writing display name + daily reflection
    store.setUserDisplayName('小舟');
    store.saveReflection('坚持每天复盘一个关键决策。');
    assert.equal(store.getWorkbenchSnapshot().displayName, '小舟');
    assert.equal(store.getWorkbenchSnapshot().reflection.answerText, '坚持每天复盘一个关键决策。');
    store.close();

    // Delete index.db and reopen -> both displayName and reflection must survive intact!
    const indexDbPath = path.join(tmpVault, '.ark', 'index.db');
    if (fs.existsSync(indexDbPath)) fs.unlinkSync(indexDbPath);

    store = new WorkspaceStore();
    store.open(tmpVault, { mode: 'real' });
    const snap1 = store.getWorkbenchSnapshot();
    assert.equal(snap1.displayName, '小舟');
    assert.equal(snap1.reflection.answerText, '坚持每天复盘一个关键决策。');
    store.close();
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M1-07 AC13: read-only vault is detected gracefully while browsing and search stay available', (t) => {
  const tmpVault = makeTempDir('oneark-m107-ro-');
  const notePath = path.join(tmpVault, 'notes.md');
  fs.writeFileSync(notePath, '# 离线阅读笔记\n只读模式下仍可正常搜索和阅读。\n', 'utf-8');
  const store = new WorkspaceStore();
  try {
    store.open(tmpVault, { mode: 'real' });
    assert.equal(store.getHealth()?.readOnly, false);

    // Keep the real chmod check on POSIX. On Windows and as root inject only
    // the access denial for this vault, leaving reads and search untouched.
    const ark = path.join(tmpVault, '.ark');
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      const access = fs.accessSync;
      const target = fs.realpathSync(ark);
      t.mock.method(fs, 'accessSync', (file, mode) => {
        if (mode === fs.constants.W_OK && fs.realpathSync(file) === target) {
          throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
        }
        return access(file, mode);
      });
    } else {
      fs.chmodSync(ark, 0o555);
      fs.chmodSync(tmpVault, 0o555);
    }

    const health = store.getHealth();
    assert.equal(health?.readOnly, true, 'Read-only vault must be surfaced in WorkspaceHealth');

    // Reading & searching must remain fully functional
    const hits = store.searchWorkbench('只读模式');
    assert.ok(hits.docs.length >= 1, 'Search must keep working when vault becomes read-only');
  } finally {
    try {
      t.mock.restoreAll();
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpVault, 0o755);
        fs.chmodSync(path.join(tmpVault, '.ark'), 0o755);
      }
    } catch {}
    store.close();
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});

test('M1-07 AC14: corrupted active UI slot recovers via snapshot rollback and factory reset without touching vault data', () => {
  const tmpHome = makeTempDir('oneark-m107-ac14-home-');
  const tmpVault = makeTempDir('oneark-m107-ac14-vault-');
  const factoryUiDir = path.resolve(process.cwd(), 'dist/renderer');
  const uiDir = path.join(tmpHome, 'ui');
  const snapshotsDir = path.join(tmpHome, 'ui-snapshots');

  const userDocPath = path.join(tmpVault, 'important.md');
  const userDocContent = '# 重要原件\n恢复界面时绝不能改动用户文档。\n';
  fs.writeFileSync(userDocPath, userDocContent, 'utf-8');

  const store = new WorkspaceStore();
  try {
    store.open(tmpVault, { mode: 'real' });
    store.createTodo({ title: 'AC14 数据零丢失校验', priority: 'P1' });
    store.setUserDisplayName('测试用户');

    // 1. Bootstrap active UI slot & take snapshot S1
    ensureActiveUiBootstrapped(factoryUiDir, uiDir);
    const activeDir = getActiveUiDir(uiDir);
    const entryBefore = resolveActiveUiEntry(uiDir);
    assert.ok(fs.existsSync(entryBefore.entryPath));

    const snap = createUiSnapshot(uiDir, snapshotsDir, 'pre-corrupt-test');
    assert.ok(listUiSnapshots(snapshotsDir).some((s) => s.snapshotId === snap.snapshotId));

    // 2. Corrupt active UI slot (remove index.html) -> resolveActiveUiEntry must throw
    fs.unlinkSync(path.join(activeDir, 'index.html'));
    assert.throws(() => resolveActiveUiEntry(uiDir));

    // 3. Rollback to snapshot -> active UI entry restored!
    rollbackUiSnapshot(uiDir, snapshotsDir, snap.snapshotId);
    const entryAfterRollback = resolveActiveUiEntry(uiDir);
    assert.ok(fs.existsSync(entryAfterRollback.entryPath));

    // 4. Corrupt active UI slot with garbage -> factory reset restores clean build!
    fs.writeFileSync(path.join(activeDir, 'index.html'), '<html><body>BROKEN</body></html>', 'utf-8');
    resetUiToFactory(factoryUiDir, uiDir, snapshotsDir);
    const restoredHtml = fs.readFileSync(resolveActiveUiEntry(uiDir).entryPath, 'utf-8');
    assert.ok(restoredHtml.includes('id="app"'), 'Factory reset must restore valid Vue entry HTML');

    // 5. Verify vault data.db and original user file are 100% untouched
    assert.equal(fs.readFileSync(userDocPath, 'utf-8'), userDocContent);
    const wsSnap = store.getWorkbenchSnapshot();
    assert.equal(wsSnap.displayName, '测试用户');
    assert.ok(wsSnap.todos.some((t) => t.title === 'AC14 数据零丢失校验'));
  } finally {
    store.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }
});
