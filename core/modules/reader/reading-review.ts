import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { CommandContext } from '../../../contracts';
import { favoriteUrl } from '../../../contracts/favorites';
import type {
  ReadingReview, ReadingReviewAttempt, ReadingReviewCommand, ReadingReviewFeedback,
  ReadingReviewSource, ReadingReviewTarget, ReadingReviewView,
} from '../../../contracts/reading-review';
import { readingReviewDueDate } from '../../../contracts/reading-review';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { resolveVaultFilePath } from '../../vault/path';
import { localDay } from '../../util/local-day';

const QUEUE = 'reading_reviews';
const SOURCE_PREFIX = 'reading_review_text:';
const SNAPSHOT_LIMIT = 256 * 1024;

function validText(value: unknown, max: number, field: string, required = false): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || text.length > max || (required && !text)) {
    throw new StorageError('INVALID_READING_REVIEW', `${field}输入无效，最多 ${max} 字。`);
  }
  return text;
}

function documentMeta(db: DataDb, id: string) {
  const doc = typeof id === 'string' && id ? db.getDocPreviewMeta(id) : null;
  if (!doc || doc.isInbox || doc.relPath.split(/[\\/]+/).some(part =>
    part.startsWith('.') || ['私密', 'private'].includes(part.toLowerCase()))) return null;
  return doc;
}

function sourceForTarget(db: DataDb, target: ReadingReviewTarget): ReadingReviewSource {
  if (target?.kind === 'document') {
    const doc = documentMeta(db, target.assetId);
    if (doc) return { kind: 'document', assetId: doc.assetId, title: doc.title, relPath: doc.relPath };
  } else if (target?.kind === 'url') {
    try {
      const url = favoriteUrl(validText(target.url, 4096, '网址', true));
      return { kind: 'url', url, title: validText(target.title, 240, '标题', true) };
    } catch {
      throw new StorageError('INVALID_READING_SOURCE', '请输入有效且不带登录凭据的网址和标题。');
    }
  }
  throw new StorageError('INVALID_READING_SOURCE', '请选择当前知识库可回顾的文档。');
}

function sourceIdentity(source: ReadingReviewSource): string {
  return source.kind === 'document' ? 'asset:' + source.assetId : 'url:' + source.url;
}

export function listReadingReviews(db: DataDb): ReadingReviewView[] {
  const items = db.getSetting<ReadingReview[]>(QUEUE) ?? [];
  return items.map(item => {
    const doc = item.source.kind === 'document' ? documentMeta(db, item.source.assetId) : null;
    const version = item.attempts.at(-1)?.sourceVersion;
    return {
      ...item,
      source: doc ? { kind: 'document', assetId: doc.assetId, title: doc.title, relPath: doc.relPath } : item.source,
      sourceAvailable: item.source.kind === 'url' || !!doc,
      sourceChanged: Boolean(version && doc?.fingerprint && version !== doc.fingerprint),
    };
  });
}

function captureVersion(db: DataDb, vaultPath: string, source: ReadingReviewSource) {
  if (source.kind === 'url') return { source };
  const doc = documentMeta(db, source.assetId);
  if (!doc) throw new StorageError('READING_SOURCE_MISSING', '原文暂不可用，已保留输入。');
  const current = { kind: 'document' as const, assetId: doc.assetId, title: doc.title, relPath: doc.relPath };
  const file = resolveVaultFilePath(vaultPath, doc.relPath);
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new StorageError('INVALID_READING_SOURCE', '回顾原文必须是普通文件。');
  if (!['md', 'txt'].includes(doc.fileTypeCode) || stat.size > SNAPSHOT_LIMIT) {
    return { source: current, sourceVersion: doc.fingerprint || undefined };
  }
  const fd = fs.openSync(file, 'r');
  let text: string;
  try {
    const buffer = Buffer.alloc(SNAPSHOT_LIMIT + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (!count) break;
      bytes += count;
    }
    const after = fs.fstatSync(fd);
    if (bytes > SNAPSHOT_LIMIT || bytes !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new StorageError('READING_SOURCE_CHANGED', '原文正在变化，已保留输入，请稍后再保存。');
    }
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytes));
    } catch {
      return { source: current, sourceVersion: doc.fingerprint || undefined };
    }
  } finally {
    fs.closeSync(fd);
  }
  const snapshotVersion = createHash('sha256').update(text).digest('hex');
  const key = SOURCE_PREFIX + snapshotVersion;
  if (db.getSetting<string>(key) === null) db.setSetting(key, text);
  return { source: current, sourceVersion: snapshotVersion, snapshotVersion };
}

export function getReadingAttempt(db: DataDb, id: string, attemptId: string): ReadingReviewAttempt | undefined {
  const item = (db.getSetting<ReadingReview[]>(QUEUE) ?? []).find(row => row.id === id);
  return item?.attempts.find(row => row.id === attemptId);
}

export function readingReviewSnapshot(db: DataDb, id: string, attemptId: string): string {
  const attempt = getReadingAttempt(db, id, attemptId);
  const hash = attempt?.snapshotVersion;
  if (!hash) throw new StorageError('READING_SNAPSHOT_MISSING', '此回顾没有可读取的文本快照。');
  const text = db.getSetting<string>(SOURCE_PREFIX + hash);
  if (text === null) throw new StorageError('READING_SNAPSHOT_MISSING', '文本快照暂不可用。');
  return text;
}

