import { randomUUID } from 'node:crypto';
import type { CommandContext } from '../../../contracts';
import {
  projectDocumentFolder,
  VERIFICATION_OUTCOMES,
  type ProjectVerification,
  type ProjectVerificationCommand,
  type ProjectVerificationView,
  type VerificationDocument,
  type VerificationReviewReason,
} from '../../../contracts/project-verification';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { getReadingAttempt } from '../reader/reading-review';

function verificationKey(projectPath: unknown): string {
  if (typeof projectPath !== 'string' || projectPath.split('/').length !== 2 ||
    projectDocumentFolder({ semanticRole: 'projects', isInbox: false, relPath: projectPath + '/record.md' }) !== projectPath) {
    throw new StorageError('INVALID_PROJECT', '请选择知识库中的项目目录。');
  }
  return 'project_verifications:' + projectPath;
}

export function listProjectVerifications(db: DataDb, projectPath: string): ProjectVerificationView[] {
  const records = db.getSetting<ProjectVerification[]>(verificationKey(projectPath)) ?? [];
  return records.map(record => {
    const reviewReasons: VerificationReviewReason[] = [];
    const last = record.attempts.at(-1);
    const source = currentReference(db, record.source.assetId, projectPath);
    const sourceIssue = referenceIssue(last?.sourceAtAttempt ?? record.source, source);
    const evidence = last?.evidenceDocument
      ? currentReference(db, last.evidenceDocument.assetId, projectPath) : null;
    if (sourceIssue) reviewReasons.push(sourceIssue === 'changed' ? 'source_changed' : 'source_missing');
    if (last?.evidenceDocument) {
      const evidenceIssue = referenceIssue(last.evidenceDocument, evidence);
      if (evidenceIssue) reviewReasons.push(evidenceIssue === 'changed' ? 'evidence_changed' : 'evidence_missing');
    }
    return { ...record, reviewReasons, currentSourcePath: source?.relPath, currentEvidencePath: evidence?.relPath };
  });
}

function requiredText(value: unknown, max: number, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) {
    throw new StorageError('INVALID_VERIFICATION', `${field}须填写，最多 ${max} 字。`);
  }
  return text;
}

function currentReference(db: DataDb, id: unknown, projectPath: string): VerificationDocument | null {
  const doc = typeof id === 'string' && id ? db.getDocPreviewMeta(id) : null;
  if (!doc || projectDocumentFolder(doc) !== projectPath) return null;
  return { assetId: doc.assetId, relPath: doc.relPath, title: doc.title, fingerprint: doc.fingerprint || undefined };
}

function requiredReference(db: DataDb, id: unknown, projectPath: string): VerificationDocument {
  const doc = currentReference(db, id, projectPath);
  if (!doc) throw new StorageError('INVALID_VERIFICATION_SOURCE', '请选择当前项目内可用的文档。');
  return doc;
}

function referenceIssue(previous: VerificationDocument, current: VerificationDocument | null): 'changed' | 'missing' | null {
  if (!current) return 'missing';
  return previous.fingerprint && current.fingerprint && previous.fingerprint !== current.fingerprint ? 'changed' : null;
}

export function updateProjectVerification(db: DataDb, context: CommandContext, command: ProjectVerificationCommand): string {
  if (db.getMode() !== 'real') throw new StorageError('NOT_REAL_WORKSPACE', '请在正式知识库中登记项目验证。');
  if (!command || !['create', 'record', 'reopen'].includes(command.action)) {
    throw new StorageError('INVALID_VERIFICATION', '无效的验证操作。');
  }
  const key = verificationKey(command.projectPath);
  return db.execute(context, 'project-verification:' + command.action, command, () => {
    const records = db.getSetting<ProjectVerification[]>(key) ?? [];
    const now = new Date().toISOString();
    let entry: ProjectVerification;
    if (command.action === 'create') {
      const claim = requiredText(command.claim, 240, '待验证结论');
      const criterion = requiredText(command.criterion, 1500, '验证方法与通过条件');
      const source = requiredReference(db, command.sourceId, command.projectPath);
      const reading = command.readingReview;
      if (reading) {
        const attempt = getReadingAttempt(db, reading.reviewId, reading.attemptId);
        if (attempt?.source.kind !== 'document' || attempt.source.assetId !== source.assetId) {
          throw new StorageError('INVALID_VERIFICATION_SOURCE', '回顾记录和当前验证来源不匹配。');
        }
      }
      const existing = records.find(row => row.source.assetId === source.assetId &&
        row.claim === claim && row.criterion === criterion);
      if (existing) {
        if (!reading || existing.readingReviews?.some(link => link.reviewId === reading.reviewId &&
          link.attemptId === reading.attemptId)) return existing.id;
        entry = existing;
        entry.readingReviews = [...(entry.readingReviews ?? []), reading];
        entry.version++;
        entry.updatedAt = now;
      } else {
        entry = { id: randomUUID(), source, claim, criterion, status: 'pending', version: 1,
          createdAt: now, updatedAt: now, attempts: [], readingReviews: reading ? [reading] : undefined };
        records.unshift(entry);
      }
    } else {
      const record = records.find(row => row.id === command.id);
      if (!record || record.version !== command.version) {
        throw new StorageError('STALE_VERIFICATION', '验证记录已变化，请刷新后核对。');
      }
      entry = record;
      if (command.action === 'record') {
        if (entry.status !== 'pending' || !VERIFICATION_OUTCOMES.includes(command.outcome)) {
          throw new StorageError('INVALID_VERIFICATION', '请为待验证的事项填写有效结论。');
        }
        const observation = requiredText(command.observation, 1500, '实际结果');
        const evidence = command.evidenceDocId && typeof command.evidence === 'string' && !command.evidence.trim()
          ? '' : requiredText(command.evidence, 1000, '证据');
        const evidenceDocument = command.evidenceDocId ? requiredReference(db, command.evidenceDocId, command.projectPath) : null;
        const sourceAtAttempt = currentReference(db, entry.source.assetId, command.projectPath);
        entry.attempts.push({ outcome: command.outcome, observation, evidence, evidenceDocument, sourceAtAttempt, recordedAt: now });
        entry.status = command.outcome;
      } else {
        if (entry.status === 'pending') return entry.id;
        entry.status = 'pending';
      }
      entry.updatedAt = now;
      entry.version = record.version + 1;
    }
    db.setSetting(key, records);
    db.appendActivity({ actor: 'user', action: 'project_verification_' + command.action, targetId: entry.id });
    return entry.id;
  });
}
