import { DatabaseSync } from 'node:sqlite';
import {
  DEMO_ARTIFACTS,
  DEMO_BRIEFS,
  DEMO_CONTAINERS,
  DEMO_DOCS,
  DEMO_GOAL,
  DEMO_REFLECTION,
  DEMO_REVIEWS,
  DEMO_TODOS,
} from './demo-seed';

import type { DataDb } from './data-db';
import { normalizePriority } from '../modules/tasks/rules';

export class DemoSeeder {
  constructor(
    private readonly db: DatabaseSync,
    private readonly owner: DataDb,
  ) {}
  seedDemoData(forceReset = false): void {
    this.owner.ensureOpen();
    if (!forceReset && this.owner.isDemoSeeded()) return;

    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        DELETE FROM command_receipts;
        DELETE FROM dream_runs;
        DELETE FROM dream_processed_sources;
        DELETE FROM dream_prompt_cards;
        DELETE FROM capture_digests;
        DELETE FROM assets;
        DELETE FROM asset_state;
        DELETE FROM todos;
        DELETE FROM milestones;
        DELETE FROM goals;
        DELETE FROM reviews;
        DELETE FROM briefs;
        DELETE FROM artifacts;
        DELETE FROM reflections;
      `);
      this.owner.deleteSetting('legacy_goal_import_id');

      const insAsset = this.db.prepare(
        `INSERT INTO assets(
           asset_id, rel_path, title, container_code, container_label, semantic_role,
           file_type_code, size_bytes, mtime_ms, fingerprint, body, is_inbox, is_missing,
           sort_order, first_seen_at, last_seen_at, display_time_hint
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      );
      const insState = this.db.prepare(
        `INSERT INTO asset_state(asset_id, read_status, read_position, importance, temperature, updated_at)
         VALUES (?, ?, NULL, 'normal', 'normal', ?)`,
      );

      DEMO_DOCS.forEach((doc, idx) => {
        insAsset.run(
          doc.assetId,
          doc.relPath,
          doc.title,
          doc.containerCode,
          doc.containerLabel,
          doc.semanticRole,
          doc.fileTypeCode,
          doc.sizeBytes,
          doc.mtimeMs,
          `demo:${doc.assetId}`,
          doc.body,
          doc.isInbox ? 1 : 0,
          (idx + 1) * 10,
          doc.firstSeenAt,
          now,
          doc.displayTimeHint ?? null,
        );
        insState.run(doc.assetId, doc.readStatus, now);
      });

      const insTodo = this.db.prepare(
        `INSERT INTO todos(
           task_id, parent_id, title, subtitle, done, status, priority, description, start_date, due_date, project_name,
           tags_json, reminder_at, reminder_notified_for, completed_at, cancelled_at, deleted_at,
           sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`,
      );
      DEMO_TODOS.forEach((t, idx) => {
        insTodo.run(
          t.taskId,
          '',
          t.title,
          t.subtitle,
          t.status === 'done' || t.done ? 1 : 0,
          t.status,
          normalizePriority(t.priority),
          t.description,
          t.startDate ?? '',
          t.dueDate,
          t.projectName ?? '',
          JSON.stringify(t.tags ?? []),
          t.reminderAt ?? '',
          t.reminderNotifiedFor ?? '',
          t.completedAt ?? '',
          t.cancelledAt ?? '',
          (idx + 1) * 10,
          now,
          now,
        );
        for (const sub of t.subtasks ?? []) {
          const isDone = sub.done ? 1 : 0;
          insTodo.run(
            sub.subtaskId,
            t.taskId,
            sub.title,
            '',
            isDone,
            isDone ? 'done' : 'active',
            normalizePriority(sub.priority ?? t.priority),
            sub.description ?? '',
            sub.startDate ?? '',
            sub.dueDate ?? '',
            sub.projectName ?? t.projectName ?? '',
            JSON.stringify(sub.tags ?? []),
            sub.reminderAt ?? '',
            '',
            isDone ? now : '',
            '',
            sub.sortOrder,
            now,
            now,
          );
        }
      });

      const insRev = this.db.prepare(
        `INSERT INTO reviews(review_id, title, category_code, suggestion, evidence, before_text, status, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      DEMO_REVIEWS.forEach((r, idx) => {
        insRev.run(
          r.reviewId,
          r.title,
          r.categoryCode,
          r.suggestion,
          r.evidence,
          r.beforeText,
          r.status,
          (idx + 1) * 10,
          now,
        );
      });

      const insBrief = this.db.prepare(
        `INSERT INTO briefs(brief_id, date_label, short_date, title, sub_label, body_html, is_today, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      DEMO_BRIEFS.forEach((b, idx) => {
        insBrief.run(
          b.briefId,
          b.dateLabel,
          b.shortDate,
          b.title,
          b.subLabel,
          b.bodyHtml,
          b.isToday ? 1 : 0,
          (idx + 1) * 10,
        );
      });

      const insArt = this.db.prepare(
        `INSERT INTO artifacts(artifact_id, title, subtitle, icon_name, tone_code, target_doc_id, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      DEMO_ARTIFACTS.forEach((a, idx) => {
        insArt.run(a.artifactId, a.title, a.subtitle, a.iconName, a.toneCode, a.targetDocId, (idx + 1) * 10);
      });

      this.db
        .prepare(
          `INSERT INTO reflections(question_id, tag, question_text, answer_text, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          DEMO_REFLECTION.questionId,
          DEMO_REFLECTION.tag,
          DEMO_REFLECTION.questionText,
          DEMO_REFLECTION.answerText,
          now,
        );

      this.owner.setSetting('goal_summary', DEMO_GOAL);
      this.owner.saveContainersCache(DEMO_CONTAINERS);
      this.owner.setMetaValue('workspace_mode', 'demo', now);
      this.owner.setMetaValue('demo_seeded_v3', '1', now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}
