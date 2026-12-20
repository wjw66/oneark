import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';
import { claimDigestBatch, finishDigestBatch, setDigestSchedule } from '../../dist/core/modules/dream/digest-schedule.js';
import { claimProjectDream, configureProjectDream, finishProjectDream } from '../../dist/core/modules/dream/project-schedule.js';
import { localDay } from '../../dist/core/util/local-day.js';
import { updateReadingReview, setReadingReminders, listReadingReviews } from '../../dist/core/modules/reader/reading-review.js';
import { ReminderScheduler } from '../../dist/desktop/reminders/scheduler.js';
import { readFavorites, withFavoriteSources, writeFavorites } from '../../dist/core/modules/favorites/store.js';
import { projectWeekReview, reviewProjects } from '../../dist/core/modules/goals/project-review.js';
import { listProjectVerifications, updateProjectVerification } from '../../dist/core/modules/verification/project-verification.js';

function withVault(run) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-loop-'));
  const vault = path.join(fs.realpathSync(folder), '中文知识库');
  fs.mkdirSync(vault);
  const store = new WorkspaceStore();
  try {
    fs.writeFileSync(path.join(vault, '资料.md'), '# 资料\n验证恢复和版本。');
    store.open(vault);
    return run(store, vault, folder);
  } finally {
    store.close();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 4 });
  }
}

function cli(root, operation, ...args) {
  return JSON.parse(execFileSync(process.execPath, ['dist/cli/index.js', root, operation, ...args], { encoding: 'utf8' }));
}

test('scheduled handoff claims only inbox notes, requires discovered output and recovers expired work', () => {
  withVault((store, vault) => {
    const db = store.getDataDb();
    const now = new Date(2026, 11, 19, 12);
    assert.equal(claimDigestBatch(db, vault, now).state, 'paused');
    const create = requestId => store.createQuickCapture({ requestId, kind: 'text', text: requestId }).docs[0];
    const first = create('first');
    create('second');
    setDigestSchedule(db, true);
    assert.equal(cli(vault, 'digest-status', '--apply').enabled, true);
    const { batch } = claimDigestBatch(db, vault, now);
    assert.equal(batch.sources.length, 2);
    assert.ok(batch.sources.every(source => source.path.startsWith('.ark/inbox/') && source.version.length === 64));
    assert.equal(claimDigestBatch(db, vault, now).state, 'busy');
    assert.equal(finishDigestBatch(db, vault, batch.batchId, false, now).missing, 2);
    const digest = source => {
      fs.writeFileSync(path.join(vault, `归纳-${source.assetId}.md`),
        `---\ngeneratedBy: agent\ndigestedFrom:\n  - ${source.path}\ndiffSummary: 核对原始记录\n---\n\n本轮真实产物。\n`);
      store.syncFromWatcher();
    };
    digest(batch.sources.find(row => row.assetId === first.assetId));
    assert.equal(finishDigestBatch(db, vault, batch.batchId, false, now).missing, 1);
    const later = new Date(+now + 31 * 60_000);
    const retry = claimDigestBatch(db, vault, later).batch;
    assert.notEqual(retry.batchId, batch.batchId);
    assert.equal(retry.sources.length, 1);
    assert.throws(() => finishDigestBatch(db, vault, batch.batchId, false, later), { code: 'STALE_DIGEST_BATCH' });
    digest(retry.sources[0]);
    assert.equal(finishDigestBatch(db, vault, retry.batchId, false, later).state, 'completed');
    assert.equal(finishDigestBatch(db, vault, retry.batchId, false, later).state, 'completed');
    assert.equal(claimDigestBatch(db, vault, later).state, 'already-completed');
    setDigestSchedule(db, false);
    assert.equal(claimDigestBatch(db, vault, later).state, 'paused');
    assert.ok(store.listCaptureDigests().every(row => row.status === 'pending_review'));
  });
});

test('a quick note edited during a lease stays eligible for fresh output', () => {
  withVault((store, vault) => {
    const db = store.getDataDb();
    const now = new Date(2026, 11, 19, 12);
    const doc = store.createQuickCapture({ requestId: 'edit', kind: 'text', text: '原理解' }).docs[0];
    const output = path.join(vault, '归纳.md');
    setDigestSchedule(db, true);
    const { batch } = claimDigestBatch(db, vault, now);
    fs.writeFileSync(output, `---\ndigestedFrom: "${doc.relPath}"\n---\n\n旧理解。\n`);
    store.syncFromWatcher();
    fs.appendFileSync(path.join(vault, doc.relPath), '新增反例。\n');
    assert.equal(finishDigestBatch(db, vault, batch.batchId, false, now).changed, 1);
    assert.equal(finishDigestBatch(db, vault, batch.batchId, true, now).state, 'released');
    const next = claimDigestBatch(db, vault, now).batch;
    assert.equal(next.sources[0].assetId, doc.assetId);
    assert.equal(finishDigestBatch(db, vault, next.batchId, false, now).missing, 1);
    fs.appendFileSync(output, '核对新增反例后的结论。\n');
    store.syncFromWatcher();
    assert.equal(finishDigestBatch(db, vault, next.batchId, false, now).state, 'completed');
  });
});

