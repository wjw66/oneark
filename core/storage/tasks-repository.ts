import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  DeleteTodoResult,
  TodoCreateInput,
  TodoDeferPreset,
  TodoPatch,
  TodoPriority,
  TodoStatusCode,
  TodoSubtask,
  WorkbenchTodo,
} from '../types';

import { StorageError } from './errors';
import type { DataDb } from './data-db';
import {
  normalizePriority,
  normalizeTags,
  normalizeReminderAt,
  normalizeIsoDate,
  normalizeProjectName,
  parseTagsJson,
  formatLocalIsoDate,
  shiftLocalIsoDate,
  diffIsoDays,
  addDaysToIso,
} from '../modules/tasks/rules';

export class TaskRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly owner: DataDb,
  ) {}
  private mapTodoRow(
    r: {
      task_id: string;
      parent_id?: string;
      title: string;
      subtitle: string;
      done: number;
      status: string;
      priority?: string;
      description: string;
      start_date?: string;
      due_date: string;
      project_name?: string;
      tags_json: string;
      reminder_at: string;
      reminder_notified_for: string;
      completed_at: string;
      cancelled_at: string;
      deleted_at?: string;
      sort_order?: number;
      created_at?: string;
      updated_at?: string;
      revision?: number;
      project_id?: string;
    },
    subtasks: TodoSubtask[],
    parentTitle = '',
  ): WorkbenchTodo {
    const status: TodoStatusCode =
      r.status === 'done' || r.status === 'cancelled' ? r.status : r.done === 1 ? 'done' : 'active';
    return {
      taskId: r.task_id,
      parentId: r.parent_id || '',
      parentTitle: parentTitle || undefined,
      title: r.title,
      subtitle: r.subtitle,
      done: status === 'done',
      status,
      priority: normalizePriority(r.priority),
      description: r.description,
      startDate: r.start_date || '',
      dueDate: r.due_date,
      projectName: r.project_name || '',
      tags: parseTagsJson(r.tags_json),
      reminderAt: r.reminder_at || '',
      reminderNotifiedFor: r.reminder_notified_for || '',
      completedAt: r.completed_at || '',
      cancelledAt: r.cancelled_at || '',
      deletedAt: r.deleted_at || '',
      createdAt: r.created_at || '',
      version: r.revision ?? 1,
      projectId: r.project_id ?? '',
      updatedAt: r.updated_at || '',
      subtasks,
    };
  }

  private mapRowToSubtask(r: {
    task_id: string;
    parent_id: string;
    title: string;
    done: number;
    status: string;
    priority?: string;
    description: string;
    start_date?: string;
    due_date: string;
    project_name?: string;
    tags_json: string;
    reminder_at: string;
    reminder_notified_for: string;
    completed_at: string;
    cancelled_at: string;
    deleted_at?: string;
    sort_order: number;
    created_at?: string;
    updated_at?: string;
    revision?: number;
    project_id?: string;
  }): TodoSubtask {
    const status: TodoStatusCode =
      r.status === 'done' || r.status === 'cancelled' ? r.status : r.done === 1 ? 'done' : 'active';
    return {
      subtaskId: r.task_id,
      taskId: r.parent_id,
      title: r.title,
      done: status === 'done',
      sortOrder: Number(r.sort_order),
      status,
      priority: normalizePriority(r.priority),
      description: r.description,
      startDate: r.start_date || '',
      dueDate: r.due_date,
      projectName: r.project_name || '',
      tags: parseTagsJson(r.tags_json),
      reminderAt: r.reminder_at || '',
      reminderNotifiedFor: r.reminder_notified_for || '',
      completedAt: r.completed_at || '',
      cancelledAt: r.cancelled_at || '',
      deletedAt: r.deleted_at || '',
      createdAt: r.created_at || '',
      version: r.revision ?? 1,
      projectId: r.project_id ?? '',
      updatedAt: r.updated_at || '',
    };
  }

  private listSubtasksMap(includeDeleted = false): Map<string, TodoSubtask[]> {
    const whereClause = includeDeleted
      ? "WHERE parent_id != ''"
      : "WHERE parent_id != '' AND deleted_at = ''";
    const subRows = this.db
      .prepare(
        `SELECT task_id, parent_id, title, done, status, priority, description, start_date, due_date,
                project_name, tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at,
                deleted_at, sort_order, created_at, updated_at, revision, project_id
         FROM todos
         ${whereClause}
         ORDER BY sort_order ASC, created_at ASC`,
      )
      .all() as Array<{
      task_id: string;
      parent_id: string;
      title: string;
      done: number;
      status: string;
      priority: string;
      description: string;
      start_date: string;
      due_date: string;
      project_name: string;
      tags_json: string;
      reminder_at: string;
      reminder_notified_for: string;
      completed_at: string;
      cancelled_at: string;
      deleted_at: string;
      sort_order: number;
      created_at: string;
      updated_at: string;
      revision: number;
      project_id: string;
    }>;
    const map = new Map<string, TodoSubtask[]>();
    for (const s of subRows) {
      const list = map.get(s.parent_id) ?? [];
      list.push(this.mapRowToSubtask(s));
      map.set(s.parent_id, list);
    }
    return map;
  }

  getTodoById(taskId: string, options?: { includeDeleted?: boolean }): WorkbenchTodo | null {
    this.owner.ensureOpen();
    const whereClause = options?.includeDeleted
      ? 'WHERE task_id = ?'
      : "WHERE task_id = ? AND deleted_at = ''";
    const row = this.db
      .prepare(
        `SELECT task_id, parent_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
                tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at, deleted_at,
                sort_order, created_at, updated_at, revision, project_id
         FROM todos
         ${whereClause}`,
      )
      .get(taskId) as
      | {
          task_id: string;
          parent_id: string;
          title: string;
          subtitle: string;
          done: number;
          status: string;
          priority: string;
          description: string;
          start_date: string;
          due_date: string;
          project_name: string;
          tags_json: string;
          reminder_at: string;
          reminder_notified_for: string;
          completed_at: string;
          cancelled_at: string;
          deleted_at: string;
          sort_order: number;
          created_at: string;
          updated_at: string;
          revision: number;
          project_id: string;
        }
      | undefined;
    if (!row) return null;

    let parentTitle = '';
    if (row.parent_id) {
      const parentRow = this.db.prepare('SELECT title FROM todos WHERE task_id = ?').get(row.parent_id) as
        | { title?: string }
        | undefined;
      parentTitle = parentRow?.title ?? '';
    }

    const childWhere = row.deleted_at
      ? 'WHERE parent_id = ? AND deleted_at = ?'
      : "WHERE parent_id = ? AND deleted_at = ''";
    const subRows = (
      row.deleted_at
        ? this.db
            .prepare(
              `SELECT task_id, parent_id, title, done, status, priority, description, start_date, due_date,
                      project_name, tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at,
                      deleted_at, sort_order, created_at, updated_at, revision, project_id
               FROM todos
               ${childWhere}
               ORDER BY sort_order ASC, created_at ASC`,
            )
            .all(taskId, row.deleted_at)
        : this.db
            .prepare(
              `SELECT task_id, parent_id, title, done, status, priority, description, start_date, due_date,
                      project_name, tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at,
                      deleted_at, sort_order, created_at, updated_at, revision, project_id
               FROM todos
               ${childWhere}
               ORDER BY sort_order ASC, created_at ASC`,
            )
            .all(taskId)
    ) as Array<{
      task_id: string;
      parent_id: string;
      title: string;
      done: number;
      status: string;
      priority: string;
      description: string;
      start_date: string;
      due_date: string;
      project_name: string;
      tags_json: string;
      reminder_at: string;
      reminder_notified_for: string;
      completed_at: string;
      cancelled_at: string;
      deleted_at: string;
      sort_order: number;
      created_at: string;
      updated_at: string;
      revision: number;
      project_id: string;
    }>;
    const subtasks: TodoSubtask[] = subRows.map((s) => this.mapRowToSubtask(s));
    return this.mapTodoRow(row, subtasks, parentTitle);
  }

  listTodos(): WorkbenchTodo[] {
    this.owner.ensureOpen();
    const subMap = this.listSubtasksMap(false);
    const rows = this.db
      .prepare(
        `SELECT task_id, parent_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
                tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at, deleted_at,
                sort_order, created_at, updated_at, revision, project_id
         FROM todos
         WHERE deleted_at = '' AND parent_id = ''
         ORDER BY sort_order ASC, created_at DESC`,
      )
      .all() as Array<{
      task_id: string;
      parent_id: string;
      title: string;
      subtitle: string;
      done: number;
      status: string;
      priority: string;
      description: string;
      start_date: string;
      due_date: string;
      project_name: string;
      tags_json: string;
      reminder_at: string;
      reminder_notified_for: string;
      completed_at: string;
      cancelled_at: string;
      deleted_at: string;
      sort_order: number;
      created_at: string;
      updated_at: string;
      revision: number;
      project_id: string;
    }>;
    return rows.map((r) => this.mapTodoRow(r, subMap.get(r.task_id) ?? []));
  }

  listDeletedTodos(): WorkbenchTodo[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT task_id, parent_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
                tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at, deleted_at,
                sort_order, created_at, updated_at, revision, project_id
         FROM todos
         WHERE deleted_at != ''
         ORDER BY deleted_at DESC, updated_at DESC`,
      )
      .all() as Array<{
      task_id: string;
      parent_id: string;
      title: string;
      subtitle: string;
      done: number;
      status: string;
      priority: string;
      description: string;
      start_date: string;
      due_date: string;
      project_name: string;
      tags_json: string;
      reminder_at: string;
      reminder_notified_for: string;
      completed_at: string;
      cancelled_at: string;
      deleted_at: string;
      sort_order: number;
      created_at: string;
      updated_at: string;
      revision: number;
      project_id: string;
    }>;

    const deletedParentById = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      if (!r.parent_id) deletedParentById.set(r.task_id, r);
    }

    const childrenByParent = new Map<string, TodoSubtask[]>();
    const standaloneDeletedChildren: Array<(typeof rows)[number]> = [];
    for (const r of rows) {
      if (!r.parent_id) continue;
      const parentDel = deletedParentById.get(r.parent_id);
      if (parentDel && parentDel.deleted_at === r.deleted_at) {
        const list = childrenByParent.get(r.parent_id) ?? [];
        list.push(this.mapRowToSubtask(r));
        childrenByParent.set(r.parent_id, list);
      } else {
        standaloneDeletedChildren.push(r);
      }
    }

    const parentTitleStmt = this.db.prepare('SELECT title FROM todos WHERE task_id = ?');
    const out: WorkbenchTodo[] = [];
    for (const r of rows) {
      if (!r.parent_id) {
        const subs = (childrenByParent.get(r.task_id) ?? []).sort((a, b) => a.sortOrder - b.sortOrder);
        out.push(this.mapTodoRow(r, subs));
      } else if (standaloneDeletedChildren.includes(r)) {
        const pRow = parentTitleStmt.get(r.parent_id) as { title?: string } | undefined;
        out.push(this.mapTodoRow(r, [], pRow?.title ?? ''));
      }
    }
    return out;
  }

  createTodo(input: TodoCreateInput): WorkbenchTodo {
    this.owner.ensureOpen();
    const title = input.title.trim();
    if (!title) {
      throw new StorageError('EMPTY_CONTENT', '待办标题不能为空。');
    }
    const now = new Date().toISOString();
    const taskId = `task_${crypto.randomUUID()}`;
    let startDate = normalizeIsoDate(input.startDate);
    let due = normalizeIsoDate(input.dueDate);
    if (startDate && due && startDate > due) {
      due = startDate;
    }
    const priority = normalizePriority(input.priority);
    const projectName = normalizeProjectName(input.projectName);
    const description = (input.description ?? '').trim();
    const tags = normalizeTags(input.tags);
    const reminderAt = normalizeReminderAt(input.reminderAt);
    const subtitle = due || startDate || '';
    const minOrderRow = this.db.prepare('SELECT COALESCE(MIN(sort_order), 10) AS m FROM todos').get() as {
      m?: number;
    };
    const sortOrder = Number(minOrderRow?.m ?? 10) - 1;

    this.db.exec('SAVEPOINT task_change');
    try {
      this.db
        .prepare(
          `INSERT INTO todos(
             task_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
             tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at,
             sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, 0, 'active', ?, ?, ?, ?, ?, ?, ?, '', '', '', ?, ?, ?)`,
        )
        .run(
          taskId,
          title,
          subtitle,
          priority,
          description,
          startDate,
          due,
          projectName,
          JSON.stringify(tags),
          reminderAt,
          sortOrder,
          now,
          now,
        );

      if (input.projectId)
        this.db.prepare('UPDATE todos SET project_id = ? WHERE task_id = ?').run(input.projectId, taskId);
      this.owner.appendActivity({
        actor: 'user',
        action: 'create_todo',
        targetId: taskId,
        payload: { title, priority, startDate, dueDate: due, projectName, tags, reminderAt },
      });
      this.db.exec('RELEASE task_change');
    } catch (err) {
      this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      throw err;
    }

    return this.getTodoById(taskId)!;
  }

  updateTodo(taskId: string, patch: TodoPatch): WorkbenchTodo {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId);
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${taskId}`);
    }

    const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
    if (!nextTitle) {
      throw new StorageError('EMPTY_CONTENT', '待办标题不能为空。');
    }
    let nextStart = patch.startDate !== undefined ? normalizeIsoDate(patch.startDate) : existing.startDate;
    let nextDue = patch.dueDate !== undefined ? normalizeIsoDate(patch.dueDate) : existing.dueDate;
    if (nextStart && nextDue && nextStart > nextDue) {
      if (patch.startDate !== undefined && patch.dueDate === undefined) {
        nextDue = nextStart;
      } else {
        nextStart = nextDue;
      }
    }
    const nextPriority: TodoPriority =
      patch.priority !== undefined ? normalizePriority(patch.priority) : existing.priority;
    const nextProject =
      patch.projectName !== undefined ? normalizeProjectName(patch.projectName) : existing.projectName;
    const nextDesc = patch.description !== undefined ? patch.description.trim() : existing.description;
    const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags;
    const nextReminderAt =
      patch.reminderAt !== undefined ? normalizeReminderAt(patch.reminderAt) : existing.reminderAt;
    const nextStatus: TodoStatusCode =
      patch.status === 'active' || patch.status === 'done' || patch.status === 'cancelled'
        ? patch.status
        : existing.status;

    const now = new Date().toISOString();
    const nextDone = nextStatus === 'done' ? 1 : 0;
    const nextSubtitle = nextDue || nextStart || (existing.dueDate ? '' : existing.subtitle);
    const nextNotifiedFor =
      nextReminderAt === '' ? '' : nextReminderAt !== existing.reminderAt ? '' : existing.reminderNotifiedFor;
    const nextCompletedAt =
      nextStatus === 'done' ? (existing.status === 'done' ? existing.completedAt || now : now) : '';
    const nextCancelledAt =
      nextStatus === 'cancelled' ? (existing.status === 'cancelled' ? existing.cancelledAt || now : now) : '';

    this.db
      .prepare(
        `UPDATE todos
         SET title = ?, subtitle = ?, done = ?, status = ?, priority = ?, description = ?,
             start_date = ?, due_date = ?, project_name = ?, project_id = ?,
             tags_json = ?, reminder_at = ?, reminder_notified_for = ?,
             completed_at = ?, cancelled_at = ?, updated_at = ?
         WHERE task_id = ?`,
      )
      .run(
        nextTitle,
        nextSubtitle,
        nextDone,
        nextStatus,
        nextPriority,
        nextDesc,
        nextStart,
        nextDue,
        nextProject,
        patch.projectId ?? (nextProject === existing.projectName ? (existing.projectId ?? '') : ''),
        JSON.stringify(nextTags),
        nextReminderAt,
        nextNotifiedFor,
        nextCompletedAt,
        nextCancelledAt,
        now,
        taskId,
      );

    this.owner.appendActivity({
      actor: 'user',
      action:
        nextStatus !== existing.status
          ? nextStatus === 'done'
            ? 'complete_todo'
            : nextStatus === 'cancelled'
              ? 'cancel_todo'
              : 'reopen_todo'
          : 'update_todo',
      targetId: taskId,
      payload: {
        status: nextStatus,
        priority: nextPriority,
        startDate: nextStart,
        dueDate: nextDue,
        projectName: nextProject,
        reminderAt: nextReminderAt,
      },
    });

    return this.getTodoById(taskId)!;
  }

  toggleTodo(taskId: string): WorkbenchTodo {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId);
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${taskId}`);
    }
    const nextStatus: TodoStatusCode = existing.status === 'done' ? 'active' : 'done';
    return this.updateTodo(taskId, { status: nextStatus });
  }

  deferTodo(taskId: string, preset: TodoDeferPreset, nowDate = new Date()): WorkbenchTodo {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId);
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${taskId}`);
    }

    const nowMs = nowDate.getTime();
    const currentRemMs = existing.reminderAt ? Date.parse(existing.reminderAt) : Number.NaN;
    const patch: TodoPatch = {};

    if (preset === '15m' || preset === '1h') {
      const deltaMs = preset === '15m' ? 15 * 60_000 : 60 * 60_000;
      const baseMs = Number.isFinite(currentRemMs) && currentRemMs > nowMs ? currentRemMs : nowMs;
      const nextRem = new Date(baseMs + deltaMs);
      patch.reminderAt = nextRem.toISOString();
      if (!existing.dueDate || existing.dueDate < formatLocalIsoDate(nowDate)) {
        patch.dueDate = formatLocalIsoDate(nextRem);
      }
    } else {
      const days = preset === 'tomorrow' ? 1 : 7;
      const nextDue = shiftLocalIsoDate(existing.dueDate, days, nowDate);
      patch.dueDate = nextDue;
      if (existing.startDate) {
        const span = existing.dueDate ? Math.max(0, diffIsoDays(existing.startDate, existing.dueDate)) : 0;
        patch.startDate = addDaysToIso(nextDue, -span);
      }
      if (Number.isFinite(currentRemMs)) {
        const oldDt = new Date(currentRemMs);
        const [y, m, d] = nextDue.split('-').map(Number);
        let shifted = new Date(y, (m || 1) - 1, d || 1, oldDt.getHours(), oldDt.getMinutes(), 0, 0);
        if (shifted.getTime() <= nowMs) {
          shifted = new Date(nowMs + days * 86_400_000);
        }
        patch.reminderAt = shifted.toISOString();
      }
    }

    if (existing.status !== 'active') {
      patch.status = 'active';
    }

    return this.updateTodo(taskId, patch);
  }

  deleteTodo(taskId: string, options?: { keepSubtasks?: boolean }): DeleteTodoResult {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId);
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${taskId}`);
    }
    const now = new Date().toISOString();
    const keepSubtasks = Boolean(options?.keepSubtasks);
    const promotedIds: string[] = [];

    this.db.exec('SAVEPOINT task_change');
    try {
      if (!existing.parentId && existing.subtasks.length > 0) {
        if (keepSubtasks) {
          const minOrderRow = this.db
            .prepare("SELECT COALESCE(MIN(sort_order), 10) AS m FROM todos WHERE parent_id = ''")
            .get() as { m?: number };
          let nextOrder = Number(minOrderRow?.m ?? 10) - existing.subtasks.length;
          const promoteStmt = this.db.prepare(
            "UPDATE todos SET parent_id = '', sort_order = ?, updated_at = ? WHERE task_id = ? AND deleted_at = ''",
          );
          for (const sub of existing.subtasks) {
            promoteStmt.run(nextOrder++, now, sub.subtaskId);
            promotedIds.push(sub.subtaskId);
          }
        } else {
          // Soft-delete all live children with the exact same deleted_at batch timestamp
          this.db
            .prepare(
              "UPDATE todos SET deleted_at = ?, updated_at = ? WHERE parent_id = ? AND deleted_at = ''",
            )
            .run(now, now, taskId);
        }
      }

      this.db
        .prepare('UPDATE todos SET deleted_at = ?, updated_at = ? WHERE task_id = ?')
        .run(now, now, taskId);

      this.owner.appendActivity({
        actor: 'user',
        action: 'delete_todo',
        targetId: taskId,
        payload: {
          keepSubtasks,
          parentId: existing.parentId || '',
          subtaskCount: existing.subtasks.length,
          promotedCount: promotedIds.length,
        },
      });
      this.db.exec('RELEASE task_change');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }

    const deleted = this.getTodoById(taskId, { includeDeleted: true })!;
    const promotedTodos = promotedIds
      .map((id) => this.getTodoById(id))
      .filter((item): item is WorkbenchTodo => Boolean(item));
    return { deleted, promotedTodos };
  }

  restoreTodo(taskId: string): WorkbenchTodo {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId, { includeDeleted: true });
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${taskId}`);
    }
    const now = new Date().toISOString();
    this.db.exec('SAVEPOINT task_change');
    try {
      if (existing.parentId) {
        // Check whether original parent still exists and is live; if not, restore as top-level so it's never orphaned
        const liveParent = this.getTodoById(existing.parentId);
        if (liveParent) {
          this.db
            .prepare("UPDATE todos SET deleted_at = '', updated_at = ? WHERE task_id = ?")
            .run(now, taskId);
        } else {
          this.db
            .prepare("UPDATE todos SET deleted_at = '', parent_id = '', updated_at = ? WHERE task_id = ?")
            .run(now, taskId);
        }
      } else {
        // Restore parent AND all children deleted together in the same batch
        this.db
          .prepare("UPDATE todos SET deleted_at = '', updated_at = ? WHERE task_id = ?")
          .run(now, taskId);
        if (existing.deletedAt) {
          this.db
            .prepare(
              "UPDATE todos SET deleted_at = '', updated_at = ? WHERE parent_id = ? AND deleted_at = ?",
            )
            .run(now, taskId, existing.deletedAt);
        }
      }

      this.owner.appendActivity({
        actor: 'user',
        action: 'restore_todo',
        targetId: taskId,
        payload: { title: existing.title, subtaskCount: existing.subtasks.length },
      });
      this.db.exec('RELEASE task_change');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }
    return this.getTodoById(taskId)!;
  }

  purgeDeletedTodo(taskId: string): void {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId, { includeDeleted: true });
    if (!existing || !existing.deletedAt) {
      throw new StorageError('TODO_NOT_FOUND', `回收站中未找到待办: ${taskId}`);
    }
    this.db.exec('SAVEPOINT task_change');
    try {
      if (!existing.parentId) {
        this.db.prepare("DELETE FROM todos WHERE parent_id = ? AND deleted_at != ''").run(taskId);
      }
      this.db.prepare("DELETE FROM todos WHERE task_id = ? AND deleted_at != ''").run(taskId);
      this.owner.appendActivity({
        actor: 'user',
        action: 'purge_deleted_todo',
        targetId: taskId,
        payload: { title: existing.title },
      });
      this.db.exec('RELEASE task_change');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }
  }

  emptyDeletedTodos(): number {
    this.owner.ensureOpen();
    const visibleTrashCount = this.listDeletedTodos().length;
    if (visibleTrashCount > 0) {
      this.db.prepare("DELETE FROM todos WHERE deleted_at != ''").run();
      this.owner.appendActivity({
        actor: 'user',
        action: 'empty_deleted_todos',
        payload: { count: visibleTrashCount },
      });
    }
    return visibleTrashCount;
  }

  promoteSubtaskToTodo(subtaskId: string): { parent: WorkbenchTodo; created: WorkbenchTodo } {
    this.owner.ensureOpen();
    const sub = this.getTodoById(subtaskId);
    if (!sub || !sub.parentId) {
      throw new StorageError('SUBTASK_NOT_FOUND', `未找到子任务: ${subtaskId}`);
    }
    const oldParentId = sub.parentId;
    const parent = this.getTodoById(oldParentId);
    if (!parent) {
      throw new StorageError('TODO_NOT_FOUND', `未找到父待办: ${oldParentId}`);
    }
    const now = new Date().toISOString();
    const minOrderRow = this.db
      .prepare("SELECT COALESCE(MIN(sort_order), 10) AS m FROM todos WHERE parent_id = ''")
      .get() as { m?: number };
    const sortOrder = Number(minOrderRow?.m ?? 10) - 1;

    this.db.exec('SAVEPOINT task_change');
    try {
      this.db
        .prepare("UPDATE todos SET parent_id = '', sort_order = ?, updated_at = ? WHERE task_id = ?")
        .run(sortOrder, now, subtaskId);
      this.owner.appendActivity({
        actor: 'user',
        action: 'promote_subtask_to_todo',
        targetId: subtaskId,
        payload: { fromParentId: oldParentId, subtaskId, title: sub.title },
      });
      this.db.exec('RELEASE task_change');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }

    return {
      parent: this.getTodoById(oldParentId)!,
      created: this.getTodoById(subtaskId)!,
    };
  }

  addSubtask(taskId: string, rawTitle: string): WorkbenchTodo {
    this.owner.ensureOpen();
    const existing = this.getTodoById(taskId);
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${taskId}`);
    }
    const effectiveParentId = existing.parentId || taskId;
    const title = rawTitle.trim();
    if (!title) {
      throw new StorageError('EMPTY_CONTENT', '子任务标题不能为空。');
    }
    const now = new Date().toISOString();
    const subtaskId = `sub_${crypto.randomUUID()}`;
    const maxRow = this.db
      .prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM todos WHERE parent_id = ? AND deleted_at = ''")
      .get(effectiveParentId) as { m?: number };
    const sortOrder = Number(maxRow?.m ?? 0) + 10;

    this.db
      .prepare(
        `INSERT INTO todos(
           task_id, parent_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
           tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at, deleted_at,
           sort_order, created_at, updated_at, project_id
         ) VALUES (?, ?, ?, '', 0, 'active', ?, '', '', '', ?, '[]', '', '', '', '', '', ?, ?, ?, ?)`,
      )
      .run(
        subtaskId,
        effectiveParentId,
        title,
        existing.priority,
        existing.projectName,
        sortOrder,
        now,
        now,
        existing.projectId ?? '',
      );

    this.owner.appendActivity({
      actor: 'user',
      action: 'add_subtask',
      targetId: effectiveParentId,
      payload: { subtaskId, title },
    });
    return this.getTodoById(effectiveParentId)!;
  }

  toggleSubtask(subtaskId: string): WorkbenchTodo {
    this.owner.ensureOpen();
    const sub = this.getTodoById(subtaskId);
    if (!sub || !sub.parentId) {
      throw new StorageError('SUBTASK_NOT_FOUND', `未找到子任务: ${subtaskId}`);
    }
    const nextDone = sub.status === 'done' ? 0 : 1;
    const nextStatus: TodoStatusCode = nextDone === 1 ? 'done' : 'active';
    const now = new Date().toISOString();
    // AC08 invariant: toggling a subtask MUST NEVER auto-complete the parent task.
    this.db
      .prepare(
        `UPDATE todos
         SET done = ?, status = ?, completed_at = ?, cancelled_at = '', updated_at = ?
         WHERE task_id = ?`,
      )
      .run(nextDone, nextStatus, nextDone === 1 ? now : '', now, subtaskId);
    this.owner.appendActivity({
      actor: 'user',
      action: nextDone === 1 ? 'complete_subtask' : 'reopen_subtask',
      targetId: sub.parentId,
      payload: { subtaskId },
    });
    return this.getTodoById(sub.parentId)!;
  }

  deleteSubtask(subtaskId: string): WorkbenchTodo {
    this.owner.ensureOpen();
    const sub = this.getTodoById(subtaskId);
    if (!sub || !sub.parentId) {
      throw new StorageError('SUBTASK_NOT_FOUND', `未找到子任务: ${subtaskId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE todos SET deleted_at = ?, updated_at = ? WHERE task_id = ?')
      .run(now, now, subtaskId);
    this.owner.appendActivity({
      actor: 'user',
      action: 'delete_subtask',
      targetId: sub.parentId,
      payload: { subtaskId, title: sub.title },
    });
    return this.getTodoById(sub.parentId)!;
  }

  reorderSubtasks(parentTaskId: string, orderedSubtaskIds: string[]): WorkbenchTodo {
    this.owner.ensureOpen();
    const existing = this.getTodoById(parentTaskId);
    if (!existing) {
      throw new StorageError('TODO_NOT_FOUND', `未找到待办: ${parentTaskId}`);
    }
    const effectiveParentId = existing.parentId || parentTaskId;
    const parent = effectiveParentId === parentTaskId ? existing : this.getTodoById(effectiveParentId);
    if (!parent) {
      throw new StorageError('TODO_NOT_FOUND', `未找到父待办: ${effectiveParentId}`);
    }
    const currentSubs = parent.subtasks;
    if (currentSubs.length <= 1) {
      return parent;
    }

    const validMap = new Map(currentSubs.map((s) => [s.subtaskId, s]));
    const seen = new Set<string>();
    const finalOrder: string[] = [];
    for (const rawId of orderedSubtaskIds) {
      const id = String(rawId ?? '').trim();
      if (!id || seen.has(id) || !validMap.has(id)) continue;
      seen.add(id);
      finalOrder.push(id);
    }
    for (const s of currentSubs) {
      if (!seen.has(s.subtaskId)) {
        seen.add(s.subtaskId);
        finalOrder.push(s.subtaskId);
      }
    }

    const orderChanged = finalOrder.some((id, idx) => id !== currentSubs[idx]?.subtaskId);
    const strictlyIncreasing = currentSubs.every(
      (s, idx) => idx === 0 || s.sortOrder > currentSubs[idx - 1].sortOrder,
    );
    if (!orderChanged && strictlyIncreasing) {
      return parent;
    }

    const now = new Date().toISOString();
    this.db.exec('SAVEPOINT task_change');
    try {
      const stmt = this.db.prepare(
        'UPDATE todos SET sort_order = ?, updated_at = ? WHERE task_id = ? AND parent_id = ?',
      );
      for (let idx = 0; idx < finalOrder.length; idx += 1) {
        const subId = finalOrder[idx];
        const desiredOrder = (idx + 1) * 10;
        if (validMap.get(subId)?.sortOrder !== desiredOrder) {
          stmt.run(desiredOrder, now, subId, effectiveParentId);
        }
      }
      this.owner.appendActivity({
        actor: 'user',
        action: 'reorder_subtasks',
        targetId: effectiveParentId,
        payload: { subtaskIds: finalOrder },
      });
      this.db.exec('RELEASE task_change');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }

    return this.getTodoById(effectiveParentId)!;
  }

  attachTodoAsSubtask(
    parentTaskId: string,
    sourceTaskId: string,
  ): { parent: WorkbenchTodo; removedTaskId: string } {
    this.owner.ensureOpen();
    if (!parentTaskId || !sourceTaskId || parentTaskId === sourceTaskId) {
      throw new StorageError('INVALID_ATTACH_TARGET', '不能将待办设为自己的子任务。');
    }
    const rawParent = this.getTodoById(parentTaskId);
    if (!rawParent) {
      throw new StorageError('TODO_NOT_FOUND', `未找到父待办: ${parentTaskId}`);
    }
    // Enforce clean 2-level hierarchy: if target itself is a subtask, attach to its top-level parent
    const effectiveParentId = rawParent.parentId || parentTaskId;
    if (effectiveParentId === sourceTaskId) {
      throw new StorageError('INVALID_ATTACH_TARGET', '不能将待办设为自己的子任务。');
    }
    const source = this.getTodoById(sourceTaskId);
    if (!source) {
      throw new StorageError('TODO_NOT_FOUND', `未找到来源待办: ${sourceTaskId}`);
    }

    const now = new Date().toISOString();

    this.db.exec('SAVEPOINT task_change');
    try {
      const maxRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(sort_order), 0) AS m FROM todos WHERE parent_id = ? AND deleted_at = ''",
        )
        .get(effectiveParentId) as { m?: number };
      let nextOrder = Number(maxRow?.m ?? 0) + 10;

      // 1. Reparent the source todo directly (100% lossless: preserves description, tags, dates, priority, reminder!)
      this.db
        .prepare('UPDATE todos SET parent_id = ?, sort_order = ?, updated_at = ? WHERE task_id = ?')
        .run(effectiveParentId, nextOrder, now, sourceTaskId);

      // 2. Flatten any existing child subtasks of source cleanly under effectiveParentId (max 2-level tree)
      for (const child of source.subtasks) {
        nextOrder += 10;
        this.db
          .prepare('UPDATE todos SET parent_id = ?, sort_order = ?, updated_at = ? WHERE task_id = ?')
          .run(effectiveParentId, nextOrder, now, child.subtaskId);
      }

      this.db.exec('RELEASE task_change');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      } catch {
        // Ignore rollback error.
      }
      throw err;
    }

    this.owner.appendActivity({
      actor: 'user',
      action: 'attach_todo_as_subtask',
      targetId: effectiveParentId,
      payload: { sourceTaskId, subtaskId: sourceTaskId, title: source.title },
    });

    return {
      parent: this.getTodoById(effectiveParentId)!,
      removedTaskId: sourceTaskId,
    };
  }

  claimDueReminders(nowIso = new Date().toISOString()): WorkbenchTodo[] {
    this.owner.ensureOpen();
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) return [];

    const claimedIds: string[] = [];
    this.db.exec('SAVEPOINT task_change');
    try {
      const candidates = this.db
        .prepare(
          `SELECT task_id, reminder_at
           FROM todos
           WHERE status = 'active'
             AND deleted_at = ''
             AND reminder_at != ''
             AND reminder_notified_for != reminder_at`,
        )
        .all() as Array<{ task_id: string; reminder_at: string }>;

      const markStmt = this.db.prepare(
        'UPDATE todos SET reminder_notified_for = ?, updated_at = ? WHERE task_id = ?',
      );

      for (const cand of candidates) {
        const remMs = Date.parse(cand.reminder_at);
        if (Number.isFinite(remMs) && remMs <= nowMs) {
          markStmt.run(cand.reminder_at, nowIso, cand.task_id);
          claimedIds.push(cand.task_id);
        }
      }
      this.db.exec('RELEASE task_change');
    } catch (err) {
      this.db.exec('ROLLBACK TO task_change; RELEASE task_change');
      throw err;
    }

    return claimedIds.map((id) => this.getTodoById(id)).filter((t): t is WorkbenchTodo => Boolean(t));
  }
}
