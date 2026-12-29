import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  ensureActiveUiBootstrapped,
  resolveActiveUiEntry,
  resolveVaultFilePath,
  createUiSnapshot,
  listUiSnapshots,
  rollbackUiSnapshot,
  resetUiToFactory,
  getActiveUiDir,
} = require('../../dist/desktop/ui-manager.js');
const {
  getConfigFilePath,
  loadConfig,
  updateConfig,
  parseVaultArg,
} = require('../../dist/desktop/config.js');

const REPO_FACTORY_RENDERER = path.resolve(process.cwd(), 'dist/renderer');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('active UI slot bootstraps from built Vue renderer, auto-syncs clean builds, and preserves custom edits', () => {
  const tmp = makeTempDir('oneark-ui-boot-');
  const factoryV1 = path.join(tmp, 'factory-v1');
  const factoryV2 = path.join(tmp, 'factory-v2');
  const uiDir = path.join(tmp, 'ui');

  fs.mkdirSync(factoryV1, { recursive: true });
  fs.writeFileSync(path.join(factoryV1, 'index.html'), '<h1>v1</h1>', 'utf-8');

  fs.mkdirSync(factoryV2, { recursive: true });
  fs.writeFileSync(path.join(factoryV2, 'index.html'), '<h1>v2</h1>', 'utf-8');

  try {
    const first = ensureActiveUiBootstrapped(factoryV1, uiDir);
    assert.equal(first.bootstrapped, true);
    assert.equal(first.synced, false);

    // Clean unmodified slot auto-syncs when factory build changes.
    const synced = ensureActiveUiBootstrapped(factoryV2, uiDir);
    assert.equal(synced.bootstrapped, false);
    assert.equal(synced.synced, true);
    assert.equal(
      fs.readFileSync(path.join(getActiveUiDir(uiDir), 'index.html'), 'utf-8'),
      '<h1>v2</h1>',
    );

    // Once user/agent modifies active slot, subsequent boots preserve it without silent overwrite.
    fs.writeFileSync(path.join(getActiveUiDir(uiDir), 'index.html'), '<h1>custom</h1>', 'utf-8');
    const kept = ensureActiveUiBootstrapped(factoryV1, uiDir);
    assert.equal(kept.bootstrapped, false);
    assert.equal(kept.synced, false);
    assert.equal(
      fs.readFileSync(path.join(getActiveUiDir(uiDir), 'index.html'), 'utf-8'),
      '<h1>custom</h1>',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('security guards block path traversal and symlink escape for UI entries and vault files', () => {
  const tmp = makeTempDir('oneark-sec-');
  const uiDir = path.join(tmp, 'ui');
  const vaultDir = path.join(tmp, 'vault');
  const outsideFile = path.join(tmp, 'secret.txt');

  fs.mkdirSync(vaultDir, { recursive: true });
  fs.writeFileSync(outsideFile, 'secret-data', 'utf-8');
  fs.writeFileSync(path.join(vaultDir, 'ok.md'), '# ok', 'utf-8');
  fs.symlinkSync(outsideFile, path.join(vaultDir, 'leak.md'));

  try {
    ensureActiveUiBootstrapped(REPO_FACTORY_RENDERER, uiDir);
    const resolvedEntry = resolveActiveUiEntry(uiDir);
    assert.ok(resolvedEntry.entryPath.endsWith('index.html'));

    assert.throws(
      () => resolveActiveUiEntry(uiDir, '../../secret.txt'),
      (err) => err && err.code === 'PATH_OUT_OF_UI_DIR',
    );

    const safeFile = resolveVaultFilePath(vaultDir, 'ok.md');
    assert.equal(safeFile, fs.realpathSync(path.join(vaultDir, 'ok.md')));

    assert.throws(
      () => resolveVaultFilePath(vaultDir, '../secret.txt'),
      (err) => err && err.code === 'PATH_OUT_OF_VAULT',
    );

    assert.throws(
      () => resolveVaultFilePath(vaultDir, 'leak.md'),
      (err) => err && err.code === 'PATH_OUT_OF_VAULT',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AC14 base: snapshots support LRU pruning, safe ID check, rollback, and factory reset with backup', () => {
  const tmp = makeTempDir('oneark-snap-');
  const uiDir = path.join(tmp, 'ui');
  const snapDir = path.join(tmp, 'ui-snapshots');

  try {
    ensureActiveUiBootstrapped(REPO_FACTORY_RENDERER, uiDir);
    const entryPath = path.join(getActiveUiDir(uiDir), 'index.html');
    const originalHtml = fs.readFileSync(entryPath, 'utf-8');

    createUiSnapshot(uiDir, snapDir, 's1', 3);
    createUiSnapshot(uiDir, snapDir, 's2', 3);
    createUiSnapshot(uiDir, snapDir, 's3', 3);
    createUiSnapshot(uiDir, snapDir, 's4', 3);
    assert.equal(listUiSnapshots(snapDir).length, 3);

    fs.writeFileSync(entryPath, '<!-- good-custom -->', 'utf-8');
    const goodSnap = createUiSnapshot(uiDir, snapDir, 'good-custom', 3);

    // Corrupt active slot as a bad UI edit.
    fs.writeFileSync(entryPath, '<!-- broken-white-screen -->', 'utf-8');

    assert.throws(
      () => rollbackUiSnapshot(uiDir, snapDir, '../evil'),
      (err) => err && err.code === 'INVALID_SNAPSHOT_ID',
    );

    const rolled = rollbackUiSnapshot(uiDir, snapDir, goodSnap.snapshotId);
    assert.equal(rolled.snapshotId, goodSnap.snapshotId);
    assert.equal(fs.readFileSync(entryPath, 'utf-8'), '<!-- good-custom -->');

    const reset = resetUiToFactory(REPO_FACTORY_RENDERER, uiDir, snapDir);
    assert.ok(reset.backupSnapshotId);
    assert.equal(fs.readFileSync(entryPath, 'utf-8'), originalHtml);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('config supports defaults, ONEARK_HOME isolation, corruption fallback, updates, and --vault args', () => {
  const tmp = makeTempDir('oneark-cfg-');
  const prevEnv = process.env.ONEARK_HOME;
  process.env.ONEARK_HOME = tmp;

  try {
    const cfg = loadConfig();
    assert.equal(cfg.closeToTray, true);
    assert.equal(cfg.externalEditor, 'typora');
    assert.ok(cfg.uiDir.startsWith(tmp));

    const updated = updateConfig({
      activeVaultPath: '/tmp/oneark-demo',
      externalEditor: 'obsidian',
      closeToTray: false,
    });
    assert.equal(updated.externalEditor, 'obsidian');
    assert.equal(updated.closeToTray, false);
    assert.equal(loadConfig().activeVaultPath, '/tmp/oneark-demo');

    // Corrupt config.json -> recovers cleanly with defaults.
    fs.writeFileSync(getConfigFilePath(), '{broken-json', 'utf-8');
    const recovered = loadConfig();
    assert.equal(recovered.closeToTray, true);
    assert.equal(recovered.externalEditor, 'typora');

    assert.equal(parseVaultArg(['electron', '.', '--vault', '/tmp/a']), path.resolve('/tmp/a'));
    assert.equal(parseVaultArg(['electron', '.', '--vault=/tmp/b']), path.resolve('/tmp/b'));
  } finally {
    if (prevEnv === undefined) delete process.env.ONEARK_HOME;
    else process.env.ONEARK_HOME = prevEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Audit P2: ensureActiveUiBootstrapped ignores Windows metadata files, preserves same-version custom UI, and snapshots before upgrading across appVersion', () => {
  const tmp = makeTempDir('oneark-ui-upgrade-');
  const factory041 = path.join(tmp, 'factory-041');
  const factory042 = path.join(tmp, 'factory-042');
  const uiDir = path.join(tmp, 'ui');
  const snapDir = path.join(tmp, 'snapshots');

  fs.mkdirSync(factory041, { recursive: true });
  fs.writeFileSync(path.join(factory041, 'index.html'), '<h1>0.4.1</h1>', 'utf-8');
  fs.writeFileSync(path.join(factory041, 'Thumbs.db'), 'win-thumb-noise', 'utf-8');

  fs.mkdirSync(factory042, { recursive: true });
  fs.writeFileSync(path.join(factory042, 'index.html'), '<h1>0.4.2</h1>', 'utf-8');
  fs.writeFileSync(path.join(factory042, 'desktop.ini'), '[.ShellClassInfo]', 'utf-8');

  try {
    const boot = ensureActiveUiBootstrapped(factory041, uiDir, {
      appVersion: '0.4.1',
      snapshotsDir: snapDir,
    });
    assert.equal(boot.bootstrapped, true);
    assert.equal(fs.existsSync(path.join(getActiveUiDir(uiDir), 'Thumbs.db')), false);

    // User customizes UI while staying on 0.4.1 -> restart on 0.4.1 preserves customization
    fs.writeFileSync(path.join(getActiveUiDir(uiDir), 'index.html'), '<h1>0.4.1-user-custom</h1>', 'utf-8');
    const sameVer = ensureActiveUiBootstrapped(factory041, uiDir, {
      appVersion: '0.4.1',
      snapshotsDir: snapDir,
    });
    assert.equal(sameVer.synced, false);
    assert.equal(
      fs.readFileSync(path.join(getActiveUiDir(uiDir), 'index.html'), 'utf-8'),
      '<h1>0.4.1-user-custom</h1>',
    );

    // Upgrading app binary to 0.4.2 snapshots custom 0.4.1 UI and activates 0.4.2 factory UI
    const upgraded = ensureActiveUiBootstrapped(factory042, uiDir, {
      appVersion: '0.4.2',
      snapshotsDir: snapDir,
    });
    assert.equal(upgraded.synced, true);
    assert.ok(upgraded.backupSnapshotId, 'Expected automatic backup snapshot before version upgrade sync');
    assert.equal(
      fs.readFileSync(path.join(getActiveUiDir(uiDir), 'index.html'), 'utf-8'),
      '<h1>0.4.2</h1>',
    );
    const snaps = listUiSnapshots(snapDir);
    assert.equal(snaps.length, 1);
    assert.match(snaps[0].reason, /auto-before-upgrade-0\.4\.2/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Windows startup fast-path: FACTORY_STAMP_FILE and slotStatKey skip asset readFileSync on warm boot while detecting live edits', (t) => {
  const {
    computeDirectoryFingerprint,
    computeDirectoryStatKey,
    FACTORY_STAMP_FILE,
  } = require('../../dist/desktop/ui-manager.js');
  const tmp = makeTempDir('oneark-ui-fastboot-');
  const factoryDir = path.join(tmp, 'factory');
  const uiDir = path.join(tmp, 'ui');

  fs.mkdirSync(path.join(factoryDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(factoryDir, 'index.html'), '<!doctype html><script src="./assets/app.js"></script>', 'utf-8');
  fs.writeFileSync(path.join(factoryDir, 'assets', 'app.js'), 'console.log("oneark");', 'utf-8');
  fs.writeFileSync(
    path.join(factoryDir, FACTORY_STAMP_FILE),
    JSON.stringify({
      factoryBuildId: computeDirectoryFingerprint(factoryDir),
      statKey: computeDirectoryStatKey(factoryDir),
    }),
    'utf-8',
  );

  try {
    const first = ensureActiveUiBootstrapped(factoryDir, uiDir, { appVersion: '0.4.3' });
    assert.equal(first.bootstrapped, true);

    // Spy on fs.readFileSync during warm boot: only tiny .json stamps should be read, ZERO HTML/JS asset reads!
    const origRead = fs.readFileSync;
    const assetReads = [];
    const spy = t.mock.method(fs, 'readFileSync', (targetPath, ...rest) => {
      const p = String(targetPath);
      if (p.endsWith('.html') || p.endsWith('.js') || p.endsWith('.css')) {
        assetReads.push(p);
      }
      return origRead.call(fs, targetPath, ...rest);
    });
    try {
      const warm = ensureActiveUiBootstrapped(factoryDir, uiDir, { appVersion: '0.4.3' });
      const entry = resolveActiveUiEntry(uiDir);
      assert.equal(warm.bootstrapped, false);
      assert.equal(warm.synced, false);
      assert.equal(entry.buildId, first.buildId);
      assert.deepEqual(assetReads, [], 'Warm UI bootstrap & entry resolution must read 0 HTML/JS/CSS asset bodies');
    } finally {
      spy.mock.restore();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