test('external digest command claims, releases and finishes against persisted discovery', () => {
  withVault((store, vault) => {
    const doc = store.createQuickCapture({ requestId: 'cli-source', kind: 'text', text: 'CLI 原件' }).docs[0];
    setDigestSchedule(store.getDataDb(), true);
    const dreamInbox = (action, batch) => cli(vault, 'dream-' + action, 'inbox', ...(batch ? [batch] : []));
    const first = dreamInbox('claim');
    assert.equal(first.state, 'claimed');
    assert.equal(first.batch.sources[0].path, doc.relPath);
    assert.equal(dreamInbox('finish', first.batch.batchId).state, 'awaiting-evidence');
    assert.equal(dreamInbox('release', first.batch.batchId).state, 'released');
    const second = dreamInbox('claim');
    assert.notEqual(second.batch.batchId, first.batch.batchId);
    assert.throws(() => dreamInbox('finish', first.batch.batchId), /领取已失效/);
    fs.writeFileSync(path.join(vault, 'CLI 归纳.md'), `---\ndigestedFrom: "${doc.relPath}"\n---\n\n归纳结果。\n`);
    store.syncFromWatcher();
    assert.equal(dreamInbox('finish', second.batch.batchId).state, 'completed');
    assert.equal(dreamInbox('finish', second.batch.batchId).state, 'completed');
    assert.equal(store.listCaptureDigests()[0].status, 'pending_review');
  });
});

test('inbox finish validates and registers explicit Markdown outputs before the desktop reopens', () => {
  withVault((store, vault) => {
    const project = '03-projects/Offline';
    fs.mkdirSync(path.join(vault, project, '私密'), { recursive: true });
    fs.writeFileSync(path.join(vault, project, 'README.md'), '# Synthetic project');
    const create = (requestId) => store.createQuickCapture({ requestId, kind: 'text', text: requestId }).docs[0];
    const first = create('offline one');
    const second = create('offline two');
    store.syncFromWatcher();
    setDigestSchedule(store.getDataDb(), true);
    store.close();
    const { batch } = cli(vault, 'dream-claim', 'inbox');
    assert.equal(batch.sources.length, 2);
    const write = (relative, source, text) => fs.writeFileSync(path.join(vault, relative),
      `---\ngeneratedBy: agent\ndigestedFrom:\n  - ${source}\ndiffSummary: Updated test evidence\n---\n\n${text}\n`);
    const a = project + '/First.md';
    const b = project + '/Second.md';
    const restricted = project + '/私密/Bad.md';
    write(a, first.relPath, 'Valid first result.');
    write(restricted, second.relPath, 'This must not be recorded.');
    assert.throws(() => cli(vault, 'dream-finish', 'inbox', batch.batchId, restricted), /产物必须/);
    assert.equal(cli(vault, 'dream-finish', 'inbox', batch.batchId, a).missing, 1);
    write(b, '.ark/inbox/not-in-batch.md', 'Wrong reference.');
    assert.throws(() => cli(vault, 'dream-finish', 'inbox', batch.batchId, b), /本批原件路径/);
    write(b, second.relPath, '');
    assert.throws(() => cli(vault, 'dream-finish', 'inbox', batch.batchId, b), /正文/);
    write(b, second.relPath, 'Valid second result.');
    assert.equal(cli(vault, 'dream-finish', 'inbox', batch.batchId, b).state, 'completed');
    assert.equal(cli(vault, 'dream-finish', 'inbox', batch.batchId, a, b).state, 'completed');
    store.open(vault);
    const digests = store.listCaptureDigests();
    assert.equal(digests.length, 2);
    assert.ok(digests.every(row => row.status === 'pending_review'));
    assert.deepEqual(new Set(digests.map(row => row.targetDocPath)), new Set([a, b]));
    assert.ok(store.getDreamActivitySnapshot().artifacts.some(row => row.relPath === a && row.targetDocId));
  });
});

