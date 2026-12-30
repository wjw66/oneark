import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-trash-'));
  const file = path.join(root, '打开.md');
  fs.writeFileSync(file, '原始内容 zebra482');
  const store = new WorkspaceStore();
  store.open(root, { mode: 'real' });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const snapshot = () => store.getWorkbenchSnapshot(false);
  const id = snapshot().docs.find(d => d.relPath === '打开.md').assetId;
  return { root, file, store, snapshot, id };
}

test('平台移除跨重扫和重启保留，清空后仍排除，重新收录读取最新原件', async t => {
  const { root, file, store, snapshot, id } = setup(t);
  await store.removeDocument(id, 'platform');
  assert.ok(fs.existsSync(file));
  assert.equal(store.searchWorkbench('zebra482').docHits.length, 0);
  fs.writeFileSync(file, '修改后的文档 zebra874');
  store.rescanVault();
  store.close();
  store.open(root, { mode: 'real' });
  assert.equal(snapshot().docs.length, 0);
  assert.equal(snapshot().documentTrash[0].assetId, id);
  store.clearDocumentTrash([id]);
  store.rescanVault();
  assert.equal(snapshot().docs.length, 0);
  assert.ok(snapshot().documentTrash[0].cleared);
  store.restoreDocument(id);
  assert.equal(snapshot().docs[0].assetId, id);
  assert.equal(store.searchWorkbench('zebra874').docHits.length, 1);
});

test('随手记仅移除可撤销，本地删除必须先从废纸篓恢复', async t => {
  const { root, store, snapshot } = setup(t);
  const [doc] = (await store.createQuickCaptureAsync({ kind: 'text', text: 'capture882' })).docs;
  const file = path.join(root, doc.relPath);
  await store.removeDocument(doc.assetId, 'platform');
  assert.equal(snapshot().docs.some(d => d.isInbox), false);
  store.restoreDocument(doc.assetId);
  const token = store.previewRemoval(doc.assetId).token;
  assert.ok(token);
  const moved = path.join(root, '.test-trash');
  await store.removeDocument(doc.assetId, 'local', token, async p => fs.renameSync(p, moved));
  assert.throws(() => store.restoreDocument(doc.assetId));
  fs.renameSync(moved, file);
  store.restoreDocument(doc.assetId);
  assert.equal(snapshot().docs.find(d => d.isInbox).capturePreview, 'capture882');
});

test('同名新文件独立收录，恢复不能覆盖或继承错误关联', async t => {
  const { store, file, snapshot, id } = setup(t);
  await store.removeDocument(id, 'platform');
  fs.renameSync(file, file + '.bak');
  fs.writeFileSync(file, 'new342');
  store.rescanVault();
  assert.notEqual(snapshot().docs[0].assetId, id);
  assert.throws(() => store.restoreDocument(id));
  assert.equal(fs.readFileSync(file, 'utf8'), 'new342');
});

test('拦截链接、确认后替换、只读和废纸篓失败', async t => {
  const { store, file, snapshot, id } = setup(t);
  const token = store.previewRemoval(id).token;
  assert.ok(token);
  let calls = 0;
  const fail = async () => { calls++; throw Error('系统拒绝'); };
  await assert.rejects(store.removeDocument(id, 'local', token, fail), /系统拒绝/);
  fs.renameSync(file, file + '.bak');
  fs.symlinkSync(file + '.bak', file);
  assert.ok(!store.previewRemoval(id).token);
  await assert.rejects(store.removeDocument(id, 'local', token, fail));
  fs.unlinkSync(file);
  fs.writeFileSync(file, 'different');
  await assert.rejects(store.removeDocument(id, 'local', token, fail));
  assert.equal(calls, 1);
  store.isReadOnly = () => true;
  await assert.rejects(store.removeDocument(id, 'platform'));
  assert.equal(snapshot().docs.length, 1);
  assert.equal(snapshot().documentTrash.length, 0);
});

test('附件只操作库内副本，拒绝确认期间发生的同路径内容变化', async t => {
  const { store, root, file } = setup(t);
  const [doc] = store.createQuickCapture({ kind: 'file', sourceFilePaths: [file], requestId: 'attachment' }).docs;
  const copy = path.join(root, doc.relPath);
  const { token } = store.previewRemoval(doc.assetId);
  fs.appendFileSync(copy, ' changed');
  await assert.rejects(store.removeDocument(doc.assetId, 'local', token));
  assert.ok(fs.existsSync(copy));
  await store.removeDocument(doc.assetId, 'local', store.previewRemoval(doc.assetId).token, async p => {
    assert.equal(fs.realpathSync(copy), p);
    fs.renameSync(p, copy + '.trash');
  });
  assert.equal(fs.readFileSync(file, 'utf8'), '原始内容 zebra482');
});

