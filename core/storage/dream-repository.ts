import type { DatabaseSync } from 'node:sqlite';
import type {
  ActivityLogRecord,
  CaptureDigestRecord,
  DreamPromptCard,
  DreamRunRecord,
  DreamRunStatus,
  MemoryChangeType,
  ReviewCategoryCode,
  ReviewOperationCode,
  ReviewStatus,
  ToneCode,
  WorkbenchArtifact,
  WorkbenchReview,
} from '../../contracts';
import type { DataDb } from './data-db';

export interface ReviewRowFull {
  review_id: string;
  title: string;
  category_code: ReviewCategoryCode;
  suggestion: string;
  evidence: string;
  before_text: string;
  status: ReviewStatus;
  run_id: string;
  action_id: string;
  operation: ReviewOperationCode;
  target_path: string;
  target_section: string;
  expected_version: string;
  impact_scope: string;
  payload_json: string;
  edited_suggestion: string;
  dedupe_key: string;
  rollback_json: string;
  decision_note: string;
  decided_at: string;
  applied_at: string;
  created_at: string;
  updated_at: string;
}

export interface ProcessedSourceRecord {
  sourceId: string;
  skillName: string;
  ruleVersion: string;
  sourceVersion: string;
  runId: string;
  status: 'succeeded' | 'failed';
  errorMessage: string;
  updatedAt: string;
}

const MEMORY_CHANGE_TYPES = new Set<MemoryChangeType>([
  'fact_change',
  'view_evolution',
  'correction',
  'preference',
]);

function extractMemoryChangeType(payloadJson: string): MemoryChangeType | undefined {
  if (!payloadJson) return undefined;
  try {
    const obj = JSON.parse(payloadJson) as Record<string, unknown>;
    const raw = obj.memoryChangeType ?? obj.changeType;
    if (typeof raw === 'string' && MEMORY_CHANGE_TYPES.has(raw as MemoryChangeType)) {
      return raw as MemoryChangeType;
    }
  } catch {
    // Ignore malformed payload
  }
  return undefined;
}

function mapReviewRow(r: ReviewRowFull): WorkbenchReview {
  return {
    reviewId: r.review_id,
    title: r.title,
    categoryCode: r.category_code,
    suggestion: r.suggestion,
    evidence: r.evidence,
    beforeText: r.before_text,
    status: r.status,
    runId: r.run_id || undefined,
    actionId: r.action_id || undefined,
    operation: r.operation || 'general',
    memoryChangeType: extractMemoryChangeType(r.payload_json),
    targetPath: r.target_path || undefined,
    targetSection: r.target_section || undefined,
    expectedVersion: r.expected_version || undefined,
    impactScope: r.impact_scope || undefined,
    payloadJson: r.payload_json || undefined,
    editedSuggestion: r.edited_suggestion || undefined,
    dedupeKey: r.dedupe_key || undefined,
    decisionNote: r.decision_note || undefined,
    decidedAt: r.decided_at || undefined,
    appliedAt: r.applied_at || undefined,
    createdAt: r.created_at || r.updated_at || undefined,
    canRollback: r.status === 'accepted' && Boolean(r.rollback_json),
  };
}

