import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  GOAL_HORIZONS,
  GOAL_STAGES,
  MILESTONE_STATUSES,
  type CommandContext,
  type GoalChange,
  type GoalCreateInput,
  type GoalFields,
  type GoalLinkInput,
  type GoalOverview,
  type GoalRecord,
  type GoalUpdateInput,
  type MilestoneCreateInput,
  type MilestoneFields,
  type MilestoneRecord,
  type MilestoneUpdateInput,
  type WorkbenchGoal,
} from '../../contracts';
import type { DataDb } from './data-db';
import { StorageError } from './errors';

const GOAL_COLUMNS = `goal_id AS goalId, title, stage, horizon, due_date AS dueDate,
  reason_doc_id AS reasonDocId, version, created_at AS createdAt, updated_at AS updatedAt`;
const MILESTONE_COLUMNS = `milestone_id AS milestoneId, goal_id AS goalId, title, status,
  due_date AS dueDate, version`;
const LEGACY_IMPORT_ID = 'legacy_goal_import_id';

const INITIAL_FIELDS: GoalFields = {
  title: '',
  stage: 'exploring',
  horizon: '',
  dueDate: '',
  reasonDocId: '',
};

function goalFields(input: Partial<GoalFields>, current: GoalFields): GoalFields {
  const {
    title = current.title,
    stage = current.stage,
    horizon = current.horizon,
    dueDate = current.dueDate,
    reasonDocId = current.reasonDocId,
  } = input;
  if (typeof title !== 'string' || !title.trim()) {
    throw new StorageError('EMPTY_CONTENT', '目标标题不能为空。');
  }
  if (!GOAL_STAGES.includes(stage) || !GOAL_HORIZONS.includes(horizon)) {
    throw new StorageError('INVALID_GOAL', '目标阶段或时间层级无效。');
  }
  if (typeof dueDate !== 'string' || typeof reasonDocId !== 'string') {
    throw new StorageError('INVALID_GOAL', '目标期限或理由文档无效。');
  }
  return { title: title.trim(), stage, horizon, dueDate: validatedDate(dueDate), reasonDocId: reasonDocId.trim() };
}