test('Git 业务快照在另一临时库保持排除，不重放本地删除', async t => {
  const { store, root, file, id } = setup(t);
  const { exportGitState, importGitState } = await import('../../dist/core/modules/sync/git-state.js');
  const peer = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-peer-'));
  t.after(() => fs.rmSync(peer, { recursive: true, force: true }));
  const peerFile = path.join(peer, '打开.md');
  fs.copyFileSync(file, peerFile);
  await store.removeDocument(id, 'local', store.previewRemoval(id).token, async p => fs.renameSync(p, p + '.trash'));
  store.close();
  exportGitState(root);
  fs.cpSync(path.join(root, '.oneark-state'), path.join(peer, '.oneark-state'), { recursive: true });
  importGitState(peer);
  store.open(peer, { mode: 'real' });
  assert.equal(store.getWorkbenchSnapshot(false).docs.length, 0);
  assert.ok(fs.existsSync(peerFile));
  store.restoreDocument(id);
  assert.equal(store.searchWorkbench('zebra482').docHits.length, 1);
  store.close();
});

test('项目局部扫描、索引重建、定时归纳均排除已移除原件', async t => {
  const { store, root } = setup(t);
  const { syncOfflineMarkdownOutputs } = await import('../../dist/core/modules/dream/project-refresh.js');
  const { setDigestSchedule, claimDigestBatch } = await import('../../dist/core/modules/dream/digest-schedule.js');
  const doc = store.createVaultDoc({ dirRelPath: '03-projects/测试', fileName: '周报.md', ext: 'md', initialBody: 'hidden707' });
  const [note] = store.createQuickCapture({ kind: 'text', text: 'pending904', requestId: 'pending' }).docs;
  await store.removeDocument(doc.assetId, 'platform');
  await store.removeDocument(note.assetId, 'platform');
  const db = store.getDataDb();
  syncOfflineMarkdownOutputs(db, root, [doc.relPath]);
  store.rebuildIndex();
  assert.equal(store.searchWorkbench('hidden707').docHits.length, 0);
  assert.equal(store.searchWorkbench('pending904').docHits.length, 0);
  setDigestSchedule(db, true);
  assert.equal(claimDigestBatch(db, root).state, 'empty');
});

test('不同格式的库内原件可恢复，文件夹和缺失文件不得本地删除', async t => {
  const { store, root, file } = setup(t);
  for (const ext of ['pdf', 'docx', 'png', 'mp3', 'mp4', 'html', 'txt']) {
    fs.writeFileSync(path.join(root, 'sample.' + ext), 'synthetic ' + ext);
  }
  store.rescanVault();
  const samples = store.getWorkbenchSnapshot(false).docs.filter(row => row.title === 'sample');
  assert.equal(samples.length, 7);
  for (const doc of samples) {
    const original = path.join(root, doc.relPath);
    const token = store.previewRemoval(doc.assetId).token;
    assert.ok(token, doc.relPath);
    await store.removeDocument(doc.assetId, 'local', token, async p => fs.renameSync(p, p + '.trash'));
    assert.equal(fs.existsSync(original), false);
    fs.renameSync(original + '.trash', original);
    store.syncFromWatcher();
    assert.ok(!store.getDataDb().getDocPreviewMeta(doc.assetId));
    store.restoreDocument(doc.assetId);
    assert.ok(store.getDataDb().getDocPreviewMeta(doc.assetId));
  }
  const id = store.getWorkbenchSnapshot(false).docs.find(d => d.relPath === '打开.md').assetId;
  const token = store.previewRemoval(id).token;
  fs.renameSync(file, file + '.bak');
  assert.ok(!store.previewRemoval(id).token);
  fs.mkdirSync(file);
  await assert.rejects(store.removeDocument(id, 'local', token));
  assert.ok(fs.statSync(file).isDirectory());
});

test('重选原件校验内容与范围，恢复时保留阅读进度', async t => {
  const { store, root, file, id } = setup(t);
  store.getDataDb().setDocReadStatus(id, true);
  await store.removeDocument(id, 'platform');
  const selected = path.join(root, '重新定位.md');
  fs.renameSync(file, selected);
  fs.writeFileSync(file, '同名新文件');
  assert.throws(() => store.restoreDocument(id, file));
  assert.throws(() => store.restoreDocument(id, path.join(root, '..', 'outside.md')));
  store.restoreDocument(id, selected);
  const restored = store.getWorkbenchSnapshot(false).docs.find(row => row.assetId === id);
  assert.equal(restored.relPath, '重新定位.md');
  assert.equal(restored.readStatus, 'read');
  assert.equal(fs.readFileSync(file, 'utf8'), '同名新文件');
});

test('演示库只允许平台移除，重置时移除排除记录', async t => {
  const { store, root, snapshot } = setup(t);
  store.close();
  store.open(path.join(root, 'demo'), { mode: 'demo' });
  const id = snapshot().docs[0].assetId;
  assert.ok(!store.previewRemoval(id).token);
  await assert.rejects(store.removeDocument(id, 'local', 'fake'));
  await store.removeDocument(id, 'platform');
  assert.equal(snapshot().documentTrash.length, 1);
  store.resetDemoData();
  assert.equal(snapshot().documentTrash.length, 0);
});
