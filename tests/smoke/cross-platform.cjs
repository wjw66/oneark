// Only generated fixtures go into the bundle. Never read a supplied vault.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { WorkspaceStore } = require('../../dist/core/workspace/store');
const { setDigestSchedule } = require('../../dist/core/modules/dream/digest-schedule');
const { readFavorites, writeFavorites } = require('../../dist/core/modules/favorites/store');
const [mode, file] = process.argv.slice(2);
assert.ok(file && ['export', 'import'].includes(mode));
const bundle = path.resolve(file);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-cross-')));
const vault = path.join(root, '交接 演练');
const store = new WorkspaceStore();
const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' });
const run = (...args) => JSON.parse(execFileSync(process.execPath,
  [path.resolve(__dirname, '../../dist/cli/index.js'), vault, ...args], { cwd: root, encoding: 'utf8' }));
const note = '试验.md';
const original = '# 交接样例\n\n同一份原件。\n';
const title = '跨系统复核';
try {
  if (mode === 'export') {
    assert.ok(!fs.existsSync(bundle));
    git('init', '-b', 'main', vault);
    fs.writeFileSync(path.join(vault, note), original);
    store.open(vault);
    store.createTodo({ title });
    store.createQuickCapture({ requestId: 'cross-synthetic', kind: 'text', text: '脱敏的唯一样本' });
    setDigestSchedule(store.getDataDb(), true);
    writeFavorites(vault, { revision: readFavorites(vault).revision, folders: [],
      items: [{ id: 'demo', folderId: null, title, kind: 'url', url: 'https://example.org/',
        note: '', tags: [], createdAt: new Date().toISOString() }] });
    store.close();
    const { batch } = run('dream-claim', 'inbox');
    fs.writeFileSync(path.join(vault, batch.receiptPath), JSON.stringify({
      outcomes: [{ path: batch.sources[0].path, state: 'no-value', reason: '样例重复' }],
    }));
    assert.equal(run('dream-finish', 'inbox', batch.batchId, '--receipt').state, 'completed');
    run('export-state');
    git('-C', vault, 'add', '--', note, '.oneark-favorites.json', '.oneark-state/workspace.snapshot', batch.sources[0].path);
    git('-C', vault, '-c', 'user.name=OneArk CI', '-c', 'user.email=ci@example.invalid', 'commit', '-m', 'Synthetic workspace');
    git('-C', vault, 'bundle', 'create', bundle, 'main');
  } else {
    git('clone', '-b', 'main', bundle, vault);
    assert.equal(fs.existsSync(path.join(vault, '.ark/data.db')), false);
    assert.equal(fs.existsSync(path.join(vault, '.ark/dream-receipts')), false);
    run('import-state', '--apply');
    store.open(vault);
    const snapshot = store.getWorkbenchSnapshot();
    assert.ok(snapshot.todos.some(row => row.title === title));
    const inbox = snapshot.docs.find(row => row.isInbox);
    assert.ok(inbox);
    const receipt = store.getDataDb().dream.listProcessedSources('inbox', 'v1').get(inbox.assetId);
    assert.equal(receipt?.errorMessage, '样例重复');
    assert.equal(readFavorites(vault).items[0].title, title);
    assert.equal(fs.readFileSync(path.join(vault, note), 'utf8'), original);
    store.close();
    assert.ok(['already-completed', 'empty'].includes(run('dream-claim', 'inbox').state));
  }
  console.log('PASS synthetic Git handoff', process.platform, mode);
} finally {
  store.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