test('inbox receipts preserve partial progress and requeue only unresolved or edited versions', () => {
  withVault((store, vault) => {
    const project = '03-projects/快记回执';
    fs.mkdirSync(path.join(vault, project), { recursive: true });
    store.syncFromWatcher();
    const db = store.getDataDb();
    const create = id => store.createQuickCapture({ requestId: id, kind: 'text', text: id }).docs[0];
    const original = create('new-value');
    const duplicate = create('same-value');
    const deferred = create('missing-evidence');
    const retry = create('retry-later');
    setDigestSchedule(db, true);
    const { batch } = cli(vault, 'dream-claim', 'inbox');
    assert.equal(batch.sources.length, 4);
    const output = project + '/归纳.md';
    fs.writeFileSync(path.join(vault, output),
      `---\ngeneratedBy: agent\ndigestedFrom:\n  - ${original.relPath}\ndiffSummary: 新增结论\n---\n\n真实产物。\n`);
    const receiptFile = path.join(vault, batch.receiptPath);
    const partial = { outputs: [output], outcomes: [{ path: duplicate.relPath, state: 'no-value', reason: '结论重复' }] };
    const submit = receipt => {
      fs.writeFileSync(receiptFile, JSON.stringify(receipt));
      return cli(vault, 'dream-finish', 'inbox', batch.batchId, '--receipt');
    };
    assert.equal(submit(partial).missing, 2);
    assert.equal(submit(partial).missing, 2);
    assert.throws(() => submit({ ...partial, outcomes: [{ ...partial.outcomes[0], reason: '另一个理由' }] }), /已记录/);
    const final = { outputs: [output], outcomes: [...partial.outcomes,
      { path: deferred.relPath, state: 'deferred', reason: '缺复验结果' },
      { path: retry.relPath, state: 'retry', reason: '阅读中断' },
    ] };
    assert.equal(submit(final).state, 'completed');
    assert.equal(submit(final).state, 'completed');
    assert.throws(() => submit({ ...final, outcomes: final.outcomes.slice(0, 1) }), /另一份回执/);
    assert.equal(store.listCaptureDigests().length, 1);
    const later = new Date(Date.now() + 25 * 3_600_000);
    fs.appendFileSync(path.join(vault, duplicate.relPath), '\n补充新的判断。');
    const next = claimDigestBatch(db, vault, later).batch;
    assert.deepEqual(new Set(next.sources.map(row => row.path)), new Set([duplicate.relPath, deferred.relPath, retry.relPath]));
  });
});

test('work capture requires a status for each unquoted source and can resume an older bounded backlog', () => {
  withVault((store, vault) => {
    const project = '03-projects/成果补跑';
    fs.mkdirSync(path.join(vault, project), { recursive: true });
    const now = new Date();
    const add = (name, age = 0) => {
      const relative = project + '/' + name + '.md';
      const filename = path.join(vault, relative);
      fs.writeFileSync(filename, '# ' + name);
      const date = new Date(+now - age * 86_400_000);
      fs.utimesSync(filename, date, date);
      return relative;
    };
    const useful = add('关键判断');
    const routine = add('普通日志');
    const deferred = add('后续补证');
    const old = add('十日前的证据', 10);
    store.syncFromWatcher();
    const db = store.getDataDb();
    const command = (op, ...args) => cli(vault, 'dream-' + op, 'work-capture', project, ...args);
    assert.throws(() => command('configure', '--apply', project, '--since', '2026-02-30'), /起始日期/);
    configureProjectDream(db, vault, 'work-capture', project, project, undefined, now);
    const later = new Date(+now + 12 * 86_400_000);
    const { batch } = claimProjectDream(db, vault, 'work-capture', project, later);
    assert.deepEqual(new Set(batch.sources.map(row => row.path)), new Set([useful, routine, deferred]));
    const receipt = { state: 'draft', title: '关键取舍', markdown: '已核对事实。', sources: [useful] };
    const finish = body => finishProjectDream(db, vault, 'work-capture', project, batch.batchId, body, later);
    assert.throws(() => finish(receipt), /每份来源/);
    assert.throws(() => finish({ state: 'no-outcome', reason: '仅批次级理由' }), /每份来源/);
    assert.equal(fs.existsSync(path.join(vault, batch.outputPath)), false);
    const outcomes = [{ path: routine, state: 'no-value', reason: '例行操作' },
      { path: deferred, state: 'deferred', reason: '待补实测' }];
    assert.equal(finish({ ...receipt, outcomes }).state, 'completed');
    assert.equal(claimProjectDream(db, vault, 'work-capture', project, later).state, 'empty');
    const since = localDay(new Date(+now - 12 * 86_400_000));
    assert.equal(command('configure', '--apply', project, '--since', since).workSince, since);
    const resumed = claimProjectDream(db, vault, 'work-capture', project, new Date(+later + 25 * 3_600_000)).batch;
    assert.deepEqual(resumed.sources.map(row => row.path), [old, deferred]);
  });
});

