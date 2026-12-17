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

function copySnapshot(from, to) {
  const folder = '.oneark-state';
  fs.mkdirSync(path.join(to, folder), { recursive: true });
  fs.copyFileSync(path.join(from, folder, 'workspace.snapshot'), path.join(to, folder, 'workspace.snapshot'));
}

test('the Windows guide commands transfer state using Git', () => {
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
    store.close();
    run(source, 'export-state');
    git(source, 'add', '--', snapshot, '资料.md');
    commit(source, 'Save workspace state');
    git(source, 'push', 'origin', 'main');

    git(root, 'clone', remote, target);
    assert.ok(!fs.existsSync(path.join(target, '.ark')));
    run(target, 'import-state', '--apply');
    store.open(target);
    assert.ok(store.getWorkbenchSnapshot().todos.some(item => item.title === '实际 Git 交接'));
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
