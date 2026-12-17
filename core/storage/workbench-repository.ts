import { DatabaseSync } from 'node:sqlite';
import type {
  WorkbenchBrief,
  WorkbenchGoal,
  WorkbenchReflection,
  WorkbenchReview,
  WorkbenchSnapshot,
} from '../types';
import { DEMO_GOAL, DEMO_REFLECTION, DEMO_SAMPLE_DAY, EMPTY_GOAL, EMPTY_REFLECTION } from './demo-seed';

import { StorageError } from './errors';
import type { DataDb } from './data-db';
function todayIsoDate(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export class WorkbenchQueries {
  constructor(
    private readonly db: DatabaseSync,
    private readonly owner: DataDb,
  ) {}
  listPendingReviews(): WorkbenchReview[] {
    return this.owner.dream.listReviews('pending');
  }

  decideReview(reviewId: string, decision: 'accepted' | 'rejected'): void {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    const result = this.db
      .prepare("UPDATE reviews SET status = ?, updated_at = ? WHERE review_id = ? AND status = 'pending'")
      .run(decision, now, reviewId);
    if (Number(result.changes) === 0) {
      throw new StorageError('REVIEW_NOT_FOUND', `未找到提案: ${reviewId}`);
    }
    this.owner.appendActivity({
      actor: 'user',
      action: `review_${decision}`,
      targetId: reviewId,
    });
  }

  saveReflection(answerText: string): WorkbenchReflection {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    const current = this.getReflection();
    this.db
      .prepare(
        `INSERT INTO reflections(question_id, tag, question_text, answer_text, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(question_id) DO UPDATE SET answer_text = excluded.answer_text, updated_at = excluded.updated_at`,
      )
      .run(current.questionId, current.tag, current.questionText, answerText.trim(), now);
    this.owner.appendActivity({
      actor: 'user',
      action: 'save_reflection',
      targetId: current.questionId,
    });
    return {
      ...current,
      answerText: answerText.trim(),
    };
  }

  getReflection(): WorkbenchReflection {
    this.owner.ensureOpen();
    const row = this.db
      .prepare('SELECT question_id, tag, question_text, answer_text FROM reflections LIMIT 1')
      .get() as
      | {
          question_id: string;
          tag: string;
          question_text: string;
          answer_text: string;
        }
      | undefined;
    if (row) {
      return {
        questionId: row.question_id,
        tag: row.tag,
        questionText: row.question_text,
        answerText: row.answer_text,
      };
    }
    return this.owner.getMode() === 'demo' ? DEMO_REFLECTION : EMPTY_REFLECTION;
  }

  getSampleDay() {
    return this.owner.getMode() === 'demo' ? DEMO_SAMPLE_DAY : todayIsoDate();
  }

  getWorkbenchSnapshot(includeBody = true): WorkbenchSnapshot {
    this.owner.ensureOpen();
    const mode = this.owner.getMode();
    const briefs = (
      this.db
        .prepare(
          `SELECT brief_id, date_label, short_date, title, sub_label, body_html, is_today
           FROM briefs ORDER BY sort_order ASC`,
        )
        .all() as Array<{
        brief_id: string;
        date_label: string;
        short_date: string;
        title: string;
        sub_label: string;
        body_html: string;
        is_today: number;
      }>
    ).map<WorkbenchBrief>((b) => ({
      briefId: b.brief_id,
      reportDate: b.brief_id.replace(/^brief-/, ''),
      dateLabel: b.date_label,
      shortDate: b.short_date,
      title: b.title,
      subLabel: b.sub_label,
      domainLabel: mode === 'demo' ? '演示空间' : '',
      relPath: '',
      sourceKind: 'demo',
      bodyHtml: b.body_html,
      isToday: b.is_today === 1,
    }));

    const artifacts = this.owner.dream.listArtifacts();

    const savedGoal = this.owner.getSetting<WorkbenchGoal>('goal_summary');
    const goal = savedGoal ?? (mode === 'demo' ? DEMO_GOAL : EMPTY_GOAL);

    return {
      mode,
      sampleDay: this.getSampleDay(),
      containers: this.owner.getContainersCache(),
      docs: this.owner.listDocs(includeBody),
      todos: this.owner.listTodos(),
      deletedTodos: this.owner.listDeletedTodos(),
      reviews: this.listPendingReviews(),
      briefs,
      artifacts,
      reflection: this.getReflection(),
      goal,
      goalOverview: this.owner.goals.overview(),
      scanSummary: this.owner.getScanSummary(),
      projectSuggestions: [],
      briefSourceDirs: this.owner.getBriefSourceDirs(),
      recommendedBriefDirs: [],
      displayName: this.owner.getUserDisplayName(),
    };
  }
}