function validatedDate(value: string): string {
  const date = value.trim();
  if (date) {
    const midnight = new Date(`${date}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(midnight.getTime()) ||
      midnight.toISOString().slice(0, 10) !== date
    ) {
      throw new StorageError('INVALID_GOAL_DATE', '期限必须是有效日期。');
    }
  }
  return date;
}

function milestoneFields(input: Partial<MilestoneFields>, current: MilestoneFields): MilestoneFields {
  const {
    title = current.title,
    status = current.status,
    dueDate = current.dueDate,
    goalId = current.goalId,
  } = input;
  if (typeof title !== 'string' || !title.trim()) {
    throw new StorageError('EMPTY_CONTENT', '里程碑标题不能为空。');
  }
  if (!MILESTONE_STATUSES.includes(status) || typeof dueDate !== 'string'
      || (goalId !== null && (typeof goalId !== 'string' || !goalId))) {
    throw new StorageError('INVALID_MILESTONE', '里程碑状态、期限或关联目标无效。');
  }
  return { title: title.trim(), status, dueDate: validatedDate(dueDate), goalId };
}

export class GoalRepository {
  constructor(private readonly db: DatabaseSync, private readonly owner: DataDb) {}

  list(): GoalRecord[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(`SELECT ${GOAL_COLUMNS} FROM goals ORDER BY updated_at DESC, goal_id`)
      .all() as unknown as GoalRecord[];
    return rows.map((row) => ({ ...row }));
  }

  overview(): GoalOverview {
    const goals = this.list();
    const milestones = this.db.prepare(
      `SELECT ${MILESTONE_COLUMNS} FROM milestones ORDER BY due_date = '', due_date, updated_at DESC, milestone_id`,
    ).all() as unknown as MilestoneRecord[];
    const documents = this.db.prepare(
      `SELECT links.goal_id AS goalId, links.asset_id AS assetId, COALESCE(assets.title, '') AS title,
              CASE WHEN assets.is_missing = 0 AND assets.file_type_code IN ('md', 'note') THEN 1 ELSE 0 END AS available
       FROM goal_documents links LEFT JOIN assets ON assets.asset_id = links.asset_id
       ORDER BY assets.title, links.asset_id`,
    ).all().map((row) => ({
      goalId: String(row.goalId),
      assetId: String(row.assetId),
      title: String(row.title),
      available: row.available === 1,
    }));
    return {
      goals,
      milestones: milestones.map((row) => ({ ...row })),
      documents,
      tasks: this.db.prepare('SELECT goal_id AS goalId, task_id AS taskId FROM goal_tasks')
        .all().map((row) => ({ goalId: String(row.goalId), taskId: String(row.taskId) })),
      focusedGoalIds: this.db.prepare('SELECT goal_id FROM goal_focus ORDER BY added_at, goal_id')
        .all().map((row) => String(row.goal_id)),
      legacyGoal: this.owner.getMode() === 'real' ? this.owner.getSetting<WorkbenchGoal>('goal_summary') : null,
      legacyImported: Boolean(this.owner.getSetting<string>(LEGACY_IMPORT_ID)),
    };
  }

  history(goalId: string): GoalChange[] {
    this.get(goalId);
    const rows = this.db.prepare(
      `SELECT version, before_json, after_json, reason_doc_id AS reasonDocId, actor,
              changed_at AS changedAt FROM goal_history WHERE goal_id = ? ORDER BY version DESC`,
    ).all(goalId);
    return rows.map((row) => ({
      version: Number(row.version),
      before: row.before_json === null ? null : JSON.parse(String(row.before_json)),
      after: JSON.parse(String(row.after_json)),
      reasonDocId: String(row.reasonDocId),
      actor: row.actor as CommandContext['actor'],
      changedAt: String(row.changedAt),
    }));
  }

  create(context: CommandContext, input: GoalCreateInput): GoalRecord {
    return this.owner.execute(context, 'create-goal', input, () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new StorageError('INVALID_GOAL', '目标内容无效。');
      }
      const fields = goalFields(input, INITIAL_FIELDS);
      this.checkReason(fields.reasonDocId);
      return this.insertGoal(fields, context.actor);
    });
  }

  update(context: CommandContext, input: GoalUpdateInput): GoalRecord {
    return this.owner.execute(context, 'update-goal', input, () => {
      if (!input?.patch || typeof input.patch !== 'object' || Array.isArray(input.patch)) {
        throw new StorageError('INVALID_GOAL', '目标变更内容无效。');
      }
      const current = this.get(input.goalId);
      if (current.version !== input.expectedVersion) {
        throw new StorageError('STALE_GOAL', '目标已更新，请刷新后比对再保存。');
      }

      const { goalId, version, createdAt } = current;
      const before = goalFields({}, current);
      const after = goalFields(input.patch, before);
      if (JSON.stringify(before) === JSON.stringify(after)) return current;
      if (after.reasonDocId !== before.reasonDocId) this.checkReason(after.reasonDocId);
      const reasonDocId = input.changeReasonDocId ?? '';
      this.checkReason(reasonDocId);
      const now = new Date().toISOString();
      this.db.prepare(
        `UPDATE goals SET title = ?, stage = ?, horizon = ?, due_date = ?, reason_doc_id = ?,
           version = ?, updated_at = ? WHERE goal_id = ?`,
      ).run(after.title, after.stage, after.horizon, after.dueDate, after.reasonDocId, version + 1, now, goalId);
      this.recordChange(goalId, {
        version: version + 1,
        before,
        after,
        reasonDocId,
        actor: context.actor,
        changedAt: now,
      });
      return { ...after, goalId, version: version + 1, createdAt, updatedAt: now };
    });
  }

  createMilestone(context: CommandContext, input: MilestoneCreateInput): MilestoneRecord {
    return this.owner.execute(context, 'create-milestone', input, () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new StorageError('INVALID_MILESTONE', '里程碑内容无效。');
      }
      const fields = milestoneFields(input, { title: '', goalId: null, dueDate: '', status: 'planned' });
      if (fields.goalId !== null) this.get(fields.goalId);
      const milestoneId = `milestone_${randomUUID()}`;
      this.db.prepare(
        `INSERT INTO milestones(milestone_id, goal_id, title, status, due_date, version, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      ).run(milestoneId, fields.goalId, fields.title, fields.status, fields.dueDate, new Date().toISOString());
      return { ...fields, milestoneId, version: 1 };
    });
  }

  updateMilestone(context: CommandContext, input: MilestoneUpdateInput): MilestoneRecord {
    return this.owner.execute(context, 'update-milestone', input, () => {
      if (!input?.patch || typeof input.patch !== 'object' || Array.isArray(input.patch)
          || typeof input.milestoneId !== 'string') {
        throw new StorageError('INVALID_MILESTONE', '里程碑变更内容无效。');
      }
      const row = this.db.prepare(`SELECT ${MILESTONE_COLUMNS} FROM milestones WHERE milestone_id = ?`)
        .get(input.milestoneId) as unknown as MilestoneRecord | undefined;
      if (!row) throw new StorageError('MILESTONE_NOT_FOUND', '未找到里程碑。');
      if (row.version !== input.expectedVersion) {
        throw new StorageError('STALE_MILESTONE', '里程碑已更新，请刷新后比对再保存。');
      }
      const { milestoneId, version, ...before } = row;
      const after = milestoneFields(input.patch, before);
      if (after.goalId !== null) this.get(after.goalId);
      if (before.title === after.title && before.goalId === after.goalId
          && before.status === after.status && before.dueDate === after.dueDate) {
        return { ...row };
      }
      this.db.prepare(
        `UPDATE milestones SET goal_id = ?, title = ?, status = ?, due_date = ?, version = ?, updated_at = ?
         WHERE milestone_id = ?`,
      ).run(after.goalId, after.title, after.status, after.dueDate, version + 1, new Date().toISOString(), milestoneId);
      return { ...after, milestoneId, version: version + 1 };
    });
  }

  setLink(context: CommandContext, input: GoalLinkInput): boolean {
    return this.owner.execute(context, 'set-goal-link', input, () => {
      const { goalId, targetId, kind, linked } = input ?? {};
      if ((kind !== 'document' && kind !== 'task') || typeof targetId !== 'string' || !targetId
          || typeof linked !== 'boolean') {
        throw new StorageError('INVALID_GOAL_LINK', '关联内容无效。');
      }
      this.get(goalId);
      if (linked) {
        if (kind === 'document' && !this.isMarkdown(targetId)) {
          throw new StorageError('GOAL_DOCUMENT_NOT_FOUND', '当前工作区未找到可关联的 Markdown 文档。');
        }
        if (kind === 'task' && !this.owner.getTodoById(targetId)) {
          throw new StorageError('TODO_NOT_FOUND', '当前工作区未找到待办。');
        }
      }
      // Both identifiers are selected from fixed values after checking kind.
      const [table, column] = kind === 'document' ? ['goal_documents', 'asset_id'] : ['goal_tasks', 'task_id'];
      if (linked) {
        this.db.prepare(
          `INSERT INTO ${table}(goal_id, ${column}) VALUES (?, ?) ON CONFLICT DO NOTHING`,
        ).run(goalId, targetId);
      } else {
        this.db.prepare(`DELETE FROM ${table} WHERE goal_id = ? AND ${column} = ?`).run(goalId, targetId);
      }
      return linked;
    });
  }

  setFocus(context: CommandContext, goalId: string, focused: boolean): boolean {
    return this.owner.execute(context, 'set-goal-focus', { goalId, focused }, () => {
      this.get(goalId);
      if (typeof focused !== 'boolean') {
        throw new StorageError('INVALID_GOAL_FOCUS', '首页重点设置无效。');
      }
      if (!focused) {
        this.db.prepare('DELETE FROM goal_focus WHERE goal_id = ?').run(goalId);
        return false;
      }
      if (!this.db.prepare('SELECT 1 FROM goal_focus WHERE goal_id = ?').get(goalId)) {
        const count = this.db.prepare('SELECT COUNT(*) AS total FROM goal_focus').get();
        if (Number(count?.total) >= 3) {
          throw new StorageError('GOAL_FOCUS_LIMIT', '首页最多展示 3 项重点目标，请先移除一项。');
        }
        this.db.prepare('INSERT INTO goal_focus VALUES (?, ?)').run(goalId, new Date().toISOString());
      }
      return true;
    });
  }

  importLegacy(context: CommandContext, expected: WorkbenchGoal): GoalRecord {
    return this.owner.execute(context, 'import-legacy-goal', expected, () => {
      const imported = this.owner.getSetting<string>(LEGACY_IMPORT_ID);
      if (imported) return this.get(imported);
      const legacy = this.owner.getSetting<WorkbenchGoal>('goal_summary');
      if (this.owner.getMode() === 'demo' || typeof legacy?.title !== 'string' || !legacy.title.trim()) {
        throw new StorageError('LEGACY_GOAL_NOT_FOUND', '没有可导入的目标摘要。');
      }
      const keys = ['title', 'stage', 'nextStep', 'pendingNote', 'linkedDocId'] as const;
      if (!keys.every((key) => expected?.[key] === legacy[key])) {
        throw new StorageError('STALE_GOAL', '旧目标摘要已变化，请刷新后再导入。');
      }
      const reasonDocId = this.isMarkdown(legacy.linkedDocId) ? legacy.linkedDocId : '';
      const goal = this.insertGoal(goalFields({ title: legacy.title, reasonDocId }, INITIAL_FIELDS), context.actor);
      this.owner.setSetting(LEGACY_IMPORT_ID, goal.goalId);
      return goal;
    });
  }

  private insertGoal(fields: GoalFields, actor: CommandContext['actor']): GoalRecord {
    const now = new Date().toISOString();
    const goalId = `goal_${randomUUID()}`;
    this.db.prepare(
      `INSERT INTO goals(goal_id, title, stage, horizon, due_date, reason_doc_id, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(goalId, fields.title, fields.stage, fields.horizon, fields.dueDate, fields.reasonDocId, now, now);
    this.recordChange(goalId, {
      version: 1,
      before: null,
      after: fields,
      reasonDocId: fields.reasonDocId,
      actor,
      changedAt: now,
    });
    return { ...fields, goalId, version: 1, createdAt: now, updatedAt: now };
  }

  private get(goalId: string): GoalRecord {
    this.owner.ensureOpen();
    if (typeof goalId !== 'string' || !goalId) {
      throw new StorageError('GOAL_NOT_FOUND', '未找到目标。');
    }
    const row = this.db.prepare(`SELECT ${GOAL_COLUMNS} FROM goals WHERE goal_id = ?`).get(goalId);
    if (!row) throw new StorageError('GOAL_NOT_FOUND', '未找到目标。');
    return { ...row } as unknown as GoalRecord;
  }

  private checkReason(assetId: string): void {
    if (assetId !== '' && !this.isMarkdown(assetId)) {
      throw new StorageError('GOAL_REASON_NOT_FOUND', '当前工作区未找到可用的 Markdown 理由文档。');
    }
  }

  private isMarkdown(assetId: string): boolean {
    const doc = typeof assetId === 'string' && assetId ? this.owner.getDocPreviewMeta(assetId) : null;
    return doc?.fileTypeCode === 'md' || doc?.fileTypeCode === 'note';
  }

  private recordChange(goalId: string, change: GoalChange): void {
    this.db.prepare(
      `INSERT INTO goal_history(goal_id, version, before_json, after_json, reason_doc_id, actor, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      goalId,
      change.version,
      change.before === null ? null : JSON.stringify(change.before),
      JSON.stringify(change.after),
      change.reasonDocId,
      change.actor,
      change.changedAt,
    );
  }
}