export class DreamRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly owner: DataDb,
  ) {}

  getReviewRow(reviewId: string): ReviewRowFull | null {
    this.owner.ensureOpen();
    const row = this.db
      .prepare(
        `SELECT review_id, title, category_code, suggestion, evidence, before_text, status,
                run_id, action_id, operation, target_path, target_section, expected_version,
                impact_scope, payload_json, edited_suggestion, dedupe_key, rollback_json,
                decision_note, decided_at, applied_at, created_at, updated_at
         FROM reviews WHERE review_id = ?`,
      )
      .get(reviewId) as ReviewRowFull | undefined;
    return row ?? null;
  }

  getReviewById(reviewId: string): WorkbenchReview | null {
    const row = this.getReviewRow(reviewId);
    return row ? mapReviewRow(row) : null;
  }

  getReviewByActionId(actionId: string): WorkbenchReview | null {
    if (!actionId) return null;
    this.owner.ensureOpen();
    const row = this.db
      .prepare(
        `SELECT review_id, title, category_code, suggestion, evidence, before_text, status,
                run_id, action_id, operation, target_path, target_section, expected_version,
                impact_scope, payload_json, edited_suggestion, dedupe_key, rollback_json,
                decision_note, decided_at, applied_at, created_at, updated_at
         FROM reviews WHERE action_id = ?`,
      )
      .get(actionId) as ReviewRowFull | undefined;
    return row ? mapReviewRow(row) : null;
  }

  hasRejectedDedupeKey(dedupeKey: string): boolean {
    if (!dedupeKey) return false;
    this.owner.ensureOpen();
    const row = this.db
      .prepare("SELECT 1 FROM reviews WHERE dedupe_key = ? AND status = 'rejected' LIMIT 1")
      .get(dedupeKey);
    return Boolean(row);
  }

  listReviews(status?: ReviewStatus | 'all'): WorkbenchReview[] {
    this.owner.ensureOpen();
    const sql =
      status && status !== 'all'
        ? `SELECT review_id, title, category_code, suggestion, evidence, before_text, status,
                  run_id, action_id, operation, target_path, target_section, expected_version,
                  impact_scope, payload_json, edited_suggestion, dedupe_key, rollback_json,
                  decision_note, decided_at, applied_at, created_at, updated_at
           FROM reviews WHERE status = ?
           ORDER BY COALESCE(NULLIF(created_at, ''), updated_at) DESC, sort_order ASC`
        : `SELECT review_id, title, category_code, suggestion, evidence, before_text, status,
                  run_id, action_id, operation, target_path, target_section, expected_version,
                  impact_scope, payload_json, edited_suggestion, dedupe_key, rollback_json,
                  decision_note, decided_at, applied_at, created_at, updated_at
           FROM reviews
           ORDER BY CASE status
             WHEN 'pending' THEN 0
             WHEN 'conflict' THEN 1
             WHEN 'deferred' THEN 2
             WHEN 'accepted' THEN 3
             WHEN 'rolled_back' THEN 4
             ELSE 5 END,
             COALESCE(NULLIF(created_at, ''), updated_at) DESC, sort_order ASC`;
    const rows = (status && status !== 'all'
      ? this.db.prepare(sql).all(status)
      : this.db.prepare(sql).all()) as unknown as ReviewRowFull[];
    return rows.map(mapReviewRow);
  }

  insertReview(input: {
    reviewId: string;
    runId: string;
    actionId: string;
    operation: ReviewOperationCode;
    categoryCode: ReviewCategoryCode;
    title: string;
    suggestion: string;
    evidence: string;
    beforeText: string;
    targetPath: string;
    targetSection: string;
    expectedVersion: string;
    impactScope: string;
    payloadJson: string;
    dedupeKey: string;
    now: string;
  }): WorkbenchReview {
    this.owner.ensureOpen();
    const maxSort = (
      this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM reviews').get() as { m: number }
    ).m;
    this.db
      .prepare(
        `INSERT INTO reviews(
           review_id, title, category_code, suggestion, evidence, before_text, status, sort_order,
           run_id, action_id, operation, target_path, target_section, expected_version,
           impact_scope, payload_json, edited_suggestion, dedupe_key, rollback_json,
           decision_note, decided_at, applied_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', '', '', '', ?, ?)`,
      )
      .run(
        input.reviewId,
        input.title,
        input.categoryCode,
        input.suggestion,
        input.evidence,
        input.beforeText,
        maxSort + 10,
        input.runId,
        input.actionId,
        input.operation,
        input.targetPath,
        input.targetSection,
        input.expectedVersion,
        input.impactScope,
        input.payloadJson,
        input.dedupeKey,
        input.now,
        input.now,
      );
    return this.getReviewById(input.reviewId)!;
  }

  updateReviewState(
    reviewId: string,
    patch: {
      status: ReviewStatus;
      editedSuggestion?: string;
      decisionNote?: string;
      decidedAt?: string;
      appliedAt?: string;
      rollbackJson?: string;
      now: string;
    },
  ): WorkbenchReview {
    this.owner.ensureOpen();
    const sets = ['status = ?', 'updated_at = ?'];
    const params: Array<string | number> = [patch.status, patch.now];
    if (patch.editedSuggestion !== undefined) {
      sets.push('edited_suggestion = ?');
      params.push(patch.editedSuggestion);
    }
    if (patch.decisionNote !== undefined) {
      sets.push('decision_note = ?');
      params.push(patch.decisionNote);
    }
    if (patch.decidedAt !== undefined) {
      sets.push('decided_at = ?');
      params.push(patch.decidedAt);
    }
    if (patch.appliedAt !== undefined) {
      sets.push('applied_at = ?');
      params.push(patch.appliedAt);
    }
    if (patch.rollbackJson !== undefined) {
      sets.push('rollback_json = ?');
      params.push(patch.rollbackJson);
    }
    params.push(reviewId);
    this.db.prepare(`UPDATE reviews SET ${sets.join(', ')} WHERE review_id = ?`).run(...params);
    return this.getReviewById(reviewId)!;
  }

  getDreamRun(runId: string): DreamRunRecord | null {
    this.owner.ensureOpen();
    const row = this.db
      .prepare(
        `SELECT run_id, attempt, actor, status, summary, error_message, source_versions_json,
                processed_count, skipped_count, failed_count, artifact_count, proposal_count,
                started_at, finished_at, created_at
         FROM dream_runs WHERE run_id = ?`,
      )
      .get(runId) as
      | {
          run_id: string;
          attempt: number;
          actor: string;
          status: DreamRunStatus;
          summary: string;
          error_message: string;
          source_versions_json: string;
          processed_count: number;
          skipped_count: number;
          failed_count: number;
          artifact_count: number;
          proposal_count: number;
          started_at: string;
          finished_at: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      runId: row.run_id,
      attempt: row.attempt,
      actor: row.actor,
      status: row.status,
      summary: row.summary,
      errorMessage: row.error_message,
      sourceVersions: JSON.parse(row.source_versions_json || '{}'),
      processedCount: row.processed_count,
      skippedCount: row.skipped_count,
      failedCount: row.failed_count,
      artifactCount: row.artifact_count,
      proposalCount: row.proposal_count,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      createdAt: row.created_at,
    };
  }

  listDreamRuns(limit = 40): DreamRunRecord[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT run_id, attempt, actor, status, summary, error_message, source_versions_json,
                processed_count, skipped_count, failed_count, artifact_count, proposal_count,
                started_at, finished_at, created_at
         FROM dream_runs
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      run_id: string;
      attempt: number;
      actor: string;
      status: DreamRunStatus;
      summary: string;
      error_message: string;
      source_versions_json: string;
      processed_count: number;
      skipped_count: number;
      failed_count: number;
      artifact_count: number;
      proposal_count: number;
      started_at: string;
      finished_at: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      runId: row.run_id,
      attempt: row.attempt,
      actor: row.actor,
      status: row.status,
      summary: row.summary,
      errorMessage: row.error_message,
      sourceVersions: JSON.parse(row.source_versions_json || '{}'),
      processedCount: row.processed_count,
      skippedCount: row.skipped_count,
      failedCount: row.failed_count,
      artifactCount: row.artifact_count,
      proposalCount: row.proposal_count,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      createdAt: row.created_at,
    }));
  }

  upsertDreamRun(run: DreamRunRecord): void {
    this.owner.ensureOpen();
    this.db
      .prepare(
        `INSERT INTO dream_runs(
           run_id, attempt, actor, status, summary, error_message, source_versions_json,
           processed_count, skipped_count, failed_count, artifact_count, proposal_count,
           started_at, finished_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           attempt = excluded.attempt,
           actor = excluded.actor,
           status = excluded.status,
           summary = excluded.summary,
           error_message = excluded.error_message,
           source_versions_json = excluded.source_versions_json,
           processed_count = excluded.processed_count,
           skipped_count = excluded.skipped_count,
           failed_count = excluded.failed_count,
           artifact_count = excluded.artifact_count,
           proposal_count = excluded.proposal_count,
           finished_at = excluded.finished_at`,
      )
      .run(
        run.runId,
        run.attempt,
        run.actor,
        run.status,
        run.summary,
        run.errorMessage,
        JSON.stringify(run.sourceVersions ?? {}),
        run.processedCount,
        run.skippedCount,
        run.failedCount,
        run.artifactCount,
        run.proposalCount,
        run.startedAt,
        run.finishedAt,
        run.createdAt,
      );
  }

  upsertArtifact(input: {
    artifactId: string;
    title: string;
    subtitle: string;
    iconName: string;
    toneCode: ToneCode;
    targetDocId: string;
    runId: string;
    relPath: string;
    sourceIds: string[];
    isAgentGenerated: boolean;
    now: string;
  }): boolean {
    this.owner.ensureOpen();
    const existing = this.db
      .prepare('SELECT 1 FROM artifacts WHERE artifact_id = ?')
      .get(input.artifactId);
    if (existing) {
      this.db
        .prepare(
          `UPDATE artifacts SET
             title = ?, subtitle = ?, icon_name = ?, tone_code = ?, target_doc_id = ?,
             run_id = ?, rel_path = ?, source_ids_json = ?, is_agent_generated = ?
           WHERE artifact_id = ?`,
        )
        .run(
          input.title,
          input.subtitle,
          input.iconName,
          input.toneCode,
          input.targetDocId,
          input.runId,
          input.relPath,
          JSON.stringify(input.sourceIds),
          input.isAgentGenerated ? 1 : 0,
          input.artifactId,
        );
      return false;
    }
    const maxSort = (
      this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM artifacts').get() as { m: number }
    ).m;
    this.db
      .prepare(
        `INSERT INTO artifacts(
           artifact_id, title, subtitle, icon_name, tone_code, target_doc_id, sort_order,
           run_id, source_ids_json, rel_path, is_agent_generated, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.artifactId,
        input.title,
        input.subtitle,
        input.iconName,
        input.toneCode,
        input.targetDocId,
        maxSort + 10,
        input.runId,
        JSON.stringify(input.sourceIds),
        input.relPath,
        input.isAgentGenerated ? 1 : 0,
        input.now,
      );
    return true;
  }

  listArtifacts(): WorkbenchArtifact[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT artifact_id, title, subtitle, icon_name, tone_code, target_doc_id,
                run_id, rel_path, source_ids_json, is_agent_generated, created_at
         FROM artifacts
         WHERE NOT EXISTS (SELECT 1 FROM assets a WHERE a.asset_id = artifacts.target_doc_id AND a.is_missing = 1)
         ORDER BY COALESCE(NULLIF(created_at, ''), '0') DESC, sort_order ASC`,
      )
      .all() as Array<{
      artifact_id: string;
      title: string;
      subtitle: string;
      icon_name: string;
      tone_code: ToneCode;
      target_doc_id: string;
      run_id: string;
      rel_path: string;
      source_ids_json: string;
      is_agent_generated: number;
      created_at: string;
    }>;
    return rows.map((a) => ({
      artifactId: a.artifact_id,
      title: a.title,
      subtitle: a.subtitle,
      iconName: a.icon_name,
      toneCode: a.tone_code,
      targetDocId: a.target_doc_id,
      runId: a.run_id || undefined,
      relPath: a.rel_path || undefined,
      sourceIds: JSON.parse(a.source_ids_json || '[]'),
      isAgentGenerated: a.is_agent_generated === 1,
      createdAt: a.created_at || undefined,
    }));
  }

  listAgentGeneratedRelPaths(): Set<string> {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare("SELECT rel_path, target_doc_id FROM artifacts WHERE is_agent_generated = 1")
      .all() as Array<{ rel_path: string; target_doc_id: string }>;
    const set = new Set<string>();
    for (const r of rows) {
      if (r.rel_path) set.add(r.rel_path.replaceAll('\\', '/'));
      if (r.target_doc_id) set.add(`id:${r.target_doc_id}`);
    }
    return set;
  }

  upsertProcessedSource(rec: ProcessedSourceRecord): void {
    this.owner.ensureOpen();
    this.db
      .prepare(
        `INSERT INTO dream_processed_sources(
           source_id, skill_name, rule_version, source_version, run_id, status, error_message, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id, skill_name, rule_version) DO UPDATE SET
           source_version = excluded.source_version,
           run_id = excluded.run_id,
           status = excluded.status,
           error_message = excluded.error_message,
           updated_at = excluded.updated_at`,
      )
      .run(
        rec.sourceId,
        rec.skillName,
        rec.ruleVersion,
        rec.sourceVersion,
        rec.runId,
        rec.status,
        rec.errorMessage,
        rec.updatedAt,
      );
  }

  listProcessedSources(skillName: string, ruleVersion: string): Map<string, ProcessedSourceRecord> {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT source_id, skill_name, rule_version, source_version, run_id, status, error_message, updated_at
         FROM dream_processed_sources
         WHERE skill_name = ? AND rule_version = ?`,
      )
      .all(skillName, ruleVersion) as Array<{
      source_id: string;
      skill_name: string;
      rule_version: string;
      source_version: string;
      run_id: string;
      status: 'succeeded' | 'failed';
      error_message: string;
      updated_at: string;
    }>;
    const map = new Map<string, ProcessedSourceRecord>();
    for (const r of rows) {
      map.set(r.source_id, {
        sourceId: r.source_id,
        skillName: r.skill_name,
        ruleVersion: r.rule_version,
        sourceVersion: r.source_version,
        runId: r.run_id,
        status: r.status,
        errorMessage: r.error_message,
        updatedAt: r.updated_at,
      });
    }
    return map;
  }

  upsertPromptCard(input: {
    questionId: string;
    runId: string;
    text: string;
    contextHint: string;
    now: string;
  }): boolean {
    this.owner.ensureOpen();
    const existing = this.db
      .prepare('SELECT 1 FROM dream_prompt_cards WHERE question_id = ?')
      .get(input.questionId);
    if (existing) return false;
    this.db
      .prepare(
        `INSERT INTO dream_prompt_cards(question_id, run_id, text, context_hint, answer_text, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', 'open', ?, ?)`,
      )
      .run(input.questionId, input.runId, input.text, input.contextHint, input.now, input.now);
    return true;
  }

  listPromptCards(): DreamPromptCard[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT question_id, run_id, text, context_hint, answer_text, status, created_at, updated_at
         FROM dream_prompt_cards
         ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, created_at DESC`,
      )
      .all() as Array<{
      question_id: string;
      run_id: string;
      text: string;
      context_hint: string;
      answer_text: string;
      status: 'open' | 'answered' | 'dismissed';
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      questionId: r.question_id,
      runId: r.run_id,
      text: r.text,
      contextHint: r.context_hint,
      answerText: r.answer_text,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  answerPromptCard(questionId: string, answerText: string, dismiss = false): DreamPromptCard | null {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    const status = dismiss ? 'dismissed' : 'answered';
    const res = this.db
      .prepare('UPDATE dream_prompt_cards SET answer_text = ?, status = ?, updated_at = ? WHERE question_id = ?')
      .run(answerText.trim(), status, now, questionId);
    if (Number(res.changes) === 0) return null;
    this.owner.appendActivity({
      actor: 'user',
      action: dismiss ? 'prompt_card_dismissed' : 'prompt_card_answered',
      targetId: questionId,
    });
    return this.listPromptCards().find((c) => c.questionId === questionId) ?? null;
  }

  upsertCaptureDigest(input: {
    digestId: string;
    captureAssetId: string;
    targetDocPath: string;
    summary: string;
    diffSummary: string;
    reviewId: string;
    now: string;
    allowRevisedDigest?: boolean;
  }): boolean {
    this.owner.ensureOpen();
    const existing = this.db
      .prepare('SELECT status, diff_summary FROM capture_digests WHERE digest_id = ?')
      .get(input.digestId);
    if (existing) {
      if (!input.allowRevisedDigest || existing.status !== 'dismissed' ||
        !input.diffSummary || existing.diff_summary === input.diffSummary) return false;
      this.db.prepare(
        `UPDATE capture_digests SET summary = ?, diff_summary = ?, status = 'pending_review', updated_at = ?
         WHERE digest_id = ?`,
      ).run(input.summary, input.diffSummary, input.now, input.digestId);
      return true;
    }
    this.db
      .prepare(
        `INSERT INTO capture_digests(digest_id, capture_asset_id, target_doc_path, summary, diff_summary, review_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending_review', ?, ?)`,
      )
      .run(
        input.digestId,
        input.captureAssetId,
        input.targetDocPath,
        input.summary,
        input.diffSummary,
        input.reviewId,
        input.now,
        input.now,
      );
    return true;
  }

  listCaptureDigests(): CaptureDigestRecord[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT digest_id, capture_asset_id, target_doc_path, summary, diff_summary, review_id, status, created_at, updated_at
         FROM capture_digests ORDER BY created_at DESC`,
      )
      .all() as Array<{
      digest_id: string;
      capture_asset_id: string;
      target_doc_path: string;
      summary: string;
      diff_summary: string;
      review_id: string;
      status: 'pending_review' | 'digested' | 'dismissed';
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      digestId: r.digest_id,
      captureAssetId: r.capture_asset_id,
      targetDocPath: r.target_doc_path,
      summary: r.summary,
      diffSummary: r.diff_summary,
      reviewId: r.review_id,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  updateCaptureDigestByReviewId(reviewId: string, status: 'pending_review' | 'digested' | 'dismissed', now: string): void {
    if (!reviewId) return;
    this.owner.ensureOpen();
    this.db
      .prepare('UPDATE capture_digests SET status = ?, updated_at = ? WHERE review_id = ?')
      .run(status, now, reviewId);
  }

  updateCaptureDigestStatus(
    digestId: string,
    status: 'pending_review' | 'digested' | 'dismissed',
  ): CaptureDigestRecord | null {
    this.owner.ensureOpen();
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE capture_digests SET status = ?, updated_at = ? WHERE digest_id = ?')
      .run(status, now, digestId);
    if (Number(res.changes) === 0) return null;
    this.owner.appendActivity({
      actor: 'user',
      action: `capture_digest_${status}`,
      targetId: digestId,
    });
    return this.listCaptureDigests().find((d) => d.digestId === digestId) ?? null;
  }

  listRecentActivity(limit = 50): ActivityLogRecord[] {
    this.owner.ensureOpen();
    const rows = this.db
      .prepare(
        `SELECT event_id, actor, action, target_id, payload_json, created_at
         FROM activity_log
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      event_id: string;
      actor: string;
      action: string;
      target_id: string | null;
      payload_json: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      eventId: r.event_id,
      actor: r.actor,
      action: r.action,
      targetId: r.target_id ?? '',
      payload: r.payload_json ? (JSON.parse(r.payload_json) as Record<string, unknown>) : null,
      createdAt: r.created_at,
    }));
  }
}