test('WorkBuddy contract limits work capture to one project and rejects changed sources and conflicting receipts', () => {
  withVault((store, vault) => {
    const project = '03-projects/项目甲';
    for (const dir of [project, project + '/私密', '03-projects/项目乙']) fs.mkdirSync(path.join(vault, dir), { recursive: true });
    const evidence = project + '/关键决策.md';
    fs.writeFileSync(path.join(vault, evidence), '# 经过验证的取舍');
    fs.writeFileSync(path.join(vault, project, '私密', '隐私.md'), '# 私密');
    fs.writeFileSync(path.join(vault, '03-projects/项目乙', '别的项目.md'), '# 其他');
    store.syncFromWatcher();
    const command = (action, ...args) => cli(vault, 'dream-' + action, 'work-capture', project, ...args);
    assert.equal(command('claim').state, 'paused');
    assert.throws(() => command('configure', '--apply', project + '/私密'), /授权的归档位置/);
    assert.equal(command('configure', '--apply', project).enabled, true);
    const first = command('claim').batch;
    assert.deepEqual(first.sources.map(row => row.path), [evidence]);
    assert.equal(command('claim').state, 'busy');
    const draft = { state: 'draft', title: '连接恢复的取舍', markdown: '# 事实和证据\n\n补充连接恢复条件。',
      sources: [evidence] };
    const write = (batch, receipt) => fs.writeFileSync(path.join(vault, batch.receiptPath), JSON.stringify(receipt));
    write(first, draft);
    fs.appendFileSync(path.join(vault, evidence), '\n后续验证补充。');
    assert.throws(() => command('finish', first.batchId), /来源内容已变化/);
    assert.equal(command('release', first.batchId).state, 'released');
    const second = command('claim').batch;
    assert.notEqual(first.sources[0].version, second.sources[0].version);
    write(second, { ...draft, sources: ['03-projects/项目乙/别的项目.md'] });
    assert.throws(() => command('finish', second.batchId), /本批来源/);
    assert.equal(fs.existsSync(path.join(vault, second.outputPath)), false);
    write(second, draft);
    const target = path.join(vault, second.outputPath);
    fs.writeFileSync(target, '# 本人草稿');
    assert.throws(() => command('finish', second.batchId), /保留现有文件/);
    assert.equal(fs.readFileSync(target, 'utf8'), '# 本人草稿');
    fs.unlinkSync(target);
    assert.deepEqual(command('finish', second.batchId), { state: 'completed', path: second.outputPath });
    assert.deepEqual(command('finish', second.batchId), { state: 'completed', path: second.outputPath });
    assert.throws(() => command('finish', first.batchId), /领取已失效/);
    write(second, { ...draft, title: '错误重放' });
    assert.throws(() => command('finish', second.batchId), /另一份回执/);
    const savedDraft = fs.readFileSync(path.join(vault, second.outputPath), 'utf8');
    assert.match(savedDraft, /连接恢复的取舍/);
    assert.doesNotMatch(savedDraft, /错误重放/);
    store.syncFromWatcher();
    assert.equal(command('claim').state, 'empty');
    const routine = project + '/普通日志.md';
    fs.writeFileSync(path.join(vault, routine), '# 普通修复');
    store.syncFromWatcher();
    const noOutcome = command('claim').batch;
    assert.deepEqual(noOutcome.sources.map(row => row.path), [routine]);
    write(noOutcome, { state: 'no-outcome', reason: '例行变更，留在项目日志。' });
    assert.deepEqual(command('finish', noOutcome.batchId), { state: 'completed', path: null });
    assert.equal(command('claim').state, 'empty');
  });
});

