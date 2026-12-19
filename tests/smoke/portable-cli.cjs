// Run against an extracted Windows package. No imports from the checkout.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.argv[2]) throw Error('Expected path to the extracted OneArk-win32-x64 directory');
const app = fs.realpathSync(process.argv[2]);
const dist = path.join(app, 'resources', 'app', 'dist');
const cli = path.join(dist, 'cli', 'index.js');
for (const file of [cli, path.join(dist, 'desktop', 'main.js'), path.join(app, 'OneArk.exe'),
  path.join(app, 'resources', 'default-ui', 'index.html')]) fs.accessSync(file);

const { WorkspaceStore } = require(path.join(dist, 'core/workspace/store.js'));
const { setDigestSchedule } = require(path.join(dist, 'core/modules/dream/digest-schedule.js'));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-portable-')));
const vault = path.join(root, '测试 库');
const project = '03-projects/连接恢复';
const evidence = project + '/验证.md';
const backup = path.join(root, '备份');
const restored = path.join(root, '恢复 后');
const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' }));
const store = new WorkspaceStore();
try {
  fs.mkdirSync(path.join(vault, project), { recursive: true });
  fs.writeFileSync(path.join(vault, evidence), '# 连接恢复\n断线重连测试通过，负载测试待验证。');
  const id = store.open(vault).workspaceId;
  const note = store.createQuickCapture({ requestId: 'offline', kind: 'text', text: '断线后重连，保留原数据。' }).docs[0];
  setDigestSchedule(store.getDataDb(), true);
  store.close();

  const outputs = [];
  for (const kind of ['inbox', 'work-capture', 'weekly-review']) {
    // Index the preceding tasks' drafts before taking the weekly snapshot.
    if (kind === 'weekly-review') {
      store.open(vault);
      store.close();
    }
    const inbox = kind === 'inbox';
    const target = inbox ? [kind] : [kind, project];
    if (!inbox) assert.equal(run(vault, 'dream-configure', ...target, '--apply', project).enabled, true);
    const { state, batch } = run(vault, 'dream-claim', ...target);
    assert.equal(state, 'claimed');
    const expected = kind === 'weekly-review' ? [evidence, ...outputs] : [inbox ? note.relPath : evidence];
    assert.deepEqual(batch.sources.map(row => row.path).sort(), expected.sort());
    const output = inbox ? project + '/归纳.md' : batch.outputPath;
    const receipt = inbox ? { outputs: [output], outcomes: [] } : {
      state: 'draft', title: kind, markdown: '# 连接恢复\n\n验证记录见 ' + evidence, sources: [evidence],
    };
    if (inbox) fs.writeFileSync(path.join(vault, output), [
      '---', 'generatedBy: agent', 'digestedFrom:', '  - ' + note.relPath,
      'diffSummary: 记录断线测试', '---', '', '断线后重连，保留原数据。', '',
    ].join('\n'));
    fs.writeFileSync(path.join(vault, batch.receiptPath), JSON.stringify(receipt));
    const finish = () => run(vault, 'dream-finish', ...target, batch.batchId, ...(inbox ? ['--receipt'] : []));
    const result = finish();
    assert.equal(result.state, 'completed');
    assert.equal(finish().state, 'completed');
    if (!inbox) assert.equal(result.path, output);
    outputs.push(output);
  }
  assert.equal(new Set(outputs).size, 3);
  run(vault, 'backup-workspace', backup);
  run(backup, 'restore-workspace', restored);
  assert.equal(run(restored, 'status').workspaceId, id);
  for (const rel of [...outputs, evidence, note.relPath]) {
    assert.deepEqual(fs.readFileSync(path.join(restored, rel)), fs.readFileSync(path.join(vault, rel)));
  }
  store.open(restored);
  assert.equal(store.listCaptureDigests().length, 1);
  assert.equal(store.listCaptureDigests()[0].status, 'pending_review');
  store.close();
  assert.equal(run(restored, 'dream-claim', 'inbox').state, 'already-completed');
  assert.equal(run(restored, 'dream-claim', 'work-capture', project).state, 'empty');
  assert.equal(run(restored, 'dream-claim', 'weekly-review', project).state, 'already-completed');
  console.log('PASS extracted CLI: inbox, work-capture, weekly-review, replay, backup, restore and reopen');
} finally {
  store.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
