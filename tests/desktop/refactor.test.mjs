import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../../dist/desktop/storage/workspace-store.js';

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ark-refactor-')));
  const store = new WorkspaceStore();
  const vault = root + '/vault';
  const file = (name, body) => {
    fs.mkdirSync(path.dirname(vault + '/' + name), { recursive: true });
    fs.writeFileSync(vault + '/' + name, body);
  };
  fs.mkdirSync(vault);
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { store, vault, root, file, dbPath: vault + '/.ark/data.db' };
}

test('R1: committed captures survive failed indexing, retries and restart', (t) => {
  const { store, vault, root } = fixture(t);
  store.open(vault);
  fs.writeFileSync(root + '/sample.txt', 'samplebody');
  const idx = store.getIndexDb();
  idx.upsertDocument = () => {
    throw Error('index unavailable');
  };
  for (const input of [
    { kind: 'text', text: 'findme' },
    { kind: 'link', url: 'https://example.org' },
    { kind: 'file', sourceFilePaths: [root + '/sample.txt'] },
  ]) {
    input.requestId = input.kind;
    const saved = store.createQuickCapture(input);
    assert.equal(saved.indexPending, true);
    const replay = store.createQuickCapture(input);
    assert.equal(replay.deduplicated, true);
    assert.ok(fs.existsSync(path.join(vault, replay.docs[0].relPath)));
  }
  store.close();
  store.open(vault);
  assert.equal(store.searchWorkbench('findme').docs.length, 1);
  assert.equal(store.getWorkbenchSnapshot().docs.length, 3);
});

test('R2: failed candidate cannot replace the live workspace', (t) => {
  const { store, vault, root } = fixture(t);
  const a = store.open(vault);
  fs.mkdirSync(root + '/other');
  const proto = Object.getPrototypeOf(store.getIndexDb());
  const original = proto.replaceAllDocuments;
  proto.replaceAllDocuments = () => {
    throw Error('sync failure');
  };
  try {
    assert.throws(() => store.open(root + '/other'), /sync failure/);
  } finally {
    proto.replaceAllDocuments = original;
  }
  assert.equal(store.getHealth().workspaceId, a.workspaceId);
  store.createTodo({ title: 'still A' });
  store.close();
  store.open(vault);
  assert.equal(store.getWorkbenchSnapshot().todos.length, 1);
});

test('R3: equal timestamp cannot hide a competing memory revision', (t) => {
  const { store, vault, file } = fixture(t);
  const rel = '01-personal/profile.md',
    abs = vault + '/' + rel;
  file(rel, '# 个人画像\n## 身份与职业\nold\n');
  const stamp = new Date(1700000000000);
  fs.utimesSync(abs, stamp, stamp);
  store.open(vault);
  const doc = store.getWorkbenchSnapshot().docs[0];
  const block = store.getPersonalMemory().profileBlocks[0];
  file(rel, '# 个人画像\n## 身份与职业\nnew\n');
  fs.utimesSync(abs, stamp, stamp);
  assert.throws(
    () =>
      store.updateMemoryBlock({
        docId: doc.assetId,
        relPath: rel,
        startLine: 1,
        endLine: 4,
        expectedMtimeMs: stamp.getTime(),
        expectedHash: block?.sourceHash,
        newBody: 'stale',
      }),
    (e) => e.code === 'CONFLICT_MODIFIED',
  );
  assert.ok(fs.readFileSync(abs, 'utf8').includes('new'));
});

test('R4: version gate precedes all DDL and failed activity rolls back mutation', (t) => {
  const { store, vault, dbPath } = fixture(t);
  store.open(vault);
  const task = store.createTodo({ title: 'old' });
  const db = store.getDataDb(),
    original = db.appendActivity;
  db.appendActivity = () => {
    throw Error('activity failed');
  };
  assert.throws(() => store.updateTodo(task.taskId, { title: 'new' }), /activity failed/);
  db.appendActivity = original;
  assert.equal(db.getTodoById(task.taskId).title, 'old');
  store.close();
  const sql = new DatabaseSync(dbPath);
  sql.exec("UPDATE workspace_meta SET value='999' WHERE key='schema_version'; DROP INDEX idx_todos_parent");
  const before = sql.prepare('PRAGMA schema_version').get().schema_version;
  assert.throws(
    () => store.open(vault),
    (e) => e.code === 'DATA_DB_SCHEMA_TOO_NEW',
  );
  assert.equal(sql.prepare('PRAGMA schema_version').get().schema_version, before);
  sql.close();
});

