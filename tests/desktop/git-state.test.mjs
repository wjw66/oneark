import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/core/workspace/store');
const { exportGitState, importGitState } = require('../../dist/core/modules/sync/git-state');
const { setDigestSchedule } = require('../../dist/core/modules/dream/digest-schedule');
const { readFavorites, writeFavorites } = require('../../dist/core/modules/favorites/store');

function copySnapshot(from, to) {
  const folder = '.oneark-state';
  fs.mkdirSync(path.join(to, folder), { recursive: true });
  fs.copyFileSync(path.join(from, folder, 'workspace.snapshot'), path.join(to, folder, 'workspace.snapshot'));
}

test('the Windows guide commands transfer state, nested favorites and Dream receipts using Git', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-git-transfer-'));
  const remote = path.join(root, '远程仓库.git');
  const source = path.join(root, '电脑一');
  const target = path.join(root, '电脑二');
  const cli = new URL('../../dist/cli/index.js', import.meta.url);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (cwd, message) => git(cwd, '-c', 'user.name=OneArk CI', '-c', 'user.email=oneark@example.invalid', 'commit', '-m', message);
  const snapshot = '.oneark-state/workspace.snapshot';
  const run = (vault, ...args) => execFileSync(process.execPath, [
    fileURLToPath(cli), vault, ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const store = new WorkspaceStore();
  try {
    git(root, 'init', '--bare', '--initial-branch=main', remote);
    git(root, 'clone', remote, source);
    fs.writeFileSync(path.join(source, '资料.md'), '# 共享资料\n');
    store.open(source);
    store.createTodo({ title: '实际 Git 交接' });
    const db = store.getDataDb();
    const capture = store.createQuickCapture({ requestId: 'git-inbox', kind: 'text', text: '同一条判断。' }).docs[0];
    setDigestSchedule(db, true);
    writeFavorites(source, {
      revision: readFavorites(source).revision,
      folders: [{ id: 'parent', title: '现场配置', parentId: null, purpose: '用资料恢复开发环境' },
        { id: 'child', title: '工具', parentId: 'parent' }],
      items: [{ id: 'reference', folderId: 'child', title: '安装说明', kind: 'url',
        url: 'https://example.org/setup', note: '', tags: [], createdAt: new Date().toISOString() }],
    });
    store.close();
    const { batch } = JSON.parse(run(source, 'dream-claim', 'inbox'));
    fs.writeFileSync(path.join(source, batch.receiptPath), JSON.stringify({
      outcomes: [{ path: capture.relPath, state: 'no-value', reason: '此前已登记相同判断' }],
    }));
    assert.equal(JSON.parse(run(source, 'dream-finish', 'inbox', batch.batchId, '--receipt')).state, 'completed');
    run(source, 'export-state');
    git(source, 'add', '--', snapshot, '资料.md', '.oneark-favorites.json', capture.relPath);
    commit(source, 'Save workspace state');
    git(source, 'push', 'origin', 'main');

    git(root, 'clone', remote, target);
    assert.ok(!fs.existsSync(path.join(target, '.ark', 'data.db')));
    run(target, 'import-state', '--apply');
    store.open(target);
    assert.ok(store.getWorkbenchSnapshot().todos.some(item => item.title === '实际 Git 交接'));
    assert.equal(readFavorites(target).folders.find(row => row.id === 'child').parentId, 'parent');
    assert.equal(readFavorites(target).folders.find(row => row.id === 'parent').purpose, '用资料恢复开发环境');
    assert.equal(readFavorites(target).items[0].folderId, 'child');
    assert.equal(store.getDataDb().dream.listProcessedSources('inbox', 'v1').get(capture.assetId)?.errorMessage, '此前已登记相同判断');
    assert.equal(JSON.parse(run(target, 'dream-claim', 'inbox')).state, 'already-completed');
    assert.equal(fs.existsSync(path.join(target, batch.receiptPath)), false);
    store.close();
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Git state moves a task and read history between two closed vaults', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-git-state-'));
  const a = path.join(root, '第一台');
  const b = path.join(root, '第二台');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  for (const vault of [a, b]) fs.writeFileSync(path.join(vault, '说明.md'), '# 共享文档');
  const store = new WorkspaceStore();
  try {
    const initial = store.open(a);
    const doc = store.getWorkbenchSnapshot().docs[0];
    store.setDocReadStatus(doc.assetId, true);
    const todo = store.createTodo({ title: '校验环境' });
    assert.throws(() => exportGitState(a), /请完全退出/);
    store.close();
    assert.equal(exportGitState(a).changed, true);
    assert.equal(exportGitState(a).changed, false);
    copySnapshot(a, b);
    assert.equal(importGitState(b).changed, true);

    assert.equal(store.open(b).workspaceId, initial.workspaceId);
    assert.equal(store.getWorkbenchSnapshot().docs[0].readStatus, 'read');
    store.toggleTodo(todo.taskId);
    store.close();
    exportGitState(b);
    copySnapshot(b, a);
    assert.throws(() => exportGitState(a), /另一份业务快照/);
    const imported = importGitState(a);
    assert.equal(fs.existsSync(imported.backupPath), true);
    store.open(a);
    assert.equal(store.getWorkbenchSnapshot().todos.find(item => item.taskId === todo.taskId).done, true);
    store.close();

    store.open(b);
    store.createTodo({ title: '第二台的后续任务' });
    store.close();
    exportGitState(b);
    copySnapshot(b, a);
    store.open(a);
    store.createTodo({ title: '第一台尚未同步' });
    store.close();
    assert.throws(() => importGitState(a), /已保留两端数据/);
    store.open(a);
    assert.ok(store.getWorkbenchSnapshot().todos.some(item => item.title === '第一台尚未同步'));
    assert.ok(!store.getWorkbenchSnapshot().todos.some(item => item.title === '第二台的后续任务'));
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('exportGitState strips disk-backed assets.body cache from workspace.snapshot while preserving quick notes and lossless search recovery', () => {
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-git-slim-'));
  const a = path.join(root, '机器甲');
  const b = path.join(root, '机器乙');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  const largeDocBody = '# 架构长文\n\n唯一检索锚点_SLIM_SNAPSHOT_ANCHOR\n\n' + '架构细节段落与实验对比记录。\n'.repeat(16000);
  for (const vault of [a, b]) {
    fs.mkdirSync(path.join(vault, '02-areas/AI技术'), { recursive: true });
    fs.writeFileSync(path.join(vault, '02-areas/AI技术/长文资料.md'), largeDocBody, 'utf8');
  }

  const store = new WorkspaceStore();
  try {
    store.open(a);
    const diskDoc = store.getWorkbenchSnapshot().docs.find(d => d.relPath === '02-areas/AI技术/长文资料.md');
    store.setDocReadStatus(diskDoc.assetId, true);
    const quick = store.createQuickCapture({
      requestId: 'slim-quick-1',
      kind: 'text',
      text: '跨机保留随手记正文_QUICK_BODY_ANCHOR',
    }).docs[0];
    store.close();

    const localDbSizeBefore = fs.statSync(path.join(a, '.ark/data.db')).size;
    const exported = exportGitState(a);
    assert.equal(exported.changed, true);
    assert.equal(exportGitState(a).changed, false);

    // Live data.db must remain untouched, while workspace.snapshot shrinks dramatically
    assert.equal(fs.statSync(path.join(a, '.ark/data.db')).size, localDbSizeBefore);
    const snapshotPath = path.join(a, '.oneark-state/workspace.snapshot');
    const snapshotSize = fs.statSync(snapshotPath).size;
    assert.ok(
      snapshotSize < localDbSizeBefore * 0.45,
      `Expected compacted snapshot (${snapshotSize} B) to be <45% of live data.db (${localDbSizeBefore} B)`,
    );

    const inspectSnap = new DatabaseSync(snapshotPath, { readOnly: true });
    try {
      const diskRow = inspectSnap.prepare('SELECT body FROM assets WHERE is_inbox = 0 AND rel_path = ?').get('02-areas/AI技术/长文资料.md');
      const inboxRow = inspectSnap.prepare('SELECT body FROM assets WHERE is_inbox = 1 AND asset_id = ?').get(quick.assetId);
      assert.equal(diskRow.body, '');
      assert.match(inboxRow.body, /QUICK_BODY_ANCHOR/);
    } finally {
      inspectSnap.close();
    }

    // Copy snapshot (and quick note file) to Machine B, import, open, and verify lossless recovery
    copySnapshot(a, b);
    fs.mkdirSync(path.dirname(path.join(b, quick.relPath)), { recursive: true });
    fs.copyFileSync(path.join(a, quick.relPath), path.join(b, quick.relPath));
    assert.equal(importGitState(b).changed, true);

    store.open(b);
    const restoredDoc = store.getWorkbenchSnapshot().docs.find(d => d.relPath === '02-areas/AI技术/长文资料.md');
    assert.equal(restoredDoc.readStatus, 'read');
    assert.match(store.getDocumentBody(restoredDoc.assetId), /SLIM_SNAPSHOT_ANCHOR/);
    assert.equal(store.searchWorkbench('SLIM_SNAPSHOT_ANCHOR').docs.length, 1);
    assert.equal(store.searchWorkbench('QUICK_BODY_ANCHOR').docs.length, 1);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Audit P0-2: exportGitState succeeds when raw .ark/data.db exceeds 100 MB due to disk assets.body cache and compacts snapshot under 2 MB', () => {
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-git-100mb-'));
  const vault = path.join(root, '大资料库');
  fs.mkdirSync(vault, { recursive: true });
  fs.writeFileSync(path.join(vault, 'note.md'), '# 标题\n正文小文件\n', 'utf8');

  const store = new WorkspaceStore();
  try {
    store.open(vault);
    const todo = store.createTodo({ title: '百兆库同步保留待办' });
    store.close();

    // Inflate disk-backed assets.body in .ark/data.db past 104 MB (simulating thousands of long HTML/MD reports)
    const dbPath = path.join(vault, '.ark/data.db');
    const db = new DatabaseSync(dbPath);
    try {
      const chunk = 'X'.repeat(8 * 1024 * 1024); // 8 MB per row x 14 rows = 112 MB
      const ins = db.prepare(
        `INSERT INTO assets(
           asset_id, rel_path, title, container_code, container_label, semantic_role,
           file_type_code, size_bytes, mtime_ms, fs_ino, fingerprint, body, is_inbox, is_missing,
           sort_order, first_seen_at, last_seen_at
         ) VALUES (?, ?, ?, 'root', '', 'root', 'html', ?, 1700000000000, '', 'fp_big', ?, 0, 0, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      );
      db.exec('BEGIN IMMEDIATE');
      for (let i = 0; i < 14; i++) {
        ins.run(`ast_big_${i}`, `reports/big-${i}.html`, `Big Report ${i}`, chunk.length, chunk);
      }
      db.exec('COMMIT');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }

    const rawDbBytes = fs.statSync(dbPath).size;
    assert.ok(rawDbBytes > 105 * 1024 * 1024, `Expected raw data.db > 105 MB, got ${rawDbBytes}`);

    const exported = exportGitState(vault);
    assert.equal(exported.changed, true);
    const snapshotBytes = fs.statSync(path.join(vault, '.oneark-state/workspace.snapshot')).size;
    assert.ok(snapshotBytes < 2 * 1024 * 1024, `Expected compacted snapshot < 2 MB, got ${snapshotBytes}`);

    // Verify importing the compacted snapshot into a second vault preserves tasks & hydrates disk body on openInBackground
    const vaultB = path.join(root, '大资料库副本');
    fs.mkdirSync(vaultB, { recursive: true });
    fs.writeFileSync(path.join(vaultB, 'note.md'), '# 标题\n正文小文件_HYDRATED_ANCHOR\n', 'utf8');
    copySnapshot(vault, vaultB);
    assert.equal(importGitState(vaultB).changed, true);
    store.open(vaultB);
    assert.ok(store.getWorkbenchSnapshot(false).todos.some((t) => t.taskId === todo.taskId));
    assert.equal(store.searchWorkbench('HYDRATED_ANCHOR').docs.length, 1);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