test('weekly Dream uses the same project projection and preserves an existing same-week report', () => {
  withVault((store, vault) => {
    const project = '03-projects/项目复盘';
    fs.mkdirSync(path.join(vault, project), { recursive: true });
    const evidence = project + '/验证记录.md';
    const readingSource = project + '/另一个原件.md';
    fs.writeFileSync(path.join(vault, evidence), '# 验证\n三轮均完成。');
    fs.writeFileSync(path.join(vault, readingSource), '# 原件\n恢复后确认索引。');
    store.syncFromWatcher();
    const snapshot = store.getWorkbenchSnapshot();
    const match = reviewProjects(snapshot.docs, snapshot.todos).find(row => row.path === project);
    const expected = projectWeekReview(match, snapshot.sampleDay, snapshot.goalOverview);
    const existing = path.join(vault, project, expected.reportName);
    fs.writeFileSync(existing, '# 本人周复盘');
    store.syncFromWatcher();
    const db = store.getDataDb();
    let sequence = 0;
    const writeVerification = input => updateProjectVerification(db, {
      workspaceId: db.getWorkspaceId(), requestId: 'weekly-verification-' + ++sequence, actor: 'user',
    }, { projectPath: project, ...input });
    const sourceId = snapshot.docs.find(row => row.relPath === evidence).assetId;
    const approved = writeVerification({ action: 'create', sourceId, claim: '主要路径已恢复', criterion: '三轮均通过' });
    writeVerification({ action: 'record', id: approved, version: listProjectVerifications(db, project)[0].version,
      outcome: 'passed', observation: '三轮恢复成功', evidence: '看原件的验证步骤', evidenceDocId: sourceId });
    writeVerification({ action: 'create', sourceId, claim: '负载场景稳定', criterion: '待压力测试' });
    const writeReview = input => updateReadingReview(db, vault, {
      workspaceId: db.getWorkspaceId(), requestId: 'weekly-reading-' + ++sequence, actor: 'user',
    }, input);
    for (const relPath of [evidence, readingSource]) {
      const assetId = snapshot.docs.find(row => row.relPath === relPath).assetId;
      const id = writeReview({ action: 'enqueue', target: { kind: 'document', assetId } });
      const version = () => listReadingReviews(db).find(row => row.id === id).version;
      writeReview({ action: 'answer', id, version: version(), answer: '我的判断：先验证主要路径。', claim: '' });
      if (relPath === readingSource) writeReview({ action: 'feedback', id, version: version(), nextDate: snapshot.sampleDay,
        feedback: { evidence: '索引要恢复', additions: '', corrections: '', omissions: '', suggestion: '' } });
    }
    const command = (action, ...args) => cli(vault, 'dream-' + action, 'weekly-review', project, ...args);
    assert.equal(command('configure', '--apply', project).enabled, true);
    const { batch, weekly } = command('claim');
    assert.deepEqual(weekly.week, expected.week);
    assert.deepEqual([...weekly.evidenceCandidates].sort(), [evidence, readingSource].sort());
    assert.equal(weekly.reading.find(row => row.path === evidence).state, 'compare');
    assert.equal(weekly.reading.find(row => row.path === readingSource).state, 'awaiting-user');
    assert.equal(weekly.reading.find(row => row.path === readingSource).response, undefined);
    assert.equal(weekly.verification.find(row => row.claim === '主要路径已恢复').status, 'passed');
    assert.equal(weekly.verification.find(row => row.claim === '负载场景稳定').status, 'pending');
    assert.deepEqual(weekly.existingReports, [project + '/' + expected.reportName]);
    assert.match(batch.outputPath, /周复盘补充草稿/);
    const receipt = { state: 'draft', title: '周复盘补充草稿', markdown: '# 本周观察\n\n核对连接恢复记录。', sources: [evidence] };
    fs.writeFileSync(path.join(vault, batch.receiptPath), JSON.stringify(receipt));
    assert.equal(command('finish', batch.batchId).state, 'completed');
    assert.equal(fs.readFileSync(existing, 'utf8'), '# 本人周复盘');
    assert.match(fs.readFileSync(path.join(vault, batch.outputPath), 'utf8'), /核对连接恢复记录/);
    store.syncFromWatcher();
    assert.equal(command('claim').state, 'already-completed');
    const additional = project + '/同周新增的证据.md';
    fs.writeFileSync(path.join(vault, additional), '# 新证据\n补充复验结果。');
    store.syncFromWatcher();
    const next = command('claim').batch;
    assert.ok(next.sources.some(row => row.path === additional));
    assert.ok(next.sources.every(row => row.path !== batch.outputPath));
    assert.notEqual(next.outputPath, batch.outputPath);
    fs.writeFileSync(path.join(vault, next.receiptPath), JSON.stringify({ ...receipt, sources: [additional] }));
    assert.equal(command('finish', next.batchId).state, 'completed');
    store.syncFromWatcher();
    assert.equal(command('claim').state, 'already-completed');
    assert.equal(fs.readFileSync(existing, 'utf8'), '# 本人周复盘');
    assert.match(fs.readFileSync(path.join(vault, batch.outputPath), 'utf8'), /核对连接恢复记录/);
  });
});

function reviewExample(store, vault) {
  const db = store.getDataDb();
  const doc = store.getWorkbenchSnapshot().docs.find(row => row.relPath === '资料.md');
  let count = 0;
  const write = input => updateReadingReview(db, vault, {
    actor: 'user', requestId: 'review-test-' + ++count, workspaceId: db.getWorkspaceId(),
  }, input);
  const row = () => listReadingReviews(db)[0];
  const id = write({ action: 'enqueue', target: { kind: 'document', assetId: doc.assetId } });
  write({ action: 'answer', id, version: row().version, answer: '说明了恢复和版本。', claim: '' });
  write({ action: 'feedback', id, version: row().version, nextDate: '2099-06-10',
    feedback: { evidence: '资料原文', additions: '', corrections: '', omissions: '', suggestion: '' } });
  return { write, row, id, db };
}

test('reading reminders respect opt-in, defer dates and daily deduplication across reopen', () => {
  withVault((store, vault) => {
    const { write, row, id, db } = reviewExample(store, vault);
    let support = true;
    const notifications = [];
    const clicks = [];
    const scheduler = new ReminderScheduler({
      store, dispatcher: { isSupported: () => support,
        send: entry => { notifications.push(entry); return { delivered: true, reason: '' }; } },
      onFocusReading: value => clicks.push(value),
    });
    const tick = (day, hour) => scheduler.tickNow(new Date(2099, 5, day, hour).toISOString());
    tick(10, 10);
    assert.equal(notifications.length, 0);
    setReadingReminders(db, true);
    tick(9, 11);
    tick(10, 8);
    assert.equal(notifications.length, 0);
    write({ action: 'defer', id, version: row().version });
    assert.equal(row().deferredUntil, '2099-06-11');
    assert.equal(row().attempts[0].nextDate, '2099-06-10');
    write({ action: 'skip', id, version: row().version });
    tick(11, 10);
    assert.equal(notifications.length, 0);
    write({ action: 'resume', id, version: row().version });
    tick(12, 10);
    support = false;
    tick(11, 10);
    support = true;
    assert.equal(notifications.length, 0);
    tick(11, 12);
    assert.equal(notifications.length, 1);
    assert.ok(!notifications[0].body.includes('资料.md'));
    const workspaceId = db.getWorkspaceId();
    notifications[0].onClick();
    assert.deepEqual(clicks, [workspaceId]);
    assert.equal(db.listTodos().length, 0);
    store.close();
    store.open(vault);
    tick(11, 13);
    assert.equal(notifications.length, 1);
  });
});

