import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { projectDocumentFolder } from '../../../contracts/project-verification';
import { readingReviewDueDate } from '../../../contracts/reading-review';
import type { DigestBatchSource } from '../../../contracts/digest-schedule';
import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import { localDay } from '../../util/local-day';
import { resolveVaultFilePath } from '../../vault/path';
import { projectReviewSnapshot, projectWeekReview, reviewProjects } from '../goals/project-review';
import { listReadingReviews } from '../reader/reading-review';
import { listProjectVerifications } from '../verification/project-verification';
import { refreshDreamProject, syncOfflineMarkdownOutputs } from './project-refresh';
import { dreamSourceVersion, MAX_NOTE_BYTES, readDreamNote } from './digest-schedule';
import { parseAgentFrontmatter } from './frontmatter-discovery';
import { parseSourceOutcomes, prepareReceiptDirectory, saveSourceResult, sourceWaiting, type SourceOutcome } from './source-receipt';
import type { ProcessedSourceRecord } from '../../storage/dream-repository';

export const PROJECT_DREAM_TASKS = ['work-capture', 'weekly-review'] as const;
export type ProjectDreamTask = typeof PROJECT_DREAM_TASKS[number];
const RULE_VERSION = 'v2';
const LEASE_MS = 30 * 60_000;
const MAX_SOURCES = 8;
const INITIAL_LOOKBACK_MS = 7 * 86_400_000;

interface ProjectBatch {
  batchId: string;
  day: string;
  expiresAt: string;
  sources: DigestBatchSource[];
  outputPath: string;
  receiptPath: string;
  weeklyBasis?: string;
}

