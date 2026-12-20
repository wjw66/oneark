import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CAPTURE_BATCH_SIZE, type DigestBatch, type DigestScheduleStatus } from '../../../contracts/digest-schedule';
import { isExcludedProjectName } from '../../../contracts/project-verification';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { resolveVaultFilePath } from '../../vault/path';
import { localDay } from '../../util/local-day';
import { parseAgentFrontmatter, recordFileFirstCaptureDigest } from './frontmatter-discovery';
import { syncOfflineMarkdownOutputs } from './project-refresh';
import { parseSourceOutcomes, prepareReceiptDirectory, saveSourceResult, sourceWaiting, type SourceOutcome } from './source-receipt';

const KEY = 'dream_digest_schedule';
const LEASE_MS = 30 * 60_000;
export const MAX_NOTE_BYTES = 256 * 1024;
const TASK = 'inbox';
const RULE = 'v1';
export interface InboxReceipt {
  outputs?: string[];
  outcomes?: SourceOutcome[];
}
interface Schedule {
  enabled: boolean;
  batch?: DigestBatch & { priorDigests?: Record<string, string>; outcomes?: Record<string, SourceOutcome> };
  retryChanged?: string[];
  lastCompleted?: { batchId: string; day: string; receiptHash?: string };
}

function read(db: DataDb): Schedule {
  return db.getSetting<Schedule>(KEY) ?? { enabled: false };
}

function view(schedule: Schedule, now: Date): DigestScheduleStatus {
  return {
    enabled: schedule.enabled,
    activeUntil: schedule.batch && Date.parse(schedule.batch.expiresAt) > +now ? schedule.batch.expiresAt : undefined,
    lastCompletedDay: schedule.lastCompleted?.day,
  };
}

export function digestScheduleStatus(db: DataDb, now = new Date()): DigestScheduleStatus {
  return view(read(db), now);
}

function requireReal(db: DataDb) {
  if (db.getMode() !== 'real') throw new StorageError('NOT_REAL_WORKSPACE', '定时归纳只支持正式知识库。');
}

export function setDigestSchedule(db: DataDb, enabled: boolean): DigestScheduleStatus {
  requireReal(db);
  return db.transaction(() => {
    const schedule = read(db);
    schedule.enabled = enabled;
    if (!enabled) delete schedule.batch;
    db.setSetting(KEY, schedule);
    return view(schedule, new Date());
  });
}

export function readDreamNote(vault: string, relPath: string): Buffer | undefined {
  try {
    const file = resolveVaultFilePath(vault, relPath);
    if (file !== path.join(fs.realpathSync(vault), relPath)) return;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_NOTE_BYTES) return;
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(stat.size + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const count = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null);
        if (!count) break;
        bytes += count;
      }
      if (bytes === stat.size && fs.fstatSync(fd).mtimeMs === stat.mtimeMs) {
        return buffer.subarray(0, bytes);
      }
    } finally { fs.closeSync(fd); }
  } catch {
    return undefined;
  }
}