test('Dream resumes on a restored workspace without reusing a staged receipt or repeating a completed source', () => {
  withVault((store, vault, parent) => {
    const project = '03-projects/恢复续跑';
    const oldSource = project + '/已完成记录.md';
    const nextSource = project + '/处理中记录.md';
    fs.mkdirSync(path.join(vault, project), { recursive: true });
    fs.writeFileSync(path.join(vault, oldSource), '# 缓存取舍已有证据');
    store.syncFromWatcher();
    const command = (at, action, ...args) => cli(at, 'dream-' + action, 'work-capture', project, ...args);
    const write = (at, batch, title, source) => fs.writeFileSync(path.join(at, batch.receiptPath),
      JSON.stringify({ state: 'draft', title, markdown: '# 本人判断与结果', sources: [source] }));
    assert.equal(command(vault, 'configure', '--apply', project).enabled, true);
    const completed = command(vault, 'claim').batch;
    write(vault, completed, '已归纳结果', oldSource);
    assert.equal(command(vault, 'finish', completed.batchId).state, 'completed');
    fs.writeFileSync(path.join(vault, nextSource), '# 第二份待核对记录');
    store.syncFromWatcher();
    const active = command(vault, 'claim').batch;
    assert.deepEqual(active.sources.map(row => row.path), [nextSource]);
    write(vault, active, '旧机暂存回执', nextSource);
    store.close();

    const backup = path.join(parent, '备份副本');
    const restored = path.join(parent, '另一台机器 的库');
    cli(vault, 'backup-workspace', backup);
    cli(backup, 'restore-workspace', restored);
    assert.equal(fs.existsSync(path.join(restored, active.receiptPath)), false);
    assert.equal(command(restored, 'claim').state, 'busy');
    assert.equal(command(restored, 'release', active.batchId).state, 'released');
    const resumed = command(restored, 'claim').batch;
    assert.notEqual(resumed.batchId, active.batchId);
    assert.deepEqual(resumed.sources.map(row => row.path), [nextSource]);
    assert.ok(fs.existsSync(path.dirname(path.join(restored, resumed.receiptPath))),
      '新批次必须有本地回执目录，不依赖重新配置');
    write(restored, active, '过期批次', nextSource);
    assert.throws(() => command(restored, 'finish', active.batchId), /领取已失效/);
    write(restored, resumed, '恢复后结果', nextSource);
    assert.equal(command(restored, 'finish', resumed.batchId).state, 'completed');
    assert.equal(command(restored, 'claim').state, 'empty');
    assert.match(fs.readFileSync(path.join(restored, completed.outputPath), 'utf8'), /已归纳结果/);
    assert.match(fs.readFileSync(path.join(restored, resumed.outputPath), 'utf8'), /恢复后结果/);
    assert.equal(fs.existsSync(path.join(vault, resumed.outputPath)), false);
  });
});

test('workspace backup and restore commands preserve original files, reviews and favorites without replacing a destination', () => {
  withVault((store, vault, parent) => {
    const { db } = reviewExample(store, vault);
    const workspaceId = db.getWorkspaceId();
    store.createQuickCapture({ requestId: 'back-up', kind: 'text', text: '随手记留存' });
    const rel = '资料.md';
    const doc = store.getWorkbenchSnapshot().docs.find(row => row.relPath === rel);
    const favorites = writeFavorites(vault, { revision: '', folders: [], items: [{ id: 'bookmark', kind: 'document', relPath: rel,
      assetId: doc.assetId, folderId: null, title: '待核对', createdAt: new Date().toISOString(),
      archivedAt: new Date().toISOString(), note: '保留分类及用途', tags: [] }] }, db);
    const baseline = favorites.items[0].reviewedVersion;
    assert.equal(withFavoriteSources(favorites, db).sources.bookmark.version, baseline);
    const moved = '资料已移动.md';
    fs.renameSync(path.join(vault, rel), path.join(vault, moved));
    store.syncFromWatcher();
    assert.equal(withFavoriteSources(favorites, db).sources.bookmark.relPath, moved);
    fs.appendFileSync(path.join(vault, moved), '\n记录新发现。\n');
    store.syncFromWatcher();
    assert.notEqual(withFavoriteSources(favorites, db).sources.bookmark.version, baseline);
    fs.renameSync(path.join(vault, moved), path.join(vault, rel));
    store.syncFromWatcher();
    const backup = path.join(parent, '独立备份');
    const restored = path.join(parent, '另一端');
    fs.mkdirSync(path.join(vault, '空目录'));
    fs.writeFileSync(path.join(vault, '.ark/profile.json'), '{}\n');
    const run = (root, operation, target) => cli(root, operation, target);
    assert.throws(() => run(vault, 'backup-workspace', backup), /日志/);
    store.close();
    assert.equal(run(vault, 'backup-workspace', backup).workspaceId, workspaceId);
    assert.equal(fs.existsSync(path.join(backup, 'vault/.ark/index.db')), false);
    assert.throws(() => run(backup, 'restore-workspace', vault), /目标已存在/);
    assert.equal(run(backup, 'restore-workspace', restored).workspaceId, workspaceId);
    assert.deepEqual(fs.readdirSync(path.join(restored, '空目录')), []);
    assert.equal(fs.readFileSync(path.join(restored, '.ark/profile.json'), 'utf8'), '{}\n');
    assert.equal(readFavorites(restored).items[0].note, '保留分类及用途');
    assert.ok(readFavorites(restored).items[0].archivedAt);
    store.open(restored);
    assert.ok(store.searchWorkbench('随手记留存').docs.length);
    assert.equal(listReadingReviews(store.getDataDb())[0].attempts[0].feedback.evidence, '资料原文');
    assert.deepEqual(fs.readFileSync(path.join(restored, rel)), fs.readFileSync(path.join(vault, rel)));
    const damaged = path.join(backup, 'vault', rel);
    const bytes = fs.readFileSync(damaged);
    bytes[0] ^= 1;
    fs.writeFileSync(damaged, bytes);
    const rejectedDestination = path.join(parent, '校验失败');
    assert.throws(() => run(backup, 'restore-workspace', rejectedDestination), /文件校验失败/);
    assert.equal(fs.existsSync(rejectedDestination), false);
  });
});

