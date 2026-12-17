import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WorkspaceStore } from '../../dist/core/workspace/store.js';

function fixture(t) {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-goals-'));
  const store = new WorkspaceStore();
  t.after(() => {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  });
  return { store, vault };
}

function command(store, requestId) {
  return { workspaceId: store.getHealth().workspaceId, requestId, actor: 'user' };
}

test('Goals keep request identity and immutable history, reject stale edits, and survive restart', (t) => {
  const { store, vault } = fixture(t);
  fs.writeFileSync(path.join(vault, 'reason.md'), '# Original goal rationale');
  fs.writeFileSync(path.join(vault, 'review.md'), '# Reason for changing the date');
  store.open(vault);
  const db = store.getDataDb();
  const docs = store.getWorkbenchSnapshot().docs;
  const originalReason = docs.find((doc) => doc.relPath === 'reason.md').assetId;
  const changeReason = docs.find((doc) => doc.relPath === 'review.md').assetId;
  assert.deepEqual(db.goals.list(), []);

  const create = command(store, 'goal-create');
  const goal = db.goals.create(create, { title: '  Deliver a review  ' });
  assert.equal(goal.title, 'Deliver a review');
  assert.equal(goal.stage, 'exploring');
  assert.equal(goal.dueDate, '');
  assert.deepEqual(db.goals.create(create, { title: '  Deliver a review  ' }), goal);
  assert.throws(() => db.goals.create(create, { title: 'Something else' }), { code: 'REQUEST_CONFLICT' });
  assert.throws(
    () => db.goals.create(command(store, 'invalid-reason'), { title: 'Other vault', reasonDocId: 'elsewhere' }),
    { code: 'GOAL_REASON_NOT_FOUND' },
  );
  assert.throws(
    () => db.goals.create(command(store, 'invalid-date'), { title: 'Wrong date', dueDate: '2027-02-29' }),
    { code: 'INVALID_GOAL_DATE' },
  );
  assert.throws(
    () => db.goals.create({ ...create, workspaceId: 'other' }, { title: 'Other workspace' }),
    { code: 'WORKSPACE_CHANGED' },
  );

  const first = db.goals.update(command(store, 'add-reason'), {
    goalId: goal.goalId, expectedVersion: 1,
    patch: { horizon: 'short', reasonDocId: originalReason },
  });
  const update = command(store, 'move-date');
  const change = {
    goalId: goal.goalId, expectedVersion: first.version,
    patch: { stage: 'in_progress', dueDate: '2028-02-29' },
    changeReasonDocId: changeReason,
  };
  const latest = db.goals.update(update, change);
  assert.deepEqual(db.goals.update(update, change), latest);
  assert.throws(() => db.goals.update(command(store, 'stale'), change), { code: 'STALE_GOAL' });
  const unchanged = db.goals.update(command(store, 'no-op'), {
    goalId: latest.goalId, expectedVersion: latest.version, patch: { stage: latest.stage },
  });
  assert.deepEqual(unchanged, latest);

  store.close();
  store.open(vault);
  assert.deepEqual(store.getDataDb().goals.list(), [latest]);
  const [changed, formed, created] = store.getDataDb().goals.history(goal.goalId);
  assert.equal(created.before, null);
  assert.equal(created.after.stage, 'exploring');
  assert.equal(formed.after.reasonDocId, originalReason);
  assert.equal(changed.before.dueDate, '');
  assert.equal(changed.after.dueDate, '2028-02-29');
  assert.equal(changed.reasonDocId, changeReason);
  assert.equal(changed.actor, 'user');
  assert.equal(changed.changedAt, latest.updatedAt);
});

test('A history write failure rolls back the goal and leaves the request retryable', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const db = store.getDataDb();
  const request = command(store, 'retry-after-failure');
  const writer = new DatabaseSync(path.join(vault, '.ark', 'data.db'));
  try {
    writer.exec(`CREATE TRIGGER fail_goal_history BEFORE INSERT ON goal_history
                 BEGIN SELECT RAISE(ABORT, 'history write failed'); END;`);
    assert.throws(() => db.goals.create(request, { title: 'Atomic goal' }), /history write failed/);
    assert.deepEqual(db.goals.list(), []);
    writer.exec('DROP TRIGGER fail_goal_history');
    const saved = db.goals.create(request, { title: 'Atomic goal' });
    assert.equal(db.goals.history(saved.goalId).length, 1);
  } finally {
    writer.close();
  }
});