function fingerprint(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function dreamSourceVersion(vault: string, relPath: string): string | undefined {
  const note = readDreamNote(vault, relPath);
  return note && fingerprint(note);
}

function businessRoots(db: DataDb) {
  return new Set(db.getContainersCache().filter(row => row.semanticRole === 'areas' || row.semanticRole === 'projects')
    .map(row => row.relPath));
}

function isDigestOutput(value: string, roots: Set<string>) {
  if (typeof value !== 'string' || !/\.md$/i.test(value) || /[:\\\x00-\x1f]/.test(value)) return false;
  const parts = value.split('/');
  return parts.length > 1 && roots.has(parts[0]) &&
    parts.every(part => part && part === part.trim() && !part.startsWith('.') && !isExcludedProjectName(part));
}

function digestVersions(db: DataDb, vault: string, received: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const versions = new Map<string, string[]>();
  const outputs = new Map(db.listDiskAssets().filter(asset => !asset.isMissing)
    .map(asset => [asset.relPath, asset.fingerprint]));
  const roots = businessRoots(db);
  for (const row of db.dream.listCaptureDigests()) {
    if (row.status === 'dismissed') continue;
    const version = received.get(row.targetDocPath) ?? outputs.get(row.targetDocPath) ??
      (isDigestOutput(row.targetDocPath, roots) ? dreamSourceVersion(vault, row.targetDocPath) : undefined);
    if (!version) continue;
    const list = versions.get(row.captureAssetId) ?? [];
    list.push(row.digestId + ':' + version);
    versions.set(row.captureAssetId, list);
  }
  return new Map([...versions].map(([id, stamps]) => [id, stamps.sort().join(',')]));
}

function registerDigestOutputs(db: DataDb, vault: string, batch: DigestBatch, values: string[], now: string) {
  const roots = businessRoots(db);
  const root = fs.realpathSync(vault);
  const referenceIds = new Map(batch.sources.map(source => [source.path, source.assetId]));
  if (values.length > CAPTURE_BATCH_SIZE) throw new StorageError('INVALID_DIGEST_OUTPUT', '回执产物数量超过本批上限。');
  const versions = new Map<string, string>();
  for (const output of new Set(values)) {
    if (!isDigestOutput(output, roots) || resolveVaultFilePath(root, output) !== path.join(root, output)) {
      throw new StorageError('INVALID_DIGEST_OUTPUT', '产物必须在本库已索引的项目或领域目录中。');
    }
    const note = readDreamNote(vault, output);
    const body = note?.toString('utf8') ?? '';
    const meta = parseAgentFrontmatter(body);
    const content = body.replace(/^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
    if (!note || !meta?.diffSummary || !content || !meta.digestedFrom.length ||
      meta.digestedFrom.some(ref => !referenceIds.has(ref))) {
      throw new StorageError('INVALID_DIGEST_OUTPUT', '回执 Markdown 需有正文、变化摘要和本批原件路径。');
    }
    for (const ref of new Set(meta.digestedFrom)) {
      recordFileFirstCaptureDigest(db, referenceIds.get(ref)!, output, path.basename(output, '.md'), meta, now);
    }
    versions.set(output, fingerprint(note));
  }
  return versions;
}

function keepChanged(schedule: Schedule, vault: string): Set<string> {
  const retry = new Set(schedule.retryChanged ?? []);
  for (const row of schedule.batch?.sources ?? []) {
    if (dreamSourceVersion(vault, row.path) !== row.version) retry.add(row.assetId);
  }
  return retry;
}

export function claimDigestBatch(db: DataDb, vault: string, now = new Date()) {
  requireReal(db);
  return db.transaction(() => {
    const schedule = read(db);
    const status = view(schedule, now);
    if (!schedule.enabled) return { state: 'paused' } as const;
    if (status.activeUntil) return { state: 'busy', activeUntil: status.activeUntil } as const;
    if (schedule.lastCompleted?.day === localDay(now)) return { state: 'already-completed' } as const;
    const linked = digestVersions(db, vault);
    const retry = keepChanged(schedule, vault);
    const processed = db.dream.listProcessedSources(TASK, RULE);
    const docs = db.listAllActiveAssets().filter(asset =>
      asset.isInbox && /^\.ark\/inbox\/[^/]+\.md$/i.test(asset.relPath),
    ).sort((left, right) => Number(processed.get(left.assetId)?.status === 'failed') -
      Number(processed.get(right.assetId)?.status === 'failed') ||
      left.mtimeMs - right.mtimeMs || left.relPath.localeCompare(right.relPath));
    const sources: DigestBatch['sources'] = [];
    for (const doc of docs) {
      const previous = processed.get(doc.assetId);
      if (!previous && linked.has(doc.assetId) && !retry.has(doc.assetId)) continue;
      const version = dreamSourceVersion(vault, doc.relPath);
      if (!version || sourceWaiting(previous, version, now)) continue;
      if (!retry.has(doc.assetId) && previous?.sourceVersion === version && previous.status === 'succeeded' &&
        (previous.errorMessage || linked.has(doc.assetId))) continue;
      sources.push({ assetId: doc.assetId, path: doc.relPath, version });
      if (sources.length === CAPTURE_BATCH_SIZE) break;
    }
    if (!sources.length) return { state: 'empty' } as const;
    prepareReceiptDirectory(vault);
    const batchId = randomUUID();
    const batch = { batchId, expiresAt: new Date(+now + LEASE_MS).toISOString(), sources,
      receiptPath: '.ark/dream-receipts/' + batchId + '.json' };
    const priorDigests = Object.fromEntries(sources.filter(row => linked.has(row.assetId))
      .map(row => [row.assetId, linked.get(row.assetId)]));
    db.setSetting(KEY, { ...schedule, retryChanged: [...retry], batch: { ...batch, priorDigests } });
    return { state: 'claimed', batch } as const;
  });
}

export function finishDigestBatch(db: DataDb, vault: string, batchId: string, release = false,
  now = new Date(), outputPaths: string[] = [], receipt?: InboxReceipt) {
  requireReal(db);
  return db.transaction(() => {
    const schedule = read(db);
    const receiptHash = receipt === undefined ? undefined : fingerprint(Buffer.from(JSON.stringify(receipt)));
    if (!release && schedule.lastCompleted?.batchId === batchId) {
      if (receiptHash && receiptHash !== schedule.lastCompleted.receiptHash) {
        throw new StorageError('DREAM_RECEIPT_CONFLICT', '此批次已确认另一份回执。');
      }
      return { state: 'completed' } as const;
    }
    const batch = schedule.batch;
    if (!schedule.enabled || !batch || batch.batchId !== batchId || Date.parse(batch.expiresAt) <= +now) {
      throw new StorageError('STALE_DIGEST_BATCH', '此轮领取已失效，请重新领取待归纳资料。');
    }
    if (release) {
      schedule.retryChanged = [...keepChanged(schedule, vault)];
      delete schedule.batch;
      db.setSetting(KEY, schedule);
      return { state: 'released' } as const;
    }
    const changed = batch.sources.filter(row => dreamSourceVersion(vault, row.path) !== row.version);
    if (receipt !== undefined && (!receipt || Array.isArray(receipt) || typeof receipt !== 'object' ||
      (receipt.outputs !== undefined && !Array.isArray(receipt.outputs)))) {
      throw new StorageError('INVALID_DREAM_RECEIPT', '随手记回执需包含产物路径或逐条处理结果。');
    }
    const outcomes = parseSourceOutcomes(receipt?.outcomes, new Set(batch.sources.map(row => row.path)));
    const outputs = receipt?.outputs ?? outputPaths;
    const timestamp = now.toISOString();
    const received = !changed.length && outputs.length
      ? registerDigestOutputs(db, vault, batch, outputs, timestamp) : undefined;
    if (received?.size) {
      syncOfflineMarkdownOutputs(db, vault, received.keys(), timestamp);
    }
    const linked = digestVersions(db, vault, received);
    const processed = db.dream.listProcessedSources(TASK, RULE);
    let missing = 0;
    if (changed.length) {
      missing = batch.sources.filter(row => !linked.has(row.assetId) ||
        linked.get(row.assetId) === batch.priorDigests?.[row.assetId]).length;
      return { state: 'awaiting-evidence', changed: changed.length, missing } as const;
    }
    const recorded: SourceOutcome[] = [];
    for (const source of batch.sources) {
      const outcome = outcomes.get(source.path);
      const previous = processed.get(source.assetId);
      const linkedOutput = linked.has(source.assetId) && linked.get(source.assetId) !== batch.priorDigests?.[source.assetId];
      if (linkedOutput && (outcome || (previous?.runId === batchId && previous.errorMessage))) {
        throw new StorageError('INVALID_DREAM_RECEIPT', '同一份快记不能同时提交归纳产物和其他处理结果。');
      }
      if (outcome && previous?.runId === batchId) {
        const saved = batch.outcomes?.[source.assetId];
        if (saved?.state !== outcome.state || saved.reason !== outcome.reason) {
          throw new StorageError('DREAM_RECEIPT_CONFLICT', '本批已记录这份快记的处理结果，请保留原回执。');
        }
      }
      if (previous?.runId === batchId && (previous.errorMessage || linkedOutput)) continue;
      if (linkedOutput || outcome) {
        saveSourceResult(db, TASK, RULE, batchId, source, timestamp, outcome);
        if (outcome) {
          (batch.outcomes ??= {})[source.assetId] = outcome;
          recorded.push(outcome);
        }
      } else missing++;
    }
    if (recorded.length) db.appendActivity({ actor: 'agent', action: 'dream_inbox_outcomes', targetId: batchId,
      payload: { outcomes: recorded } });
    if (missing) {
      if (recorded.length) db.setSetting(KEY, schedule);
      return { state: 'awaiting-evidence', changed: 0, missing } as const;
    }
    delete schedule.batch;
    const completed = new Set(batch.sources.map(row => row.assetId));
    schedule.retryChanged = (schedule.retryChanged ?? []).filter(id => !completed.has(id));
    schedule.lastCompleted = { batchId, day: localDay(now), receiptHash };
    db.setSetting(KEY, schedule);
    return { state: 'completed' } as const;
  });
}