test('R5: scoped search, full text tail, consistent refresh', (t) => {
  const { store, vault, file } = fixture(t);
  for (let i = 0; i < 300; i++) file('A/归纳查询' + i + '.md', 'text');
  file('03-projects/B/one.md', 'x'.repeat(530000) + '归纳查询');
  file('02-areas/AI技术/每日资讯/2026-12-14-AI晨报.html', '<html><title>AI 晨报</title></html>');
  store.open(vault);
  const hits = store.searchWorkbench('归纳查询', { pathPrefix: '03-projects/B' }).docs;
  assert.equal(hits.length, 1);
  const snap = store.getWorkbenchSnapshot();
  const after = store.rescanVault().snapshot;
  assert.ok(snap.briefs.length);
  for (const key of ['briefs', 'projectSuggestions', 'recommendedBriefDirs'])
    assert.deepEqual(after[key], snap[key]);
});

import { executeTask } from '../../dist/core/modules/tasks/service.js';
import { execFileSync } from 'node:child_process';

test('R8: CLI to desktop, durable receipts, optimistic concurrency, workspace guard and parent rollback', (t) => {
  const { store, vault } = fixture(t);
  const { workspaceId } = store.open(vault);
  const context = { workspaceId, requestId: 'create-1', actor: 'cli' };
  const input = { title: 'first', projectId: 'p-1' };
  const cli = (op, command) =>
    JSON.parse(
      execFileSync(process.execPath, ['dist/cli/index.js', vault, op, '--apply'], {
        input: JSON.stringify(command),
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }),
    );
  assert.deepEqual(cli('status', {}), { workspaceId });
  const first = cli('create-todo', { context, input });
  const db = store.getDataDb();
  const task = db.getTodoById(first.taskId);
  assert.equal(task.projectId, 'p-1');
  assert.equal(task.version, first.version);
  const patch = { taskId: first.taskId, patch: { title: 'second' } };
  const edit = { ...context, requestId: 'change', actor: 'user', expectedVersion: first.version };
  const result = executeTask(db, edit, 'update-todo', patch);
  assert.ok(result.version > first.version);
  assert.throws(
    () => executeTask(db, { ...edit, requestId: 'stale' }, 'update-todo', patch),
    (e) => e.code === 'STALE_TASK',
  );
  assert.throws(
    () => executeTask(db, { ...edit, workspaceId: 'elsewhere' }, 'update-todo', patch),
    (e) => e.code === 'WORKSPACE_CHANGED',
  );
  assert.throws(
    () => executeTask(db, context, 'create-todo', { title: 'different' }),
    (e) => e.code === 'REQUEST_CONFLICT',
  );
  const orig = db.attachTodoAsSubtask;
  db.attachTodoAsSubtask = () => {
    throw Error('attach failed');
  };
  const parent = { ...edit, requestId: 'parent', expectedVersion: result.version };
  const parentInput = { sourceTaskId: task.taskId, title: 'parent' };
  assert.throws(() => executeTask(db, parent, 'create-parent', parentInput), /attach failed/);
  assert.equal(db.listTodos().length, 1);
  db.attachTodoAsSubtask = orig;
  const attached = executeTask(db, parent, 'create-parent', parentInput);
  assert.equal(attached.parent.subtasks[0].subtaskId, task.taskId);
  store.close();
  store.open(vault);
  assert.deepEqual(cli('create-todo', { context, input }), first);
  assert.equal(store.getDataDb().listTodos().length, 1);
  assert.equal(store.getDataDb().getTodoById(task.taskId).title, 'second');
});