test('Schema 12 goals stay in the compatibility summary while migration preserves a verified backup', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const old = { title: 'Legacy goal', stage: 'Planning', nextStep: 'Review', pendingNote: '', linkedDocId: '' };
  store.getDataDb().setSetting('goal_summary', old);
  const task = store.createTodo({ title: 'Existing task' });
  store.close();
  const arkDir = path.join(vault, '.ark');
  const writer = new DatabaseSync(path.join(arkDir, 'data.db'));
  writer.exec(`DROP TABLE goal_history; DROP TABLE goals;
               UPDATE workspace_meta SET value = '12' WHERE key = 'schema_version';`);
  writer.close();

  store.open(vault);
  assert.equal(store.getHealth().dataDb.schemaVersion, 14);
  assert.deepEqual(store.getDataDb().goals.list(), []);
  assert.deepEqual(store.getWorkbenchSnapshot().goal, old);
  assert.equal(store.getDataDb().getTodoById(task.taskId).title, task.title);
  const backupDir = path.join(arkDir, 'backups');
  const snapshot = fs.readdirSync(backupDir).find((file) => file.startsWith('pre-v14-'));
  assert.ok(snapshot);
  const backup = new DatabaseSync(path.join(backupDir, snapshot), { readOnly: true });
  try {
    assert.equal(backup.prepare('PRAGMA quick_check(1)').get().quick_check, 'ok');
    assert.equal(backup.prepare("SELECT value FROM workspace_meta WHERE key = 'schema_version'").get().value, '12');
    assert.deepEqual(JSON.parse(backup.prepare("SELECT value_json FROM kv_settings WHERE key = 'goal_summary'").get().value_json), old);
  } finally {
    backup.close();
  }
});

test('Legacy goal rollback restores absence and refuses to undo a later goal summary', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const db = store.getDataDb();
  const goal = db.goals.create(command(store, 'unrelated-goal'), { title: 'Structured goal' });
  const queue = path.join(vault, '.ark', 'proposals');
  fs.mkdirSync(queue, { recursive: true });
  function propose(name) {
    fs.writeFileSync(path.join(queue, `${name}.json`), JSON.stringify({
      title: name, operation: 'update_goal', newText: name, evidence: 'Test fixture',
    }));
    store.syncFromWatcher();
    return store.listAllReviews('pending').find((review) => review.title === name).reviewId;
  }
  const first = propose('First legacy proposal');
  assert.equal(db.getSetting('goal_summary'), null);
  store.decideReviewProposal({ reviewId: first, action: 'edit_accept', editedSuggestion: 'Edited first result' });
  const second = propose('Second legacy proposal');
  store.decideReviewProposal({ reviewId: second, action: 'accept' });
  assert.throws(() => store.rollbackReviewProposal(first), { code: 'ROLLBACK_CONFLICT' });
  assert.equal(db.getSetting('goal_summary').nextStep, 'Second legacy proposal');
  store.rollbackReviewProposal(second);
  assert.equal(db.getSetting('goal_summary').nextStep, 'Edited first result');
  assert.equal(store.rollbackReviewProposal(first).status, 'rolled_back');
  assert.equal(db.getSetting('goal_summary'), null);
  assert.deepEqual(db.goals.list(), [goal]);
});

test('Schema 13 preserves structured goals, history and receipts while adding milestone relations', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const request = command(store, 'pre-v14-goal');
  const existing = store.getDataDb().goals.create(request, { title: 'Keep goal' });
  store.close();
  const file = path.join(vault, '.ark', 'data.db');
  const writer = new DatabaseSync(file);
  writer.exec(`DROP TABLE goal_tasks; DROP TABLE goal_documents; DROP TABLE goal_focus; DROP TABLE milestones;
               UPDATE workspace_meta SET value = '13' WHERE key = 'schema_version';`);
  writer.close();
  store.open(vault);
  const goals = store.getDataDb().goals;
  assert.deepEqual(goals.overview().goals, [existing]);
  assert.deepEqual(goals.overview().milestones, []);
  assert.equal(goals.history(existing.goalId)[0].after.title, 'Keep goal');
  assert.deepEqual(goals.create(request, { title: 'Keep goal' }), existing);
});

test('Milestones stay independent, can change goals, and reject stale or foreign updates', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const goals = store.getDataDb().goals;
  const goal = goals.create(command(store, 'goal-a'), { title: 'Goal A' });
  const request = command(store, 'first-milestone');
  const created = goals.createMilestone(request, { title: 'Prototype reviewed' });
  assert.equal(created.goalId, null);
  assert.deepEqual(goals.createMilestone(request, { title: 'Prototype reviewed' }), created);
  const { milestoneId, version } = created;
  assert.throws(
    () => goals.updateMilestone(command(store, 'foreign-goal'), {
      milestoneId, expectedVersion: version, patch: { goalId: 'different-workspace' },
    }),
    { code: 'GOAL_NOT_FOUND' },
  );
  const attached = goals.updateMilestone(command(store, 'attach-milestone'), {
    milestoneId, expectedVersion: version, patch: { goalId: goal.goalId, status: 'achieved' },
  });
  assert.equal(attached.goalId, goal.goalId);
  assert.throws(
    () => goals.updateMilestone(command(store, 'stale-milestone'), {
      milestoneId, expectedVersion: version, patch: { goalId: null },
    }),
    { code: 'STALE_MILESTONE' },
  );
  store.close();
  store.open(vault);
  assert.deepEqual(store.getDataDb().goals.overview().milestones, [attached]);
  const independent = store.getDataDb().goals.updateMilestone(command(store, 'detach-milestone'), {
    milestoneId, expectedVersion: attached.version, patch: { goalId: null },
  });
  assert.equal(independent.goalId, null);
  assert.equal(store.getDataDb().goals.list()[0].stage, 'exploring');
});