test('offline project claims discover eligible changes without consuming proposals or scanning sibling projects', () => {
  withVault((store, vault) => {
    const project = '03-projects/同步演练';
    const sibling = '03-projects/同步演练二';
    const write = (rel, content) => {
      fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
      fs.writeFileSync(path.join(vault, rel), content);
      return rel;
    };
    const original = write(project + '/设计判断.md', '# 原始判断');
    const other = write(sibling + '/其他.md', '# 其他项目');
    const previous = write(project + '/旧资料.txt', '旧版记录');
    const stale = write(project + '/待移除.md', '将被删除');
    store.syncFromWatcher();
    const originalId = store.getWorkbenchSnapshot().docs.find(d => d.relPath === original).assetId;
    store.setDocReadStatus(originalId, true);
    const cmd = (kind, action, ...args) => cli(vault, 'dream-' + action, kind, project, ...args);
    const work = (action, ...args) => cmd('work-capture', action, ...args);
    const week = (action, ...args) => cmd('weekly-review', action, ...args);
    const before = store.getDataDb().getScanSummary();
    store.close();
    const renamed = project + '/改名.md';
    fs.renameSync(path.join(vault, original), path.join(vault, renamed));
    fs.unlinkSync(path.join(vault, stale));
    fs.unlinkSync(path.join(vault, other));
    write(previous, '新版记录和检索标记');
    const digest = write(project + '/归纳.md', '---\ngeneratedBy: agent\nartifact: false\n---\n归纳');
    const fresh = write(project + '/补录/重试.md', '# 离线新增');
    const proposal = write('.ark/proposals/untouched.json', '{}');
    for (const dir of ['私密', '原始资料', 'private', '归档', 'archive', '.hidden', 'node_modules']) {
      write(project + '/' + dir + '/保密.md', '# 不应出现在任务输入');
    }
    write(sibling + '/新增.md', '不应被索引');
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(vault, sibling), path.join(vault, project, '资料链接'));
      fs.symlinkSync(path.join(vault, sibling, '新增.md'), path.join(vault, project, '外部.md'));
    }
    assert.equal(work('claim').state, 'paused');
    assert.equal(work('configure', '--apply', project).enabled, true);
    assert.equal(week('configure', '--apply', project).enabled, true);
    const { batch } = work('claim');
    assert.deepEqual(batch.sources.map(r => r.path).sort(), [renamed, previous, fresh].sort());
    assert.equal(batch.sources.find(r => r.path === renamed).assetId, originalId);
    const later = write(project + '/新证据.md', '# 批次后新增');
    assert.equal(work('claim').state, 'busy');
    const inspect = (file, sql) => {
      const db = new DatabaseSync(path.join(vault, '.ark', file), { readOnly: true });
      try { return db.prepare(sql).all(); } finally { db.close(); }
    };
    const rows = inspect('data.db', 'SELECT rel_path FROM assets WHERE is_missing=0');
    assert.deepEqual(rows.map(r => r.rel_path).sort(), ['资料.md', other, renamed, previous, fresh, digest].sort());
    assert.deepEqual(JSON.parse(inspect('data.db', "SELECT value_json FROM kv_settings WHERE key='last_scan_summary'")[0].value_json), before);
    assert.equal(inspect('index.db', "SELECT rel_path FROM docs_index WHERE body LIKE '%新版记录和检索标记%'")[0].rel_path, previous);
    assert.equal(fs.readFileSync(path.join(vault, proposal), 'utf8'), '{}');
    write(batch.receiptPath, JSON.stringify({ state: 'draft', title: '重试取舍', markdown: '关键判断', sources: batch.sources.map(r => r.path) }));
    assert.equal(work('finish', batch.batchId).state, 'completed');
    const review = week('claim').batch;
    assert.deepEqual(review.sources.map(r => r.path).sort(), [previous, renamed, digest, fresh, later, batch.outputPath].sort());
    write(review.receiptPath, JSON.stringify({ state: 'draft', title: '首版周复盘', markdown: '周复盘内容', sources: [digest] }));
    assert.equal(week('finish', review.batchId).state, 'completed');
    const saved = fs.readFileSync(path.join(vault, review.outputPath));
    assert.equal(week('claim').state, 'already-completed');
    const supplement = write(project + '/同周补充.md', '新增观察');
    const extra = week('claim').batch;
    assert.match(extra.outputPath, /周复盘补充草稿/);
    assert.ok(extra.sources.some(r => r.path === supplement));
    assert.deepEqual(fs.readFileSync(path.join(vault, review.outputPath)), saved);
    assert.equal(week('release', extra.batchId).state, 'released');
    fs.unlinkSync(path.join(vault, proposal));
    store.open(vault);
    assert.equal(store.getWorkbenchSnapshot().docs.find(d => d.assetId === originalId).readStatus, 'read');
  });
});

