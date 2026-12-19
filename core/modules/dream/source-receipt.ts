import fs from 'node:fs';
import path from 'node:path';
import type { DigestBatchSource } from '../../../contracts/digest-schedule';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import type { ProcessedSourceRecord } from '../../storage/dream-repository';

export interface SourceOutcome {
  path: string;
  state: 'no-value' | 'deferred' | 'retry';
  reason: string;
}

export function parseSourceOutcomes(input: unknown, paths: ReadonlySet<string>): Map<string, SourceOutcome> {
  const outcomes = new Map<string, SourceOutcome>();
  if (input === undefined) return outcomes;
  if (!Array.isArray(input) || input.length > paths.size) {
    throw new StorageError('INVALID_DREAM_RECEIPT', '请逐条回传本批来源的处理结果。');
  }
  for (const item of input) {
    if (!item || !paths.has(item.path) || outcomes.has(item.path) ||
      !['no-value', 'deferred', 'retry'].includes(item.state) ||
      typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 500) {
      throw new StorageError('INVALID_DREAM_RECEIPT', '来源结果需使用本批唯一的路径、有效状态和简短理由。');
    }
    outcomes.set(item.path, { path: item.path, state: item.state, reason: item.reason.trim() });
  }
  return outcomes;
}

export function sourceWaiting(previous: ProcessedSourceRecord | undefined, version: string, now: Date): boolean {
  return previous?.sourceVersion === version && previous.status === 'failed' &&
    +now < Date.parse(previous.updatedAt) + 86_400_000;
}

export function saveSourceResult(db: DataDb, task: string, rule: string, batchId: string,
  source: DigestBatchSource, now: string, outcome?: SourceOutcome): void {
  db.dream.upsertProcessedSource({
    sourceId: source.assetId, sourceVersion: source.version, skillName: task, ruleVersion: rule,
    runId: batchId, status: !outcome || outcome.state === 'no-value' ? 'succeeded' : 'failed',
    errorMessage: outcome?.reason ?? '', updatedAt: now,
  });
}

export function prepareReceiptDirectory(vault: string): void {
  const ark = path.join(fs.realpathSync(vault), '.ark');
  if (fs.realpathSync(ark) !== ark || !fs.lstatSync(ark).isDirectory()) {
    throw new StorageError('INVALID_DREAM_OUTPUT', 'Dream 只能写入当前工作区的回执目录。');
  }
  const receipts = path.join(ark, 'dream-receipts');
  fs.mkdirSync(receipts, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(receipts) !== receipts || !fs.lstatSync(receipts).isDirectory()) {
    throw new StorageError('INVALID_DREAM_OUTPUT', 'Dream 回执目录必须是当前库的普通目录。');
  }
}