function checkedFeedback(input: ReadingReviewFeedback): ReadingReviewFeedback {
  const fields: (keyof ReadingReviewFeedback)[] = ['evidence', 'additions', 'corrections', 'omissions', 'suggestion'];
  const feedback = Object.fromEntries(fields.map(key => [key, validText(input?.[key], 1500, '回顾反馈')])) as unknown as ReadingReviewFeedback;
  if (!fields.some(key => feedback[key])) throw new StorageError('INVALID_READING_REVIEW', '至少记录一项对照反馈。');
  return feedback;
}

function nextReviewDate(value: unknown): string {
  const text = validText(value, 10, '下次回顾日期');
  if (!text) return text;
  const parsed = new Date(text + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== text) {
    throw new StorageError('INVALID_READING_REVIEW', '下次回顾日期无效。');
  }
  return text;
}

export function updateReadingReview(db: DataDb, vaultPath: string, ctx: CommandContext, input: ReadingReviewCommand): string {
  if (db.getMode() !== 'real') throw new StorageError('NOT_REAL_WORKSPACE', '请在正式知识库中回顾。');
  if (!input || !['enqueue', 'answer', 'feedback', 'skip', 'resume', 'defer'].includes(input.action)) {
    throw new StorageError('INVALID_READING_REVIEW', '回顾操作无效。');
  }
  return db.execute(ctx, 'reading-review:' + input.action, input, () => {
    const items = db.getSetting<ReadingReview[]>(QUEUE) ?? [];
    const now = new Date().toISOString();
    let item: ReadingReview;
    if (input.action === 'enqueue') {
      const source = sourceForTarget(db, input.target);
      const existing = items.find(row => sourceIdentity(row.source) === sourceIdentity(source));
      if (existing) return existing.id;
      item = { id: randomUUID(), source, version: 1, status: 'pending', attempts: [] };
      items.unshift(item);
    } else {
      const existing = items.find(row => row.id === input.id);
      if (!existing || existing.version !== input.version) {
        throw new StorageError('STALE_READING_REVIEW', '回顾记录已有更新，请刷新后重试。');
      }
      item = existing;
      const latest = item.attempts.at(-1);
      if (input.action === 'answer') {
        if (item.status !== 'pending' && item.status !== 'reviewed') {
          throw new StorageError('INVALID_READING_REVIEW', '请先处理本轮反馈或恢复回顾。');
        }
        const answer = validText(input.answer, 8000, '本人理解', true);
        const claim = validText(input.claim, 240, '待验证判断');
        const attempt: ReadingReviewAttempt = { id: randomUUID(), answer, claim, answeredAt: now,
          ...captureVersion(db, vaultPath, item.source) };
        item.attempts.push(attempt);
        item.status = 'feedback';
      } else if (input.action === 'feedback') {
        if (item.status !== 'feedback' || !latest || latest.feedback) {
          throw new StorageError('INVALID_READING_REVIEW', '请先保存本轮理解。');
        }
        latest.feedback = checkedFeedback(input.feedback);
        latest.nextDate = nextReviewDate(input.nextDate);
        latest.reviewedAt = now;
        item.status = 'reviewed';
        delete item.deferredUntil;
      } else if (input.action === 'defer') {
        const due = readingReviewDueDate(item);
        if (item.status !== 'reviewed' || !due) throw new StorageError('INVALID_READING_REVIEW', '请先设置下次回顾日期。');
        const today = localDay(new Date(now));
        const next = new Date((due > today ? due : today) + 'T12:00:00');
        next.setDate(next.getDate() + 1);
        item.deferredUntil = nextReviewDate(localDay(next));
      } else if (input.action === 'skip') {
        if (item.status === 'skipped') return item.id;
        item.status = 'skipped';
      } else {
        if (item.status !== 'skipped') return item.id;
        item.status = latest ? (latest.feedback ? 'reviewed' : 'feedback') : 'pending';
      }
      item.version++;
    }
    db.setSetting(QUEUE, items);
    db.appendActivity({ actor: 'user', action: 'reading_review_' + input.action, targetId: item.id });
    return item.id;
  });
}

const REMINDERS = 'reading_review_reminders';
interface ReminderPreference { enabled: boolean; lastSentDay?: string }

export function readingRemindersEnabled(db: DataDb): boolean {
  return !!db.getSetting<ReminderPreference>(REMINDERS)?.enabled;
}

export function setReadingReminders(db: DataDb, enabled: boolean): boolean {
  if (db.getMode() !== 'real') throw new StorageError('NOT_REAL_WORKSPACE', '回顾提醒只支持正式知识库。');
  return db.transaction(() => {
    db.setSetting(REMINDERS, { ...db.getSetting<ReminderPreference>(REMINDERS), enabled });
    return enabled;
  });
}

export function claimReadingReminders(db: DataDb, now: Date): number {
  if (db.getMode() !== 'real' || now.getHours() < 9 || now.getHours() >= 18) return 0;
  const day = localDay(now);
  if (!readingRemindersEnabled(db)) return 0;
  const claimed = db.getSetting<ReminderPreference>(REMINDERS);
  if (claimed?.lastSentDay === day) return 0;
  return db.transaction(() => {
    const preference = db.getSetting<ReminderPreference>(REMINDERS);
    if (!preference?.enabled || preference.lastSentDay === day) return 0;
    const rows = db.getSetting<ReadingReview[]>(QUEUE) ?? [];
    const count = rows.filter(row => row.status === 'reviewed' && readingReviewDueDate(row) === day).length;
    if (count) db.setSetting(REMINDERS, { ...preference, lastSentDay: day });
    return count;
  });
}