test('Goal references deduplicate, preserve a missing document and allow working again when restored', (t) => {
  const { store, vault } = fixture(t);
  const docPath = path.join(vault, 'decision.md');
  const contents = '# Decision\n\nReason and evidence.';
  fs.writeFileSync(docPath, contents);
  store.open(vault);
  const goals = store.getDataDb().goals;
  const { goalId } = goals.create(command(store, 'goal'), { title: 'Review' });
  const { assetId } = store.getWorkbenchSnapshot().docs.find((d) => d.relPath === 'decision.md');
  const link = { goalId, kind: 'document', targetId: assetId, linked: true };
  goals.setLink(command(store, 'link-type-1'), link);
  goals.setLink(command(store, 'link-type-2'), link);
  assert.equal(goals.overview().documents.length, 1);
  fs.unlinkSync(docPath);
  store.syncFromWatcher();
  assert.deepEqual(goals.overview().documents.map(({ assetId, available }) => ({ assetId, available })), [
    { assetId, available: false },
  ]);
  fs.writeFileSync(docPath, contents);
  store.syncFromWatcher();
  assert.equal(goals.overview().documents[0].assetId, assetId);
  assert.equal(goals.overview().documents[0].available, true);
  assert.equal(fs.readFileSync(docPath, 'utf8'), contents);
  assert.throws(
    () => goals.setLink(command(store, 'outside-link'), { ...link, targetId: 'foreign-asset' }),
    { code: 'GOAL_DOCUMENT_NOT_FOUND' },
  );
  goals.setLink(command(store, 'unlink'), { ...link, linked: false });
  assert.deepEqual(goals.overview().documents, []);
});

test('Homepage focus is limited to three goals and task completion does not advance a goal', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const db = store.getDataDb();
  const rows = [1, 2, 3, 4].map((n) => db.goals.create(command(store, `goal-${n}`), { title: `Goal ${n}` }));
  const task = store.createTodo({ title: 'Complete first action' });
  db.goals.setLink(command(store, 'link-task'), { goalId: rows[0].goalId, targetId: task.taskId, kind: 'task', linked: true });
  for (const row of rows.slice(0, 3)) {
    db.goals.setFocus(command(store, `focus-${row.goalId}`), row.goalId, true);
  }
  assert.throws(() => db.goals.setFocus(command(store, 'fourth'), rows[3].goalId, true), { code: 'GOAL_FOCUS_LIMIT' });
  store.toggleTodo(task.taskId);
  assert.equal(store.getWorkbenchSnapshot().todos.find((todo) => todo.taskId === task.taskId).done, true);
  assert.deepEqual(db.goals.list().find((row) => row.goalId === rows[0].goalId), rows[0]);
  db.goals.setFocus(command(store, 'unfocus'), rows[0].goalId, false);
  db.goals.setFocus(command(store, 'fourth'), rows[3].goalId, true);
  assert.equal(db.goals.overview().focusedGoalIds.length, 3);
  assert.ok(db.goals.overview().focusedGoalIds.includes(rows[3].goalId));
});

test('Legacy summary imports once on an explicit request and remains available as source', (t) => {
  const { store, vault } = fixture(t);
  store.open(vault);
  const db = store.getDataDb();
  const prior = { title: 'Previous direction', stage: 'Review', nextStep: 'Plan', pendingNote: '', linkedDocId: '' };
  db.setSetting('goal_summary', prior);
  assert.equal(db.goals.overview().legacyImported, false);
  assert.deepEqual(db.goals.overview().goals, []);
  assert.throws(() => db.goals.importLegacy(command(store, 'stale-import'), { ...prior, title: 'Outdated' }), { code: 'STALE_GOAL' });
  const imported = db.goals.importLegacy(command(store, 'first-import'), prior);
  assert.deepEqual(db.goals.importLegacy(command(store, 'duplicate-import'), prior), imported);
  assert.deepEqual(db.goals.overview().legacyGoal, prior);
  assert.equal(db.goals.overview().legacyImported, true);
});