test('R6/R7: background reconciliation only writes changed rows, refresh carries no text', async (t) => {
  const { store, vault, file } = fixture(t);
  for (let i = 0; i < 100; i++) file('dir/a' + i + '.md', 'body ' + i);
  const { workspaceId } = store.open(vault);
  const idx = store.getIndexDb();
  idx.replaceAllDocuments = () => {
    throw Error('unexpected full rebuild');
  };
  const upsert = idx.upsertDocument.bind(idx);
  let writes = 0;
  idx.upsertDocument = (doc) => {
    writes++;
    upsert(doc);
  };
  file('dir/a0.md', 'replaced only this row');
  const { event } = await store.syncInBackground(['dir/a0.md']);
  assert.equal(event.workspaceId, workspaceId);
  assert.equal(writes, 1);
  assert.equal(event.updatedIds.length, 1);
  const patch = store.getCatalogUpdate(event.updatedIds);
  assert.equal(patch.docs.length, 1);
  assert.equal(patch.docs[0].body, '');
  assert.equal(store.getDocumentBody(event.updatedIds[0]), 'replaced only this row');
  assert.equal(store.searchWorkbench('replaced').docs[0].body, '');
  assert.equal((await store.syncInBackground()).changed, false);
  assert.equal(writes, 1);
  fs.unlinkSync(path.join(vault, 'dir/a0.md'));
  assert.equal((await store.syncInBackground()).event.missingIds.length, 1);
  assert.equal(idx.search('replaced').length, 0);
});

test('R3: memory snapshot and competing revisions survive re-open', (t) => {
  const { store, vault, file } = fixture(t);
  const rel = '01-personal/profile.md',
    body = '# 个人画像\n## 身份与职业\n初始\n';
  file(rel, body);
  store.open(vault);
  const block = store.getPersonalMemory().profileBlocks[0];
  const edit = {
    ...block,
    expectedMtimeMs: block.mtimeMs,
    expectedHash: block.sourceHash,
    newBody: '新版本',
  };
  store.updateMemoryBlock(edit);
  assert.equal(fs.readFileSync(vault + '/.ark/revisions/' + block.sourceHash + '.md', 'utf8'), body);
  assert.throws(
    () => store.updateMemoryBlock(edit),
    (e) => e.code === 'CONFLICT_MODIFIED',
  );
  store.close();
  store.open(vault);
  assert.equal(store.searchWorkbench('新版本').docs.length, 1);
});

