import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/core/workspace/store');
const { exportGitState, importGitState } = require('../../dist/core/modules/sync/git-state');

function copySnapshot(from, to) {
  const folder = '.oneark-state';
  fs.mkdirSync(path.join(to, folder), { recursive: true });
  fs.copyFileSync(path.join(from, folder, 'workspace.snapshot'), path.join(to, folder, 'workspace.snapshot'));
}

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
