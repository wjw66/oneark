import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/desktop/storage/workspace-store.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('WorkspaceStore initializes .ark/data.db and index.db idempotently without touching user files', () => {
  const vault = makeTempDir('oneark-vault-init-');
  const notePath = path.join(vault, '01-personal-note.md');
  fs.writeFileSync(notePath, '# 原件内容\n绝不能被修改。', 'utf-8');
  const statBefore = fs.statSync(notePath);

  const store = new WorkspaceStore();
  try {
    const first = store.open(vault);
    assert.equal(first.connected, true);
    assert.ok(first.workspaceId.startsWith('ws_'));
    assert.equal(first.dataDb.schemaVersion, 14);
    assert.equal(first.dataDb.journalMode.toLowerCase(), 'wal');
    assert.equal(first.indexDb.schemaVersion, 1);
    assert.equal(first.indexDb.rebuiltOnOpen, true);
    assert.equal(first.indexDb.rebuildReason, 'missing');

    // Existing user file must remain completely untouched.
    assert.equal(fs.readFileSync(notePath, 'utf-8'), '# 原件内容\n绝不能被修改。');
    assert.equal(fs.statSync(notePath).mtimeMs, statBefore.mtimeMs);

    store.close();

    // Reopening the same vault reuses the exact same workspaceId and does not rebuild index.
    const second = store.open(vault);
    assert.equal(second.workspaceId, first.workspaceId);
    assert.equal(second.indexDb.rebuiltOnOpen, false);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('WorkspaceStore rejects invalid or read-only directories without breaking existing open workspace', () => {
  const validVault = makeTempDir('oneark-vault-valid-');
  const readOnlyVault = makeTempDir('oneark-vault-ro-');
  const store = new WorkspaceStore();

  try {
    const okHealth = store.open(validVault);
    assert.equal(okHealth.connected, true);

    assert.throws(
      () => store.open(path.join(validVault, 'does-not-exist')),
      (err) => err && err.code === 'VAULT_NOT_FOUND',
    );

    const fileAsVault = path.join(validVault, 'plain.txt');
    fs.writeFileSync(fileAsVault, 'hello', 'utf-8');
    assert.throws(
      () => store.open(fileAsVault),
      (err) => err && err.code === 'VAULT_NOT_DIRECTORY',
    );

    // Make directory read-only (skip assertion if running as root where chmod 0o555 is ignored).
    fs.chmodSync(readOnlyVault, 0o555);
    if (process.getuid && process.getuid() !== 0) {
      assert.throws(
        () => store.open(readOnlyVault),
        (err) => err && err.code === 'VAULT_READ_ONLY',
      );
    }

    // Previously opened workspace remains healthy.
    assert.equal(store.getHealth()?.workspaceId, okHealth.workspaceId);
  } finally {
    fs.chmodSync(readOnlyVault, 0o755);
    store.close();
    fs.rmSync(validVault, { recursive: true, force: true });
    fs.rmSync(readOnlyVault, { recursive: true, force: true });
  }
});

test('AC12 base: deleting index.db rebuilds cleanly while preserving all data.db business state and online backup', async () => {
  const vault = makeTempDir('oneark-vault-ac12-');
  const store = new WorkspaceStore();

  try {
    const first = store.open(vault);
    const dataDb = store.getDataDb();
    const indexDb = store.getIndexDb();

    dataDb.setSetting('morning_brief_dir', '02-areas/briefs');
    dataDb.upsertAssetState({
      assetId: 'doc-088',
      readStatus: 'read',
      importance: 'key',
      temperature: 'active',
    });
    dataDb.appendActivity({
      actor: 'user',
      action: 'mark_read',
      targetId: 'doc-088',
    });

    indexDb.upsertDocument({
      assetId: 'doc-088',
      relPath: '02-areas/notes/方舟计划.md',
      title: '方舟计划检索验证',
      fileType: 'MD',
      body: '包含双字词方舟与特殊字符100%_test和长短语跨重启持久化恢复校验。',
    });

    assert.equal(indexDb.search('方舟').length, 1);
    assert.equal(indexDb.search('100%_test').length, 1);
    assert.equal(indexDb.search('跨重启持久化恢复校验').length, 1);

    const backup = await store.backupDataDb();
    assert.equal(backup.verified, true);
    assert.equal(fs.existsSync(backup.backupPath), true);

    store.close();

    // Remove only index.db (+ WAL/SHM).
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${first.indexDb.path}${suffix}`, { force: true });
    }

    const reopened = store.open(vault);
    assert.equal(reopened.workspaceId, first.workspaceId);
    assert.equal(reopened.indexDb.rebuiltOnOpen, true);
    assert.equal(reopened.indexDb.rebuildReason, 'missing');
    assert.equal(reopened.indexDb.docCount, 0);

    // Business state in data.db is 100% preserved.
    assert.equal(store.getDataDb().getSetting('morning_brief_dir'), '02-areas/briefs');
    const state = store.getDataDb().getAssetState('doc-088');
    assert.equal(state?.readStatus, 'read');
    assert.equal(state?.importance, 'key');

    // Manual rebuildIndex also works without touching data.db.
    const manualRebuild = store.rebuildIndex('manual-test');
    assert.equal(manualRebuild.health.rebuildReason, 'manual-test');
    assert.equal(store.getDataDb().getAssetState('doc-088')?.readStatus, 'read');

    // Verify exported backup independently.
    const backupCheck = new DatabaseSync(backup.backupPath, { readOnly: true });
    try {
      const row = backupCheck
        .prepare("SELECT read_status FROM asset_state WHERE asset_id = 'doc-088'")
        .get();
      assert.equal(row?.read_status, 'read');
    } finally {
      backupCheck.close();
    }
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('corrupted index.db self-heals on open while corrupted data.db refuses silent overwrite', () => {
  const vault = makeTempDir('oneark-vault-corrupt-');
  const store = new WorkspaceStore();

  try {
    const init = store.open(vault);
    store.close();

    // Corrupt index.db -> should auto-rebuild cleanly.
    fs.writeFileSync(init.indexDb.path, 'NOT_A_VALID_SQLITE_FILE', 'utf-8');
    const healed = store.open(vault);
    assert.equal(healed.indexDb.rebuiltOnOpen, true);
    assert.equal(healed.workspaceId, init.workspaceId);
    store.close();

    // Corrupt data.db -> must fail safely instead of wiping business data.
    fs.writeFileSync(init.dataDb.path, 'CORRUPTED_DATA_DB_BYTES', 'utf-8');
    assert.throws(
      () => store.open(vault),
      (err) => err && (err.code === 'DATA_DB_CORRUPTED' || err.code === 'DATA_DB_INIT_FAILED'),
    );
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('demo workspace seeds aligned prototype data, persists CRUD, and switches cleanly to an empty real vault', () => {
  const demoDir = makeTempDir('oneark-demo-vault-');
  const realDir = makeTempDir('oneark-real-vault-');
  const store = new WorkspaceStore();

  try {
    // 1. Open demo workspace -> seeded with 11 docs (incl. 3-layer personal memory), 7 todos, 3 reviews, 2 briefs
    const demoHealth = store.open(demoDir, { mode: 'demo' });
    assert.equal(demoHealth.mode, 'demo');
    assert.equal(demoHealth.indexDb.docCount, 11);

    const snap1 = store.getWorkbenchSnapshot();
    assert.equal(snap1.docs.length, 11);
    assert.equal(snap1.todos.length, 7);
    assert.equal(snap1.reviews.length, 3);
    assert.equal(snap1.briefs.length, 2);

    // 2. Real CRUD persisted in SQLite & searchable via index.db
    const quick = store.createQuickNote('测试快记：验证双字词检索');
    assert.equal(quick.isInbox, true);
    assert.equal(fs.existsSync(path.join(demoDir, quick.relPath)), true);

    const searchShort = store.searchWorkbench('双字');
    assert.ok(searchShort.docs.some((d) => d.assetId === quick.assetId));

    const newTodo = store.createTodo({
      title: '核对桌面版首页',
      dueDate: '2026-12-13',
      description: '对齐 HTML 原型',
    });
    store.toggleTodo(newTodo.taskId);
    store.decideReview('rev-001', 'accepted');
    store.saveReflection('闲时整理不打断白天专注工作。');

    // Reopen demo vault -> user actions persist, not overwritten by seed
    store.close();
    store.open(demoDir, { mode: 'demo' });
    const snap2 = store.getWorkbenchSnapshot();
    assert.equal(snap2.docs.length, 12);
    assert.equal(snap2.todos.find((t) => t.taskId === newTodo.taskId)?.done, true);
    assert.equal(snap2.reviews.length, 2);
    assert.equal(snap2.reflection.answerText, '闲时整理不打断白天专注工作。');

    // Reset demo restores original 11/7/3 state
    const resetSnap = store.resetDemoData();
    assert.equal(resetSnap.docs.length, 11);
    assert.equal(resetSnap.todos.length, 7);
    assert.equal(resetSnap.reviews.length, 3);

    // 3. Switch seamlessly to a brand-new real vault -> zero demo data leaked!
    const realHealth = store.open(realDir, { mode: 'real' });
    assert.equal(realHealth.mode, 'real');
    const realSnap = store.getWorkbenchSnapshot();
    assert.equal(realSnap.mode, 'real');
    assert.equal(realSnap.docs.length, 0);
    assert.equal(realSnap.todos.length, 0);
    assert.equal(realSnap.reviews.length, 0);
    assert.equal(realSnap.briefs.length, 0);

    // Real vault protects against accidental resetDemoData
    assert.throws(
      () => store.resetDemoData(),
      (err) => err && err.code === 'NOT_DEMO_WORKSPACE',
    );
  } finally {
    store.close();
    fs.rmSync(demoDir, { recursive: true, force: true });
    fs.rmSync(realDir, { recursive: true, force: true });
  }
});