test('R8: layer boundaries hold across contracts, core and renderer', () => {
  for (const rel of fs.readdirSync('contracts', { recursive: true }).filter((x) => x.endsWith('.ts'))) {
    const text = fs.readFileSync(path.join('contracts', rel), 'utf8');
    assert.doesNotMatch(
      text,
      /(?:from\s*|require\()['"](?:electron|node:|[^'"]*\/(?:core|desktop|renderer)\/)/,
      `contracts/${rel}`,
    );
  }
  for (const rel of fs.readdirSync('core', { recursive: true }).filter((x) => x.endsWith('.ts'))) {
    const text = fs.readFileSync(path.join('core', rel), 'utf8');
    assert.doesNotMatch(
      text,
      /(?:from\s*|require\()['"](?:electron|[^'"]*\/(?:desktop|renderer)\/)/,
      `core/${rel}`,
    );
  }
  for (const rel of fs
    .readdirSync('renderer', { recursive: true })
    .filter((x) => (x.endsWith('.ts') || x.endsWith('.vue')) && x !== 'env.d.ts')) {
    const text = fs.readFileSync(path.join('renderer', rel), 'utf8');
    assert.doesNotMatch(
      text,
      /(?:from\s*|require\()['"](?:electron|node:|[^'"]*\/(?:core|desktop)\/)/,
      `renderer/${rel}`,
    );
  }
});

test('R4: v10 backup is readable and restorable, failed migration leaves schema intact', (t) => {
  const { store, vault, dbPath } = fixture(t);
  store.open(vault);
  const task = store.createTodo({ title: 'restore-original' });
  store.close();
  const db = new DatabaseSync(dbPath);
  db.exec(`
    DROP TRIGGER bump_task_revision;
    ALTER TABLE todos DROP COLUMN revision;
    ALTER TABLE todos DROP COLUMN project_id;
    DROP TABLE command_receipts;
    UPDATE workspace_meta SET value='10' WHERE key='schema_version';
    CREATE TRIGGER fail_upgrade BEFORE UPDATE ON workspace_meta
    WHEN NEW.key='schema_version' BEGIN SELECT RAISE(ABORT,'migration failure'); END;
  `);
  db.close();
  assert.throws(() => store.open(vault), /migration failure/);
  const before = new DatabaseSync(dbPath);
  assert.equal(
    before.prepare("SELECT value FROM workspace_meta WHERE key='schema_version'").get().value,
    '10',
  );
  assert.ok(
    !before
      .prepare('PRAGMA table_info(todos)')
      .all()
      .some((c) => c.name === 'revision'),
  );
  before.exec('DROP TRIGGER fail_upgrade');
  before.close();
  const saved = new Set(fs.readdirSync(vault + '/.ark/backups'));
  const health = store.open(vault);
  assert.equal(health.dataDb.schemaVersion, 14);
  store.updateTodo(task.taskId, { title: 'changed' });
  store.close();
  const backup = fs.readdirSync(vault + '/.ark/backups').find((n) => !saved.has(n));
  const restore = fixture(t);
  fs.mkdirSync(path.dirname(restore.dbPath));
  fs.copyFileSync(path.join(vault, '.ark/backups', backup), restore.dbPath);
  restore.store.open(restore.vault);
  assert.equal(restore.store.getDataDb().getTodoById(task.taskId).title, 'restore-original');
});

test('R6: simulated watcher failure enters polling and stop releases the fallback', async (t) => {
  const { vault } = fixture(t);
  const { VaultWatcher } = await import('../../dist/desktop/vault/watcher.js');
  const { EventEmitter } = await import('node:events');
  const mockWatcher = Object.assign(new EventEmitter(), { close() {} });
  const original = fs.watch;
  const watcher = new VaultWatcher({ onTrigger: () => {} });
  try {
    fs.watch = () => mockWatcher;
    assert.equal(watcher.start(vault), true);
    mockWatcher.emit('error', new Error('EMFILE'));
    assert.equal(watcher.isActive(), false);
    assert.equal(watcher.isPolling(), true);
  } finally {
    fs.watch = original;
    watcher.stop();
  }
  assert.equal(watcher.isPolling(), false);
});

test('R1: missing original is reported on retry; user input stays recoverable', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const req = { kind: 'text', requestId: 'r1', text: 'one' };
  const doc = store.createQuickCapture(req).docs[0];
  assert.throws(
    () => store.createQuickCapture({ ...req, text: 'two' }),
    (e) => e.code === 'REQUEST_CONFLICT',
  );
  fs.unlinkSync(path.join(vault, doc.relPath));
  assert.throws(
    () => store.createQuickCapture(req),
    (e) => e.code === 'CAPTURE_FILE_MISSING',
  );
  assert.equal(store.getDataDb().getDocBodyById(doc.assetId), 'one');
});

test('R2/R6: background open, manual rescan and stale workspace cancellation', async (t) => {
  const { store, vault, file } = fixture(t);
  file('first.md', 'first-needle');
  const first = await store.openInBackground(vault);
  assert.equal(store.searchWorkbench('first-needle').docs.length, 1);
  file('second.md', 'second-needle');
  const refresh = await store.rescanInBackground();
  assert.equal(refresh.snapshot.docs.length, 2);
  assert.ok(refresh.snapshot.docs.every((d) => d.body === ''));
  const b = fixture(t);
  const late = store.openInBackground(b.vault);
  store.open(vault);
  await assert.rejects(late, (e) => e.code === 'WORKSPACE_CHANGED');
  assert.equal(store.getHealth().workspaceId, first.workspaceId);
  const pending = store.syncInBackground();
  store.open(b.vault);
  assert.equal((await pending).changed, false);
  assert.equal(store.getWorkbenchSnapshot().docs.length, 0);
});

test('R2/R7: openInBackground returns typed path errors and resetDemoData refreshes briefCache with metadata snapshot', async (t) => {
  const { store, vault, file } = fixture(t);
  file('not-a-dir.txt', 'hello');
  const regularFile = path.join(vault, 'not-a-dir.txt');
  store.open(vault, { mode: 'demo' });
  const activeId = store.getHealth().workspaceId;

  await assert.rejects(
    store.openInBackground(path.join(vault, 'missing-dir-xyz')),
    (e) => e.code === 'VAULT_NOT_FOUND',
  );
  await assert.rejects(
    store.openInBackground(regularFile),
    (e) => e.code === 'VAULT_NOT_DIRECTORY',
  );
  assert.equal(store.getHealth().workspaceId, activeId, 'Live workspace must stay intact after invalid openInBackground');

  const resetSnap = store.resetDemoData();
  assert.ok(resetSnap.docs.length > 0 && resetSnap.docs.every((d) => d.body === ''), 'resetDemoData should return metadata-only docs');
  assert.ok(resetSnap.briefs.length > 0, 'resetDemoData should refresh demo briefs');
  const briefHtml = store.getBriefHtmlPreview(resetSnap.briefs[0].briefId);
  assert.ok(briefHtml && briefHtml.includes('<html'), 'briefCache should serve fresh demo brief immediately after reset');
});

test('Audit P1/P2: warm openInBackground skips unchanged disk writes, rescanInBackground serializes watcher sync without STALE_SCAN, and ino=0 never causes false rename pairing', async (t) => {
  // 清理钩子按注册顺序执行，Windows 删除临时目录前必须先释放第二个数据库连接。
  const store2 = new WorkspaceStore();
  t.after(() => store2.close());
  const { store, vault, file } = fixture(t);
  for (let i = 0; i < 25; i++) {
    file(`notes/doc-${i}.md`, `# Document ${i}\n\nWarm cache verification payload ${i}.`);
  }
  await store.openInBackground(vault);
  store.close();

  // Warm reopen via openInBackground should reuse readPriorDiskScanSeed and perform 0 asset row rewrites
  await store2.openInBackground(vault);
  const db2 = store2.getDataDb();
  let syncBatchCalls = 0;
  const origApply = db2.applyDiskSyncBatch.bind(db2);
  db2.applyDiskSyncBatch = (batch) => {
    syncBatchCalls++;
    return origApply(batch);
  };

  // Concurrent manual rescanInBackground + watcher syncInBackground must NOT abort rescan with STALE_SCAN
  const rescanPromise = store2.rescanInBackground();
  const watcherPromise = store2.syncInBackground(['notes/doc-0.md']);
  const [rescanRes, watcherRes] = await Promise.all([rescanPromise, watcherPromise]);
  assert.equal(rescanRes.summary.totalSupported, 25);
  assert.equal(syncBatchCalls, 0, 'Unchanged vault rescan must write 0 asset batches to data.db');
  assert.equal(watcherRes.changed, false);

  // Verify planDiskChanges does not pair unrelated files when fsIno is empty (normalized from stat.ino === 0 on exFAT/SMB)
  const { planDiskChanges } = await import('../../dist/core/vault/sync.js');
  const existingZeroIno = [
    {
      assetId: 'ast_zero_old',
      relPath: 'old-exfat.md',
      title: 'old-exfat',
      containerCode: 'root',
      containerLabel: '',
      semanticRole: 'root',
      fileTypeCode: 'md',
      sizeBytes: 12,
      mtimeMs: 1700000000000,
      fsIno: '',
      fingerprint: 'fp_completely_different_old',
      body: '',
      hasBody: true,
      isInbox: false,
      isMissing: false,
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const scannedZeroIno = [
    {
      relPath: 'new-exfat.md',
      topDir: '',
      title: 'new-exfat',
      fileTypeCode: 'md',
      sizeBytes: 40,
      mtimeMs: 1700000099000,
      createdAtMs: 1700000099000,
      fsIno: '',
      fingerprint: 'fp_brand_new_unrelated',
      body: '# Brand New Unrelated File',
    },
  ];
  const planned = planDiskChanges(
    existingZeroIno,
    scannedZeroIno,
    new Map([['root', 'root']]),
    '2026-02-01T00:00:00.000Z',
    false,
    false,
  );
  assert.equal(planned.renamedCount, 0, 'ino=0 files with distinct fingerprints must never falsely pair as rename');
  assert.equal(planned.newlyDiscovered, 1);
  assert.deepEqual(planned.toMarkMissing, ['ast_zero_old']);
});