test('offline scans abort on incomplete traversal or a concurrent commit and retry without a stale lease', t => {
  withVault((store, vault) => {
    const project = '03-projects/离线变更';
    const folder = path.join(vault, project);
    const child = path.join(folder, '记录');
    fs.mkdirSync(child, { recursive: true });
    const existing = path.join(child, '一.md');
    fs.writeFileSync(existing, '原版');
    const stamp = new Date(Date.now() - 60000);
    fs.utimesSync(existing, stamp, stamp);
    store.syncFromWatcher();
    const db = store.getDataDb();
    configureProjectDream(db, vault, 'work-capture', project, project);
    const claim = () => claimProjectDream(db, vault, 'work-capture', project);
    const first = claim().batch;
    finishProjectDream(db, vault, 'work-capture', project, first.batchId, { state: 'no-outcome', reason: '已知' });
    fs.writeFileSync(existing, '新版');
    fs.utimesSync(existing, stamp, stamp);
    fs.writeFileSync(path.join(child, '二.md'), '新证据');
    const readdir = fs.readdirSync;
    const failed = t.mock.method(fs, 'readdirSync', (dir, options) => {
      if (dir === child) throw new Error('unreadable');
      return readdir(dir, options);
    });
    try { assert.throws(claim, /项目扫描未完成/); } finally { failed.mock.restore(); }
    const race = t.mock.method(fs, 'readdirSync', (dir, options) => {
      if (dir === child) {
        const writer = new DatabaseSync(db.dbPath);
        try { writer.exec("UPDATE kv_settings SET updated_at = 'test' WHERE key='top_level_dirs'"); }
        finally { writer.close(); }
      }
      return readdir(dir, options);
    });
    try { assert.throws(claim, /扫描期间工作区有更新/); } finally { race.mock.restore(); }
    assert.equal(db.listDiskAssets().filter(d => !d.isMissing && d.relPath.startsWith(project)).length, 1);
    const fresh = claim().batch;
    assert.equal(fresh.sources.length, 2);
    assert.notEqual(fresh.sources.find(row => row.assetId === first.sources[0].assetId).version, first.sources[0].version);
    assert.equal(store.searchWorkbench('新版').docs.length, 1);
  });
});

test('a partial scan never replaces a damaged search database or publishes a partial batch', () => {
  withVault((store, vault) => {
    const project = '03-projects/索引恢复';
    fs.mkdirSync(path.join(vault, project), { recursive: true });
    fs.writeFileSync(path.join(vault, project, '已有.md'), '现有资料');
    store.syncFromWatcher();
    configureProjectDream(store.getDataDb(), vault, 'weekly-review', project, project);
    store.close();
    const index = path.join(vault, '.ark', 'index.db');
    fs.writeFileSync(index, 'damaged');
    fs.writeFileSync(path.join(vault, project, '新增.md'), '本周新证据');
    const claim = () => cli(vault, 'dream-claim', 'weekly-review', project);
    assert.throws(claim, /搜索索引不可用/);
    assert.equal(fs.readFileSync(index, 'utf8'), 'damaged');
    const db = new DatabaseSync(path.join(vault, '.ark', 'data.db'), { readOnly: true });
    try { assert.equal(db.prepare("SELECT COUNT(*) n FROM assets WHERE rel_path LIKE '%新增.md'").get().n, 0); }
    finally { db.close(); }
    store.open(vault);
    store.close();
    assert.equal(claim().batch.sources.length, 2);
  });
});
