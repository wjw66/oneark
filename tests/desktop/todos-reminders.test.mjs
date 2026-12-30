import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { WorkspaceStore } = require('../../dist/desktop/storage/workspace-store.js');
const { ReminderScheduler } = require('../../dist/desktop/reminders/scheduler.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('AC08: Schema v4 -> v5 migration preserves existing todos and maps done to status cleanly', () => {
  const vault = makeTempDir('oneark-v4-migrate-');
  const arkDir = path.join(vault, '.ark');
  fs.mkdirSync(arkDir, { recursive: true });
  const dataDbPath = path.join(arkDir, 'data.db');

  // Seed a legacy v4 database with todos table lacking v5 columns
  const legacy = new DatabaseSync(dataDbPath);
  legacy.exec(`
    CREATE TABLE workspace_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE todos (
      task_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      due_date TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const now = new Date().toISOString();
  legacy
    .prepare('INSERT INTO workspace_meta(key, value, updated_at) VALUES (?, ?, ?)')
    .run('schema_version', '4', now);
  legacy
    .prepare('INSERT INTO workspace_meta(key, value, updated_at) VALUES (?, ?, ?)')
    .run('workspace_id', 'ws_legacy_v4', now);
  legacy
    .prepare(
      `INSERT INTO todos(task_id, title, subtitle, due_date, description, done, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run('t_old_active', '遗留未完成任务', '今天', '2026-12-10', '旧备注', 0, 1, now, now);
  legacy
    .prepare(
      `INSERT INTO todos(task_id, title, subtitle, due_date, description, done, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run('t_old_done', '遗留已完成任务', '已完成', '2026-12-09', '', 1, 2, now, now);
  legacy.close();

  const store = new WorkspaceStore();
  try {
    const health = store.open(vault);
    assert.equal(health.dataDb.schemaVersion, 14);
    assert.equal(health.workspaceId, 'ws_legacy_v4');

    const snapshot = store.getWorkbenchSnapshot();
    const oldActive = snapshot.todos.find((t) => t.taskId === 't_old_active');
    const oldDone = snapshot.todos.find((t) => t.taskId === 't_old_done');
    assert.ok(oldActive);
    assert.equal(oldActive.status, 'active');
    assert.equal(oldActive.done, false);
    assert.equal(oldActive.priority, 'P2');
    assert.equal(oldActive.startDate, '');
    assert.equal(oldActive.projectName, '');
    assert.deepEqual(oldActive.tags, []);
    assert.deepEqual(oldActive.subtasks, []);

    assert.ok(oldDone);
    assert.equal(oldDone.status, 'done');
    assert.equal(oldDone.done, true);
    assert.equal(oldDone.priority, 'P2');
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('AC08 & AC12: Full todo lifecycle (free tags, subtasks invariant, defer, frictionless cancel, index rebuild resilience)', () => {
  const vault = makeTempDir('oneark-ac08-');
  const store = new WorkspaceStore();

  try {
    store.open(vault);

    // 1. Create with free tags (deduped case-insensitively) & reminder
    const created = store.createTodo({
      title: '完成季度路线图评审',
      dueDate: '2026-12-01', // overdue
      description: '重点核对 Q1 里程碑风险',
      tags: ['路线图', '深度工作', '路线图', '  '],
      reminderAt: '2026-12-14T10:30:00.000Z',
    });
    assert.equal(created.status, 'active');
    assert.equal(created.done, false);
    assert.deepEqual(created.tags, ['路线图', '深度工作']);
    assert.equal(created.reminderAt, '2026-12-14T10:30:00.000Z');
    assert.deepEqual(created.subtasks, []);

    // 2. Add two subtasks and complete BOTH -> parent MUST remain active (AC08 invariant)
    const afterSub1 = store.addSubtask(created.taskId, '整理里程碑清单');
    assert.equal(afterSub1.subtasks.length, 1);
    const afterSub2 = store.addSubtask(created.taskId, '同步关键阻塞项');
    assert.equal(afterSub2.subtasks.length, 2);

    const s1Id = afterSub2.subtasks[0].subtaskId;
    const s2Id = afterSub2.subtasks[1].subtaskId;

    const afterToggle1 = store.toggleSubtask(s1Id);
    assert.equal(afterToggle1.subtasks[0].done, true);
    assert.equal(afterToggle1.status, 'active');
    assert.equal(afterToggle1.done, false);

    const afterToggle2 = store.toggleSubtask(s2Id);
    assert.equal(afterToggle2.subtasks[0].done, true);
    assert.equal(afterToggle2.subtasks[1].done, true);
    assert.equal(afterToggle2.status, 'active', 'Completing all subtasks must NEVER auto-complete parent');
    assert.equal(afterToggle2.done, false);

    // 3. Delete one subtask
    const afterDelSub = store.deleteSubtask(s2Id);
    assert.equal(afterDelSub.subtasks.length, 1);

    // 4. Inline update title, free tags, and notes
    const updated = store.updateTodo(created.taskId, {
      title: '完成季度路线图终审',
      tags: ['OKR', '优先级A'],
      description: '已补充数据指标',
    });
    assert.equal(updated.title, '完成季度路线图终审');
    assert.deepEqual(updated.tags, ['OKR', '优先级A']);
    assert.equal(updated.description, '已补充数据指标');

    // 5. Quick defer presets: overdue task remains deferrable & executable
    const deferred1h = store.deferTodo(created.taskId, '1h');
    assert.equal(deferred1h.status, 'active');
    assert.ok(Date.parse(deferred1h.reminderAt) > Date.now() + 50 * 60_000);
    assert.equal(deferred1h.reminderNotifiedFor, '');

    const deferredNextWeek = store.deferTodo(created.taskId, 'next_week');
    assert.ok(deferredNextWeek.dueDate.length === 10);
    assert.equal(deferredNextWeek.status, 'active');

    // 6. Frictionless cancel without any required reason & reopen
    const cancelled = store.updateTodo(created.taskId, { status: 'cancelled' });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.done, false);
    assert.ok(cancelled.cancelledAt.length > 0);

    const reopened = store.updateTodo(created.taskId, { status: 'active' });
    assert.equal(reopened.status, 'active');
    assert.equal(reopened.cancelledAt, '');

    // 7. Attach an existing standalone todo (with its own subtask & notes) into parent as subtask
    const standalone = store.createTodo({
      title: '独立已有待办（带备注与子项）',
      description: '已有待办的补充说明',
    });
    store.addSubtask(standalone.taskId, '原有子项 A');
    store.updateTodo(standalone.taskId, { status: 'done' });

    assert.throws(
      () => store.attachTodoAsSubtask(created.taskId, created.taskId),
      /不能将待办设为自己的子任务/,
    );

    const attached = store.attachTodoAsSubtask(created.taskId, standalone.taskId);
    assert.equal(attached.removedTaskId, standalone.taskId);
    assert.equal(attached.parent.status, 'active', 'Attaching a done todo must never auto-complete parent');
    assert.equal(attached.parent.subtasks.length, 3); // 1 existing + 1 attached + 1 re-parented child
    assert.equal(attached.parent.subtasks[1].title, '独立已有待办（带备注与子项）');
    assert.equal(attached.parent.subtasks[1].done, true);
    assert.equal(attached.parent.subtasks[1].description, '已有待办的补充说明');
    assert.equal(attached.parent.subtasks[2].title, '原有子项 A');
    assert.equal(
      store.getWorkbenchSnapshot().todos.some((t) => t.taskId === standalone.taskId),
      false,
    );

    // 8. AC12: Delete index.db and reopen -> all todos/subtasks/tags/reminders survive from data.db
    store.close();
    fs.rmSync(path.join(vault, '.ark', 'index.db'), { force: true });

    const reopenedHealth = store.open(vault);
    assert.equal(reopenedHealth.indexDb.rebuiltOnOpen, true);
    const snap = store.getWorkbenchSnapshot();
    const persisted = snap.todos.find((t) => t.taskId === created.taskId);
    assert.ok(persisted);
    assert.equal(persisted.title, '完成季度路线图终审');
    assert.deepEqual(persisted.tags, ['OKR', '优先级A']);
    assert.equal(persisted.subtasks.length, 3);
    assert.equal(persisted.subtasks[0].done, true);

    // 9. Delete task cascades cleanly
    store.deleteTodo(created.taskId);
    const afterDelete = store.getWorkbenchSnapshot();
    assert.equal(afterDelete.todos.some((t) => t.taskId === created.taskId), false);
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('AC09: ReminderScheduler fires once, deduplicates across restart, supports snooze, click-to-focus, and denied/unsupported fallback', () => {
  const vault = makeTempDir('oneark-ac09-');
  const store = new WorkspaceStore();

  try {
    store.open(vault);

    const baseTimeMs = Date.parse('2026-12-14T10:00:00.000Z');
    const dueIso = '2026-12-14T09:59:00.000Z';
    const futureIso = '2026-12-14T12:00:00.000Z';

    const dueTask = store.createTodo({
      title: '给客户发复盘纪要',
      dueDate: '2026-12-14',
      reminderAt: dueIso,
    });
    const futureTask = store.createTodo({
      title: '下午设计评审',
      dueDate: '2026-12-14',
      reminderAt: futureIso,
    });
    const doneTask = store.createTodo({
      title: '已完成不应提醒',
      dueDate: '2026-12-14',
      reminderAt: dueIso,
    });
    store.updateTodo(doneTask.taskId, { status: 'done' });
    const cancelledTask = store.createTodo({
      title: '已取消不应提醒',
      dueDate: '2026-12-14',
      reminderAt: dueIso,
    });
    store.updateTodo(cancelledTask.taskId, { status: 'cancelled' });

    // Mock granted native dispatcher
    const sentNative = [];
    const firedPayloads = [];
    const focusedIds = [];
    let lastClickHandler = null;

    const grantedDispatcher = {
      isSupported: () => true,
      send: (opts) => {
        sentNative.push(opts);
        lastClickHandler = opts.onClick;
        return { delivered: true };
      },
    };

    const scheduler = new ReminderScheduler({
      store,
      dispatcher: grantedDispatcher,
      onReminderFired: (payload) => firedPayloads.push(payload),
      onFocusTodo: (taskId) => focusedIds.push(taskId),
    });

    // Tick 1: only dueTask fires
    const firstBatch = scheduler.tickNow(new Date(baseTimeMs).toISOString());
    assert.equal(firstBatch.length, 1);
    assert.equal(firstBatch[0].taskId, dueTask.taskId);
    assert.equal(firstBatch[0].nativeDelivered, true);
    assert.equal(sentNative.length, 1);
    assert.equal(firedPayloads.length, 1);
    assert.equal(scheduler.getStatus().permissionHint, 'granted');

    // Click notification -> focuses exact taskId
    assert.equal(typeof lastClickHandler, 'function');
    lastClickHandler();
    assert.deepEqual(focusedIds, [dueTask.taskId]);

    // Tick 2 immediately -> zero duplicates
    const secondBatch = scheduler.tickNow(new Date(baseTimeMs + 10_000).toISOString());
    assert.equal(secondBatch.length, 0);

    // Close & reopen store -> still zero duplicates (atomic SQLite dedup persists)
    store.close();
    store.open(vault);
    const afterRestartBatch = scheduler.tickNow(new Date(baseTimeMs + 20_000).toISOString());
    assert.equal(afterRestartBatch.length, 0);

    // Snooze (+15m via deferTodo) -> clears reminderNotifiedFor and fires once at new time
    const snoozed = store.deferTodo(dueTask.taskId, '15m', new Date(baseTimeMs));
    assert.equal(snoozed.reminderNotifiedFor, '');
    const snoozedMs = Date.parse(snoozed.reminderAt);
    assert.equal(scheduler.tickNow(new Date(snoozedMs - 1000).toISOString()).length, 0);
    const snoozeFire = scheduler.tickNow(new Date(snoozedMs + 1000).toISOString());
    assert.equal(snoozeFire.length, 1);
    assert.equal(snoozeFire[0].taskId, dueTask.taskId);

    // Denied dispatcher -> updates permissionHint to 'denied', still emits in-app fallback payload
    const deniedPayloads = [];
    const deniedScheduler = new ReminderScheduler({
      store,
      dispatcher: {
        isSupported: () => true,
        send: () => ({ delivered: false, reason: 'OS_PERMISSION_DENIED' }),
      },
      onReminderFired: (payload) => deniedPayloads.push(payload),
    });

    const deniedFire = deniedScheduler.tickNow('2026-12-14T12:01:00.000Z');
    assert.equal(deniedFire.length, 1);
    assert.equal(deniedFire[0].taskId, futureTask.taskId);
    assert.equal(deniedFire[0].nativeDelivered, false);
    assert.equal(deniedFire[0].nativeReason, 'OS_PERMISSION_DENIED');
    assert.equal(deniedPayloads.length, 1);
    assert.equal(deniedScheduler.getStatus().permissionHint, 'denied');

    // Unsupported dispatcher -> reports 'unsupported'
    const unsupportedScheduler = new ReminderScheduler({
      store,
      dispatcher: {
        isSupported: () => false,
        send: () => ({ delivered: false, reason: 'NOTIFICATIONS_UNSUPPORTED' }),
      },
    });
    assert.equal(unsupportedScheduler.getStatus().permissionHint, 'unsupported');
    const testRes = unsupportedScheduler.sendTestNotification();
    assert.equal(testRes.delivered, false);
    assert.equal(testRes.status.permissionHint, 'unsupported');
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('M1-09: startDate/dueDate clamping, span-preserving defer, projectName persistence, and read-only vault projectSuggestions', () => {
  const vault = makeTempDir('oneark-m109-');
  const projectsDir = path.join(vault, '03-projects');
  fs.mkdirSync(path.join(projectsDir, 'OneArk开发'), { recursive: true });
  fs.mkdirSync(path.join(projectsDir, '求职面试'), { recursive: true });
  fs.mkdirSync(path.join(projectsDir, '.hidden-proj'), { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'OneArk开发', 'roadmap.md'), '# Roadmap\n', 'utf-8');

  const store = new WorkspaceStore();
  try {
    store.open(vault, 'real');
    const initSnap = store.getWorkbenchSnapshot();
    assert.deepEqual([...initSnap.projectSuggestions].sort(), ['OneArk开发', '求职面试']);

    // Create with inverted startDate > dueDate -> clamped so startDate <= dueDate, default priority = P2
    const clamped = store.createTodo({
      title: '区间合法性测试',
      startDate: '2026-12-20',
      dueDate: '2026-12-15',
      projectName: '样例项目',
    });
    assert.equal(clamped.startDate, '2026-12-20');
    assert.equal(clamped.dueDate, '2026-12-20');
    assert.equal(clamped.projectName, '样例项目');
    assert.equal(clamped.priority, 'P2');

    // Create with explicit P0 and verify invalid priority falls back to P2
    const p0Task = store.createTodo({
      title: '最高优先级任务',
      priority: 'P0',
      dueDate: '2026-12-16',
    });
    assert.equal(p0Task.priority, 'P0');
    const invalidPrio = store.createTodo({
      title: '非法优先级兜底',
      priority: 'INVALID',
    });
    assert.equal(invalidPrio.priority, 'P2');

    // Update priority P2 -> P1, set 4-day span and defer by 'tomorrow' -> keeps 4-day span!
    const spanned = store.updateTodo(clamped.taskId, {
      priority: 'P1',
      startDate: '2026-12-14',
      dueDate: '2026-12-18',
    });
    assert.equal(spanned.priority, 'P1');
    assert.equal(spanned.startDate, '2026-12-14');
    assert.equal(spanned.dueDate, '2026-12-18');

    const deferred = store.deferTodo(clamped.taskId, 'tomorrow', new Date('2026-12-14T10:00:00'));
    assert.equal(deferred.dueDate, '2026-12-19');
    assert.equal(deferred.startDate, '2026-12-15');

    // AC12: Delete index.db and reopen -> startDate, projectName & priority preserved
    store.close();
    fs.rmSync(path.join(vault, '.ark', 'index.db'), { force: true });
    store.open(vault, 'real');
    const afterRebuild = store.getWorkbenchSnapshot().todos.find((t) => t.taskId === clamped.taskId);
    assert.ok(afterRebuild);
    assert.equal(afterRebuild.priority, 'P1');
    assert.equal(afterRebuild.startDate, '2026-12-15');
    assert.equal(afterRebuild.dueDate, '2026-12-19');
    assert.equal(afterRebuild.projectName, '样例项目');
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('M1-08: soft-delete trash, keepSubtasks promotion, lossless restore across restart, purge, and subtask promote', () => {
  const vault = makeTempDir('oneark-todo-trash-');
  const store = new WorkspaceStore();
  try {
    store.open(vault, 'real');

    // 1. Create parent with 2 subtasks + due reminder
    const parent = store.createTodo({
      title: '上线发布准备',
      priority: 'P1',
      projectName: 'OneArk',
      dueDate: '2026-12-20',
      reminderAt: '2026-12-14T08:00:00.000Z',
    });
    store.addSubtask(parent.taskId, '核对迁移脚本');
    const withSubs = store.addSubtask(parent.taskId, '跑通全量单测');
    assert.equal(withSubs.subtasks.length, 2);

    // 2. Promote one subtask back to standalone todo -> parent has 1 left, new standalone inherits project/priority
    const promotedRes = store.promoteSubtaskToTodo(withSubs.subtasks[1].subtaskId);
    assert.equal(promotedRes.parent.subtasks.length, 1);
    assert.equal(promotedRes.created.title, '跑通全量单测');
    assert.equal(promotedRes.created.projectName, 'OneArk');
    assert.equal(promotedRes.created.priority, 'P1');

    // Attach it back under parent (drag-to-nest / parent-picker path)
    const reattached = store.attachTodoAsSubtask(parent.taskId, promotedRes.created.taskId);
    assert.equal(reattached.parent.subtasks.length, 2);

    // 3. Soft-delete parent with all subtasks -> removed from listTodos & claimDueReminders, visible in deletedTodos with 2 subtasks intact
    const delAll = store.deleteTodo(parent.taskId, { keepSubtasks: false });
    assert.ok(delAll.deleted.deletedAt);
    assert.equal(delAll.deleted.subtasks.length, 2);
    assert.equal(delAll.promotedTodos.length, 0);

    let snap = store.getWorkbenchSnapshot();
    assert.equal(snap.todos.some((t) => t.taskId === parent.taskId), false);
    assert.equal(snap.deletedTodos.length, 1);
    assert.equal(snap.deletedTodos[0].subtasks.length, 2);
    // Deleted task must NEVER fire reminders!
    assert.equal(store.claimDueReminders('2026-12-14T10:00:00.000Z').length, 0);

    // 4. Close, delete index.db, reopen -> Trash survives restart & rebuild, and restore brings back parent + 2 subtasks!
    store.close();
    fs.rmSync(path.join(vault, '.ark', 'index.db'), { force: true });
    store.open(vault, 'real');
    assert.equal(store.getWorkbenchSnapshot().deletedTodos.length, 1);

    const restored = store.restoreTodo(parent.taskId);
    assert.equal(restored.deletedAt, '');
    assert.equal(restored.subtasks.length, 2);
    assert.equal(store.getWorkbenchSnapshot().deletedTodos.length, 0);
    assert.equal(store.getWorkbenchSnapshot().todos.length, 1);

    // 5. Soft-delete parent with keepSubtasks = true -> promotes both subtasks to standalone todos & moves parent to trash
    const delKeep = store.deleteTodo(parent.taskId, { keepSubtasks: true });
    assert.equal(delKeep.promotedTodos.length, 2);
    assert.equal(delKeep.deleted.subtasks.length, 0);
    snap = store.getWorkbenchSnapshot();
    assert.equal(snap.todos.length, 2);
    assert.equal(snap.deletedTodos.length, 1);

    // 6. Purge single & empty trash
    store.purgeDeletedTodo(parent.taskId);
    assert.equal(store.getWorkbenchSnapshot().deletedTodos.length, 0);

    store.deleteTodo(delKeep.promotedTodos[0].taskId);
    store.deleteTodo(delKeep.promotedTodos[1].taskId);
    assert.equal(store.getWorkbenchSnapshot().deletedTodos.length, 2);
    const emptiedCount = store.emptyDeletedTodos();
    assert.equal(emptiedCount, 2);
    assert.equal(store.getWorkbenchSnapshot().deletedTodos.length, 0);

    // 7. First-class subtask rich editing (notes, tags, priority, dueDate) + individual subtask delete/restore
    const p2 = store.createTodo({ title: '子任务富信息测试父项', priority: 'P2', projectName: 'OneArk' });
    const p2WithSub = store.addSubtask(p2.taskId, '子任务A');
    const subId = p2WithSub.subtasks[0].subtaskId;
    const editedSub = store.updateTodo(subId, {
      title: '子任务A（已完善）',
      description: '这是子任务自己的详细备注',
      tags: ['后端', '数据库'],
      priority: 'P0',
      dueDate: '2026-12-22',
    });
    assert.equal(editedSub.parentId, p2.taskId);
    assert.equal(editedSub.description, '这是子任务自己的详细备注');
    assert.deepEqual(editedSub.tags, ['后端', '数据库']);
    assert.equal(editedSub.priority, 'P0');
    assert.equal(editedSub.dueDate, '2026-12-22');

    // Persists across restart & index.db rebuild
    store.close();
    fs.rmSync(path.join(vault, '.ark', 'index.db'), { force: true });
    store.open(vault, 'real');
    const reloadedParent = store.getWorkbenchSnapshot().todos.find((t) => t.taskId === p2.taskId);
    assert.ok(reloadedParent);
    assert.equal(reloadedParent.subtasks.length, 1);
    assert.equal(reloadedParent.subtasks[0].title, '子任务A（已完善）');
    assert.equal(reloadedParent.subtasks[0].description, '这是子任务自己的详细备注');
    assert.deepEqual(reloadedParent.subtasks[0].tags, ['后端', '数据库']);
    assert.equal(reloadedParent.subtasks[0].priority, 'P0');

    // Individual subtask soft-delete -> appears in Trash with parentTitle -> restore puts it back under parent!
    store.deleteTodo(subId);
    let subTrashSnap = store.getWorkbenchSnapshot();
    assert.equal(subTrashSnap.todos.find((t) => t.taskId === p2.taskId)?.subtasks.length, 0);
    assert.equal(subTrashSnap.deletedTodos.length, 1);
    assert.equal(subTrashSnap.deletedTodos[0].taskId, subId);
    assert.equal(subTrashSnap.deletedTodos[0].parentTitle, '子任务富信息测试父项');

    store.restoreTodo(subId);
    subTrashSnap = store.getWorkbenchSnapshot();
    assert.equal(subTrashSnap.deletedTodos.length, 0);
    assert.equal(subTrashSnap.todos.find((t) => t.taskId === p2.taskId)?.subtasks.length, 1);
    assert.equal(subTrashSnap.todos.find((t) => t.taskId === p2.taskId)?.subtasks[0].description, '这是子任务自己的详细备注');
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('Subtask drag-and-drop reorder persists across restart, Trash restore, and ignores invalid/foreign IDs', () => {
  const { executeTask } = require('../../dist/core/modules/tasks/service.js');
  const vault = makeTempDir('oneark-subtask-reorder-');
  const store = new WorkspaceStore();
  try {
    store.open(vault, 'real');
    const parent = store.createTodo({ title: '发布前回归核对', priority: 'P1' });
    const otherParent = store.createTodo({ title: '另一独立父任务' });
    const withForeign = store.addSubtask(otherParent.taskId, '异父子任务');
    const foreignSubId = withForeign.subtasks[0].subtaskId;

    store.addSubtask(parent.taskId, '第一项：检查构建');
    store.addSubtask(parent.taskId, '第二项：执行单测');
    const populated = store.addSubtask(parent.taskId, '第三项：窗口验收');
    assert.deepEqual(
      populated.subtasks.map((s) => s.title),
      ['第一项：检查构建', '第二项：执行单测', '第三项：窗口验收'],
    );
    const [id1, id2, id3] = populated.subtasks.map((s) => s.subtaskId);

    // 1. Reorder via executeTask service command (including bogus/foreign IDs and omitting id2 to verify lossless tail append)
    const workspaceId = store.getDataDb().getWorkspaceId();
    const reorderedViaCmd = executeTask(
      store.getDataDb(),
      { workspaceId, requestId: 'req-reorder-1', actor: 'user' },
      'reorder-subtasks',
      {
        taskId: parent.taskId,
        orderedSubtaskIds: [id3, 'non-existent-sub', foreignSubId, id1, id3],
      },
    );
    assert.deepEqual(
      reorderedViaCmd.subtasks.map((s) => s.subtaskId),
      [id3, id1, id2],
      'Expected [id3, id1] followed by omitted sibling [id2], ignoring unknown/foreign/duplicate IDs',
    );
    assert.deepEqual(
      reorderedViaCmd.subtasks.map((s) => s.sortOrder),
      [10, 20, 30],
    );
    // Foreign parent subtask must remain untouched
    assert.equal(store.getDataDb().getTodoById(otherParent.taskId)?.subtasks[0]?.subtaskId, foreignSubId);

    // 2. Reorder again via WorkspaceStore.reorderSubtasks -> [id2, id3, id1] and subsequently toggle a reordered child
    const reordered2 = store.reorderSubtasks(parent.taskId, [id2, id3, id1]);
    assert.deepEqual(
      reordered2.subtasks.map((s) => s.title),
      ['第二项：执行单测', '第三项：窗口验收', '第一项：检查构建'],
    );
    const afterToggle = store.toggleSubtask(id3);
    assert.equal(afterToggle.subtasks[1].subtaskId, id3);
    assert.equal(afterToggle.subtasks[1].done, true);

    // 3. Survives database close + reopen
    store.close();
    store.open(vault, 'real');
    const afterReopen = store.getWorkbenchSnapshot().todos.find((t) => t.taskId === parent.taskId);
    assert.ok(afterReopen);
    assert.deepEqual(
      afterReopen.subtasks.map((s) => s.title),
      ['第二项：执行单测', '第三项：窗口验收', '第一项：检查构建'],
    );

    // 4. Survives parent soft-delete to Trash & lossless restore
    store.deleteTodo(parent.taskId, { keepSubtasks: false });
    const inTrash = store.getWorkbenchSnapshot().deletedTodos.find((t) => t.taskId === parent.taskId);
    assert.deepEqual(
      inTrash?.subtasks.map((s) => s.title),
      ['第二项：执行单测', '第三项：窗口验收', '第一项：检查构建'],
    );
    const restored = store.restoreTodo(parent.taskId);
    assert.deepEqual(
      restored.subtasks.map((s) => s.title),
      ['第二项：执行单测', '第三项：窗口验收', '第一项：检查构建'],
    );
  } finally {
    store.close();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