interface ProjectSchedule {
  directory: string;
  batch?: ProjectBatch;
  workSince?: number;
  completed?: { batchId: string; period?: string; basis?: string; path: string | null; receiptHash: string };
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const settingKey = (task: ProjectDreamTask, project: string) => 'dream-project:' + task + ':' + project;

function projectPath(value: string): string {
  if (!value || /[:\\\x00-\x1f]/.test(value) ||
    projectDocumentFolder({ semanticRole: 'projects', isInbox: false, relPath: value + '/sample.md' }) !== value) {
    throw new StorageError('INVALID_DREAM_PROJECT', '请选择知识库中一个明确的项目目录。');
  }
  return value;
}

function existingDirectory(vault: string, project: string, dir: string): string {
  if (projectPath(dir.split('/').slice(0, 2).join('/')) !== project ||
    /[:\\\x00-\x1f]/.test(dir) || dir.split('/').some(part => !part || part.startsWith('.')) ||
    projectDocumentFolder({ semanticRole: 'projects', isInbox: false, relPath: dir + '/sample.md' }) !== project) {
    throw new StorageError('INVALID_DREAM_OUTPUT', '产物目录必须是此项目已授权的归档位置。');
  }
  const actual = resolveVaultFilePath(vault, dir);
  if (path.join(vault, dir) !== actual || !fs.statSync(actual).isDirectory()) {
    throw new StorageError('INVALID_DREAM_OUTPUT', '请使用项目现有的普通目录。');
  }
  return actual;
}

export function configureProjectDream(db: DataDb, vault: string, task: ProjectDreamTask, project: string, dir?: string,
  since?: string, now = new Date()) {
  projectPath(project);
  if (db.getMode() !== 'real') throw new StorageError('NOT_REAL_WORKSPACE', 'Dream 只支持正式知识库。');
  const start = since && new Date(since + 'T00:00:00');
  if (since !== undefined && (task !== 'work-capture' || !dir || !start || !/^\d{4}-\d{2}-\d{2}$/.test(since) ||
    !Number.isFinite(+start) || localDay(start) !== since || +start > +now)) {
    throw new StorageError('INVALID_DREAM_DATE', '补跑需要现有项目产物目录和有效的起始日期（YYYY-MM-DD）。');
  }
  if (dir) {
    existingDirectory(vault, project, dir);
    if (!db.listDiskAssets().some(row => !row.isMissing && projectDocumentFolder(row) === project)) {
      refreshDreamProject(db, vault, project, () => true);
    }
  }
  const key = settingKey(task, project);
  return db.transaction(() => {
    const previous = db.getSetting<ProjectSchedule>(key);
    if (!dir) {
      if (previous) db.setSetting(key, { ...previous, directory: '', batch: undefined });
      return { enabled: false };
    }
    existingDirectory(vault, project, dir);
    if (!db.listDiskAssets().some(row => !row.isMissing && projectDocumentFolder(row) === project)) {
      throw new StorageError('DREAM_PROJECT_NOT_INDEXED', '先在 OneArk 打开知识库并扫描这个项目。');
    }
    prepareReceiptDirectory(vault);
    const workSince = task === 'work-capture'
      ? Math.min(previous?.workSince ?? +now - INITIAL_LOOKBACK_MS, start ? +start : Infinity) : undefined;
    if (previous?.directory !== dir || previous?.workSince !== workSince) {
      db.setSetting(key, { ...previous, directory: dir, workSince,
        batch: previous?.directory === dir ? previous.batch : undefined });
    }
    return { enabled: true, project, directory: dir, workSince: workSince === undefined ? undefined : localDay(new Date(workSince)) };
  });
}

function findProjectWeek(db: DataDb, project: string, day: string) {
  const snapshot = db.getWorkbenchSnapshot(false);
  const entry = reviewProjects(snapshot.docs, snapshot.todos).find(row => row.path === project);
  const review = entry && projectWeekReview(entry, day, snapshot.goalOverview);
  if (!entry || !review) return null;
  return { review, snapshot: projectReviewSnapshot(entry, review, listProjectVerifications(db, project)) };
}

function evidenceSources(vault: string, rows: Array<{ assetId: string; relPath: string }>,
  now: Date, processed?: Map<string, ProcessedSourceRecord>) {
  const sources: DigestBatchSource[] = [];
  for (const row of rows) {
    if (!/\.(?:md|txt)$/i.test(row.relPath)) continue;
    const version = dreamSourceVersion(vault, row.relPath);
    const previous = processed?.get(row.assetId);
    if (!version || (previous?.sourceVersion === version && previous.status === 'succeeded') ||
      sourceWaiting(previous, version, now)) continue;
    if (processed) {
      const file = resolveVaultFilePath(vault, row.relPath);
      const fd = fs.openSync(file, 'r');
      try {
        const header = Buffer.alloc(16 * 1024);
        const read = fs.readSync(fd, header, 0, header.length, 0);
        if (parseAgentFrontmatter(header.toString('utf8', 0, read))) continue;
      } finally { fs.closeSync(fd); }
    }
    sources.push({ assetId: row.assetId, path: row.relPath, version });
    if (sources.length === MAX_SOURCES) break;
  }
  return sources;
}

function projectReading(db: DataDb, project: string, day: string, paths: Set<string>) {
  return listReadingReviews(db).filter(row => {
    const due = readingReviewDueDate(row);
    return row.source.kind === 'document' && projectDocumentFolder({
      isInbox: false, semanticRole: 'projects', relPath: row.source.relPath,
    }) === project && row.sourceAvailable &&
      (row.status === 'feedback' || (row.status === 'reviewed' && !!due && due <= day));
  }).slice(0, 3).map(row => {
    const round = row.status === 'feedback' ? row.attempts.at(-1) : undefined;
    const compare = round && !row.sourceChanged && row.source.kind === 'document' && paths.has(row.source.relPath);
    return { path: row.source.kind === 'document' ? row.source.relPath : '', due: readingReviewDueDate(row),
      state: compare ? 'compare' : round ? 'history-in-oneark' : 'awaiting-user',
      response: compare ? round.answer.slice(0, 600) : undefined };
  });
}

function weeklyInput(db: DataDb, vault: string, project: string, day: string, now: Date) {
  const model = findProjectWeek(db, project, day);
  if (!model) return null;
  const sources = evidenceSources(vault, model.review.evidence, now);
  const snapshot = model.snapshot;
  const reading = projectReading(db, project, day, new Set(sources.map(row => row.path)));
  const { week, completed, completedCount, currentOpen, currentOpenCount, linkedGoals, verification, verificationCount } = snapshot;
  const orderedSources = [...sources].sort((a, b) => a.path.localeCompare(b.path));
  const basis = hash(JSON.stringify([week, completed, completedCount, currentOpen, currentOpenCount, linkedGoals,
    verification, verificationCount, orderedSources, reading]));
  return { ...model, sources, basis, weekly: { ...snapshot, evidenceCandidates: sources.map(row => row.path), reading } };
}

export function projectDreamStatus(db: DataDb, task: ProjectDreamTask, project: string, now = new Date()) {
  projectPath(project);
  const schedule = db.getSetting<ProjectSchedule>(settingKey(task, project));
  const enabled = Boolean(schedule?.directory);
  return {
    enabled,
    project,
    directory: schedule?.directory || undefined,
    activeUntil: schedule?.batch && Date.parse(schedule.batch.expiresAt) > +now ? schedule.batch.expiresAt : undefined,
    workSince: schedule?.workSince === undefined ? undefined : localDay(new Date(schedule.workSince)),
    lastCompletedPath: schedule?.completed?.path ?? undefined,
  };
}

export function claimProjectDream(db: DataDb, vault: string, task: ProjectDreamTask, project: string, now = new Date()) {
  projectPath(project);
  const key = settingKey(task, project);
  function inspect() {
    const schedule = db.getSetting<ProjectSchedule>(key);
    if (db.getMode() !== 'real' || !schedule?.directory) return { state: 'paused' } as const;
    if (schedule.batch && Date.parse(schedule.batch.expiresAt) > +now) return { state: 'busy' } as const;
    existingDirectory(vault, project, schedule.directory);
    return { state: 'ready', schedule } as const;
  }
  const initial = inspect();
  if (initial.state !== 'ready') return initial;
  refreshDreamProject(db, vault, project, () => inspect().state === 'ready');
  return db.transaction(() => {
    const current = inspect();
    if (current.state !== 'ready') return current;
    const { schedule } = current;
    const day = localDay(now);
    const model = task === 'weekly-review' ? weeklyInput(db, vault, project, day, now) : null;
    if (task === 'weekly-review' && !model) return { state: 'empty' } as const;
    if (model && schedule.completed?.basis === model.basis) return { state: 'already-completed' } as const;
    let sources = model?.sources ?? [];
    if (!model) {
      const workSince = schedule.workSince ?? +now - INITIAL_LOOKBACK_MS;
      if (schedule.workSince === undefined) {
        schedule.workSince = workSince;
        db.setSetting(key, schedule);
      }
      const processed = db.dream.listProcessedSources(task, RULE_VERSION);
      const candidates = db.listDiskAssets().filter(row => !row.isMissing && projectDocumentFolder(row) === project &&
        row.mtimeMs >= workSince && !(processed.get(row.assetId)?.status === 'succeeded' &&
          processed.get(row.assetId)?.sourceVersion === row.fingerprint))
        .sort((a, b) => Number(processed.get(a.assetId)?.status === 'failed') -
          Number(processed.get(b.assetId)?.status === 'failed') || a.mtimeMs - b.mtimeMs || a.relPath.localeCompare(b.relPath));
      sources = evidenceSources(vault, candidates, now, processed);
    }
    if (!sources.length && !(model && (model.review.completed.length || model.snapshot.verificationCount))) {
      return { state: 'empty' } as const;
    }
    prepareReceiptDirectory(vault);
    const basis = model?.basis;
    const id = (basis ?? hash(JSON.stringify([RULE_VERSION, sources]))).slice(0, 12);
    const defaultOutput = schedule.directory + '/' + (model?.review.reportName ?? '工作成果候选-' + id + '.md');
    const hasReport = model && (model.review.reports.length || fs.existsSync(path.join(vault, defaultOutput)));
    const prior = schedule.batch;
    const suggestedOutput = hasReport && model
      ? schedule.directory + '/' + model.review.week.end + '-周复盘补充草稿-' + id + '.md' : defaultOutput;
    const outputPath = prior?.weeklyBasis && prior.weeklyBasis === basis ? prior.outputPath : suggestedOutput;
    const batchId = randomUUID();
    const batch: ProjectBatch = { batchId, day, sources, outputPath, receiptPath: '.ark/dream-receipts/' + batchId + '.json',
      expiresAt: new Date(+now + LEASE_MS).toISOString(), weeklyBasis: basis };
    db.setSetting(key, { ...schedule, batch });
    return { state: 'claimed', batch, weekly: model?.weekly } as const;
  });
}

export type ProjectReceipt =
  | {
      state: 'draft';
      path?: string;
      title?: string;
      markdown?: string;
      sources?: string[];
      outcomes?: SourceOutcome[];
    }
  | { state: 'no-outcome'; reason: string; outcomes?: SourceOutcome[] };

function writeDraft(directory: string, fileName: string, markdown: string) {
  const target = path.join(directory, fileName);
  const temp = path.join(directory, '.dream-' + randomUUID() + '.tmp');
  fs.writeFileSync(temp, markdown, { flag: 'wx', mode: 0o600 });
  try {
    fs.linkSync(temp, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.size !== Buffer.byteLength(markdown) || fs.readFileSync(target, 'utf8') !== markdown) {
      throw new StorageError('DREAM_OUTPUT_EXISTS', '目标已有内容，保留现有文件。');
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function validSourceList(sources: unknown, paths: Set<string>, outcomes: Map<string, SourceOutcome>, task: ProjectDreamTask): sources is string[] {
  return (
    Array.isArray(sources) &&
    sources.length <= paths.size &&
    new Set(sources).size === sources.length &&
    sources.every((source) => typeof source === 'string' && paths.has(source) && !outcomes.has(source)) &&
    (task !== 'work-capture' || sources.length > 0)
  );
}

export function finishProjectDream(db: DataDb, vault: string, task: ProjectDreamTask, project: string,
  batchId: string, body?: ProjectReceipt, now = new Date()) {
  projectPath(project);
  const key = settingKey(task, project);
  return db.transaction(() => {
    const schedule = db.getSetting<ProjectSchedule>(key);
    const receiptHash = body === undefined ? '' : hash(JSON.stringify(body));
    if (body && schedule?.directory && schedule.completed?.batchId === batchId) {
      if (schedule.completed.receiptHash !== receiptHash) throw new StorageError('DREAM_RECEIPT_CONFLICT', '此批次已确认另一份回执。');
      return { state: 'completed', path: schedule.completed.path } as const;
    }
    const batch = schedule?.batch;
    if (!schedule?.directory || !batch || batch.batchId !== batchId || Date.parse(batch.expiresAt) <= +now) {
      throw new StorageError('STALE_DREAM_BATCH', '本轮领取已失效，请重新领取。');
    }
    if (body === undefined) {
      db.setSetting(key, { ...schedule, batch: undefined });
      return { state: 'released' } as const;
    }
    if (batch.sources.some(row => dreamSourceVersion(vault, row.path) !== row.version)) {
      throw new StorageError('DREAM_SOURCE_CHANGED', '来源内容已变化，请释放并重新领取。');
    }
    const model = task === 'weekly-review' ? weeklyInput(db, vault, project, batch.day, now) : null;
    if (task === 'weekly-review' && (!model || model.basis !== batch.weeklyBasis)) {
      throw new StorageError('DREAM_SOURCE_CHANGED', '周复盘的行动或证据已变化，请重新领取。');
    }
    const paths = new Set(batch.sources.map(row => row.path));
    const outcomes = parseSourceOutcomes(body?.outcomes, task === 'work-capture' ? paths : new Set());
    let citedSources: string[] = [];
    let fileFirstPath: string | null = null;

    if (body?.state === 'draft') {
      if (body.markdown !== undefined) {
        if (
          typeof body.title !== 'string' ||
          !body.title.trim() ||
          body.title.length > 160 ||
          /[\r\n]/.test(body.title) ||
          typeof body.markdown !== 'string' ||
          !body.markdown.trim() ||
          Buffer.byteLength(body.markdown) > 64 * 1024 ||
          !validSourceList(body.sources, paths, outcomes, task)
        ) {
          throw new StorageError('INVALID_DREAM_RECEIPT', '请回传合规的草稿正文和本批来源。');
        }
        citedSources = body.sources;
      } else {
        existingDirectory(vault, project, schedule.directory);
        const targetRel = (typeof body.path === 'string' && body.path.trim() ? body.path.trim() : batch.outputPath).replaceAll('\\', '/');
        const existingReports = new Set((model?.review.reports ?? []).map((doc) => doc.relPath.replaceAll('\\', '/')));
        if (
          path.posix.dirname(targetRel) !== schedule.directory ||
          !targetRel.endsWith('.md') ||
          path.posix.basename(targetRel).startsWith('.') ||
          paths.has(targetRel) ||
          existingReports.has(targetRel)
        ) {
          throw new StorageError('INVALID_DREAM_OUTPUT', '直写草稿必须位于本轮授权产物目录，且不得覆盖既有原件或既有周报。');
        }
        const note = readDreamNote(vault, targetRel);
        const rawText = note?.toString('utf8') ?? '';
        const meta = parseAgentFrontmatter(rawText);
        const prose = rawText.replace(/^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
        const effectiveTitle = (typeof body.title === 'string' && body.title.trim() ? body.title : meta?.title ?? '').trim();
        if (
          !note ||
          note.byteLength > MAX_NOTE_BYTES ||
          !meta?.generatedByAgent ||
          !prose ||
          !effectiveTitle ||
          effectiveTitle.length > 160 ||
          /[\r\n]/.test(effectiveTitle) ||
          !validSourceList(meta.sources, paths, outcomes, task) ||
          (body.sources !== undefined &&
            (!validSourceList(body.sources, paths, outcomes, task) ||
              body.sources.length !== meta.sources.length ||
              body.sources.some((s) => !meta.sources.includes(s))))
        ) {
          throw new StorageError(
            'INVALID_DREAM_RECEIPT',
            '直写 Markdown 草稿需包含 generatedBy: agent、title、合规 sources frontmatter 及正文。',
          );
        }
        citedSources = meta.sources;
        fileFirstPath = targetRel;
      }
    } else if (body?.state !== 'no-outcome' || task !== 'work-capture' ||
      typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500) {
      throw new StorageError('INVALID_DREAM_RECEIPT', '本轮需要草稿或有理由的零成果回执。');
    } else if (body.outcomes === undefined && batch.sources.length === 1) {
      const [source] = batch.sources;
      outcomes.set(source.path, { path: source.path, state: 'no-value', reason: body.reason.trim() });
    }
    const cited = body.state === 'draft' ? citedSources.length : 0;
    if (task === 'work-capture' && cited + outcomes.size !== paths.size) {
      throw new StorageError('INVALID_DREAM_RECEIPT', '每份来源都需要成果引用或单独的处理状态。');
    }
    let draft: string | null = null;
    if (body.state === 'draft') {
      if (fileFirstPath) {
        draft = fileFirstPath;
      } else {
        const sourceLines = [...new Set(citedSources)].map(source => '  - ' + JSON.stringify(source));
        const metadata = ['---', 'generatedBy: agent', 'title: ' + JSON.stringify(body.title!.trim()),
          'dreamTask: ' + task, 'sources:', ...sourceLines, '---', '', body.markdown!.trim(), ''];
        const directory = existingDirectory(vault, project, schedule.directory);
        writeDraft(directory, path.basename(batch.outputPath), metadata.join('\n'));
        draft = batch.outputPath;
      }
    }
    const timestamp = now.toISOString();
    if (draft) {
      syncOfflineMarkdownOutputs(db, vault, [draft], timestamp);
    }
    if (task === 'work-capture') for (const row of batch.sources) {
      saveSourceResult(db, task, RULE_VERSION, batchId, row, timestamp, outcomes.get(row.path));
    }
    db.appendActivity({ actor: 'agent', action: 'dream_' + task, targetId: batchId,
      payload: { project, draft, reason: body.state === 'no-outcome' ? body.reason : undefined, outcomes: [...outcomes.values()] } });
    db.setSetting(key, { ...schedule, batch: undefined, completed: {
      batchId, period: model?.review.week.start, basis: model?.basis, path: draft, receiptHash,
    } });
    return { state: 'completed', path: draft } as const;
  });
}
