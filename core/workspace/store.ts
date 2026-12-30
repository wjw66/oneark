import { queryWorkspace } from '../modules/files/search';
import { scanInBackground } from '../vault/background';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import type {
  BackupResult,
  CaptureDigestRecord,
  CreateVaultDocInput,
  CreateVaultFolderInput,
  CreateVaultFolderResult,
  DeleteTodoResult,
  DreamActivitySnapshot,
  DreamHandoffIngestResult,
  DreamIncrementalManifest,
  DreamPromptCard,
  DreamScanInboxResult,
  FileTypeCode,
  QuickCaptureInput,
  QuickCaptureResult,
  RebuildIndexResult,
  RenameVaultDocInput,
  RenameVaultFolderInput,
  RenameVaultFolderResult,
  RescanResult,
  RestoreDocRevisionInput,
  ReviewDecisionInput,
  ReviewDecisionResult,
  ReviewStatus,
  SavePastedImageInput,
  SavePastedImageResult,
  SaveVaultDocInput,
  SaveVaultDocResult,
  ScanSummary,
  SemanticRoleCode,
  TodoCreateInput,
  TodoDeferPreset,
  TodoPatch,
  ToggleDocTaskInput,
  TrashVaultDocResult,
  UpdateMemoryBlockInput,
  VaultChangeEvent,
  WorkbenchBrief,
  WorkbenchDoc,
  WorkbenchReflection,
  WorkbenchReview,
  WorkbenchSearchResult,
  WorkbenchSnapshot,
  WorkbenchTodo,
  WorkspaceHealth,
  WorkspaceMode,
} from '../types';
import { isPathInside, resolveVaultFilePath } from '../vault/path';
import { syncRealVault } from '../vault/sync';
import {
  discoverBriefDirSuggestions,
  discoverDiskBriefs,
  normalizeBriefSourceDirs,
  readDiskBriefHtml,
} from '../storage/brief-discovery';
import { DataDb, StorageError, type PersistedAssetRecord } from '../storage/data-db';
import { IndexDb } from '../storage/index-db';
import { MemoryService } from '../modules/memory/service';
import { DocumentEditorService, type TrashFileHandler } from '../modules/docs/editor-service';

import { CaptureService } from '../modules/capture/service';
import { computeIncrementalManifest, type IncrementalManifestOptions } from '../modules/dream/incremental';
import {
  countHandoffInbox,
  importHandoffFile,
  ingestHandoffPayload,
  scanHandoffInbox,
} from '../modules/dream/handoff';
import { decideReviewProposal, rollbackReviewProposal } from '../modules/dream/apply';
const MEDIA_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

function readPriorDiskScanSeed(realVaultRoot: string): PersistedAssetRecord[] {
  try {
    const arkDir = path.join(realVaultRoot, '.ark');
    const dataDbPath = path.join(arkDir, 'data.db');
    const indexDbPath = path.join(arkDir, 'index.db');
    if (!fs.existsSync(dataDbPath) || !fs.existsSync(indexDbPath)) return [];
    if (
      fs.lstatSync(arkDir, { throwIfNoEntry: false })?.isSymbolicLink() ||
      fs.lstatSync(dataDbPath, { throwIfNoEntry: false })?.isSymbolicLink() ||
      fs.lstatSync(indexDbPath, { throwIfNoEntry: false })?.isSymbolicLink()
    ) {
      return [];
    }
    const db = new DatabaseSync(dataDbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT asset_id, rel_path, title, container_code, container_label, semantic_role,
                  file_type_code, size_bytes, mtime_ms, fs_ino, fingerprint,
                  CASE WHEN length(body) > 0 THEN 1 ELSE 0 END AS has_body,
                  first_seen_at, last_seen_at, display_time_hint
           FROM assets
           WHERE is_inbox = 0 AND is_missing = 0`,
        )
        .all() as Array<{
        asset_id: string;
        rel_path: string;
        title: string;
        container_code: string;
        container_label: string;
        semantic_role: SemanticRoleCode;
        file_type_code: FileTypeCode;
        size_bytes: number;
        mtime_ms: number;
        fs_ino: string;
        fingerprint: string;
        has_body: number;
        first_seen_at: string;
        last_seen_at: string;
        display_time_hint: string | null;
      }>;
      return rows.map((r) => ({
        assetId: r.asset_id,
        relPath: r.rel_path,
        title: r.title,
        containerCode: r.container_code,
        containerLabel: r.container_label,
        semanticRole: r.semantic_role,
        fileTypeCode: r.file_type_code,
        sizeBytes: Number(r.size_bytes),
        mtimeMs: Number(r.mtime_ms),
        fsIno: r.fs_ino || '',
        fingerprint: r.fingerprint,
        body: '',
        hasBody: r.has_body === 1,
        isInbox: false,
        isMissing: false,
        firstSeenAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        displayTimeHint: r.display_time_hint ?? undefined,
      }));
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

interface MountOptions {
  mode?: WorkspaceMode;
  beforeActivate?: (health: WorkspaceHealth) => void;
}
export class WorkspaceStore {
  private mountEpoch = 0;

  async openInBackground(rawVaultPath: string, options: MountOptions = {}) {
    const epoch = ++this.mountEpoch;
    const trimmed = rawVaultPath.trim();
    if (options.mode === 'demo' || !trimmed) return this.open(rawVaultPath, options);
    const resolved = path.resolve(trimmed);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new StorageError('VAULT_NOT_FOUND', `目录不存在: ${resolved}`);
    }
    if (!stat.isDirectory()) {
      throw new StorageError('VAULT_NOT_DIRECTORY', `路径不是文件夹: ${resolved}`);
    }
    const root = fs.realpathSync(resolved);
    const priorSeed = readPriorDiskScanSeed(root);
    const report = await scanInBackground(root, priorSeed, [], null, []);
    let currentRoot: string;
    try {
      currentRoot = fs.realpathSync(resolved);
    } catch {
      throw new StorageError('VAULT_NOT_FOUND', `目录不存在: ${resolved}`);
    }
    if (epoch !== this.mountEpoch || root !== currentRoot) {
      throw new StorageError('WORKSPACE_CHANGED', '更新的工作空间已生效，取消旧请求');
    }
    return this.activate(root, options, report);
  }

  private vaultPath = '';
  private arkDir = '';
  private dataDb: DataDb | null = null;
  private indexDb: IndexDb | null = null;

  open(rawVaultPath: string, options: MountOptions = {}): WorkspaceHealth {
    return this.activate(rawVaultPath, options);
  }
  private activate(
    rawVaultPath: string,
    options: MountOptions,
    report?: import('../vault/scanner').ScanReport,
  ) {
    const candidate = new WorkspaceStore();
    try {
      const health = candidate.initialize(rawVaultPath, options, report);
      options.beforeActivate?.(health);
      this.close();
      this.vaultPath = candidate.vaultPath;
      this.arkDir = candidate.arkDir;
      this.dataDb = candidate.dataDb;
      this.indexDb = candidate.indexDb;
      return health;
    } catch (error) {
      candidate.close();
      throw error;
    }
  }

  private initialize(
    rawVaultPath: string,
    options: MountOptions,
    report?: import('../vault/scanner').ScanReport,
  ): WorkspaceHealth {
    const trimmed = rawVaultPath.trim();
    if (!trimmed) {
      throw new StorageError('INVALID_VAULT_PATH', '知识库路径不能为空');
    }

    const mode: WorkspaceMode = options.mode ?? 'real';
    const resolved = path.resolve(trimmed);

    if (mode === 'demo' && !fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new StorageError('VAULT_NOT_FOUND', `目录不存在: ${resolved}`);
    }
    if (!stat.isDirectory()) {
      throw new StorageError('VAULT_NOT_DIRECTORY', `路径不是文件夹: ${resolved}`);
    }

    const realVault = fs.realpathSync(resolved);
    const arkDir = path.join(realVault, '.ark');
    for (const sub of ['', 'data.db', 'index.db', 'revisions', 'backups', 'inbox', 'inbox/files']) {
      const dir = path.join(arkDir, sub);
      if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new StorageError('INVALID_WORKSPACE_PATH', '工作区数据目录不得为符号链接');
    }

    // Verify writability without touching any existing user files.
    try {
      fs.mkdirSync(arkDir, { recursive: true });
      const probe = path.join(arkDir, `.write-probe-${process.pid}-${Date.now()}`);
      fs.writeFileSync(probe, '', 'utf-8');
      fs.rmSync(probe, { force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        throw new StorageError('VAULT_READ_ONLY', `目录无写权限，无法初始化 .ark/ 双库: ${realVault}`);
      }
      throw new StorageError(
        'VAULT_INIT_FAILED',
        `初始化 .ark/ 目录失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const dataDbPath = path.join(arkDir, 'data.db');
    const indexDbPath = path.join(arkDir, 'index.db');

    const nextDataDb = new DataDb(dataDbPath, mode);
    this.dataDb = nextDataDb;
    if (mode !== nextDataDb.getMode())
      throw new StorageError('WORKSPACE_MODE_MISMATCH', '工作空间类型不一致');
    if (mode === 'demo' && !nextDataDb.isDemoSeeded()) {
      nextDataDb.seedDemoData(false);
    }

    let nextIndexDb: IndexDb;
    try {
      nextIndexDb = new IndexDb(indexDbPath, nextDataDb.getWorkspaceId());
    } catch (err) {
      nextDataDb.close();
      throw err;
    }

    this.vaultPath = realVault;
    this.arkDir = arkDir;
    this.dataDb = nextDataDb;
    this.indexDb = nextIndexDb;

    if (mode === 'real') {
      syncRealVault({
        vaultRoot: realVault,
        report,
        dataDb: nextDataDb,
        indexDb: nextIndexDb,
      });
      // Auto-absorb any pending lightweight proposals in .ark/proposals/ on workspace open
      if (countHandoffInbox(realVault) > 0) {
        try {
          scanHandoffInbox(nextDataDb, realVault);
        } catch {
          // Non-fatal: corrupted files are archived into failed/ with error diagnostics
        }
      }
    } else if (nextIndexDb.rebuiltOnOpen || nextIndexDb.getHealth().docCount === 0) {
      this.syncDocsToIndex();
    }

    return this.getHealth()!;
  }

  private syncDocsToIndex(): void {
    const dataDb = this.getDataDb();
    const indexDb = this.getIndexDb();
    indexDb.replaceAllDocuments(
      dataDb.listDocs().map((doc) => ({
        assetId: doc.assetId,
        relPath: doc.relPath,
        title: doc.title,
        fileType: doc.fileTypeCode,
        category: doc.containerCode,
        sizeBytes: doc.sizeBytes,
        mtimeMs: doc.mtimeMs,
        body: doc.body,
      })),
    );
  }

  private activeRescanPromise: Promise<RescanResult> | null = null;

  async rescanInBackground() {
    const db = this.getDataDb();
    if (db.getMode() !== 'real') return this.rescanVault();
    const mountAtStart = this.mountEpoch;
    const syncAtStart = this.syncEpoch;
    const vaultAtStart = this.vaultPath;
    const task = (async () => {
      const report = await scanInBackground(vaultAtStart, [], [], null, []);
      if (db !== this.dataDb || mountAtStart !== this.mountEpoch)
        throw new StorageError('STALE_SCAN', '资料已变化，请重新扫描');
      return this.rescanVault(syncAtStart === this.syncEpoch ? report : undefined);
    })();
    this.activeRescanPromise = task;
    try {
      return await task;
    } finally {
      if (this.activeRescanPromise === task) {
        this.activeRescanPromise = null;
      }
    }
  }

  rescanVault(report?: import('../vault/scanner').ScanReport): RescanResult {
    this.syncEpoch++;
    this.cachedCatalogExtras = null;
    const dataDb = this.getDataDb();
    const indexDb = this.getIndexDb();
    if (dataDb.getMode() === 'demo') {
      this.syncDocsToIndex();
      const now = new Date().toISOString();
      const docCount = dataDb.countActiveAssets();
      const summary: ScanSummary = {
        scannedAt: now,
        elapsedMs: 0,
        isBaselineScan: false,
        totalPhysicalFiles: docCount,
        totalSupported: docCount,
        newlyDiscovered: 0,
        renamedCount: 0,
        missingCount: 0,
        skippedTotal: 0,
        skippedByReason: {
          ignored_dir: 0,
          hidden_file: 0,
          symlink_escape: 0,
          symlink_loop: 0,
          unreadable: 0,
          unsupported_type: 0,
        },
        skippedSamples: [],
        containerCount: dataDb.getContainersCache().length,
      };
      return {
        summary,
        health: this.getHealth()!,
        snapshot: this.getWorkbenchSnapshot(false),
      };
    }

    const { summary } = syncRealVault({
      vaultRoot: this.vaultPath,
      report,
      dataDb,
      indexDb,
    });
    return {
      summary,
      health: this.getHealth()!,
      snapshot: this.getWorkbenchSnapshot(false),
    };
  }

  setContainerRole(containerCode: string, role: SemanticRoleCode): RescanResult {
    const dataDb = this.getDataDb();
    const current = dataDb.getSetting<Record<string, SemanticRoleCode>>('container_roles') ?? {};
    current[containerCode] = role;
    dataDb.setSetting('container_roles', current);
    return this.rescanVault();
  }

  getScanSummary(): ScanSummary | null {
    return this.getDataDb().getScanSummary();
  }

  isOpen(): boolean {
    return Boolean(this.dataDb && this.indexDb);
  }

  getVaultPath(): string {
    return this.vaultPath;
  }

  getDataDb(): DataDb {
    if (!this.dataDb) {
      throw new StorageError('WORKSPACE_NOT_OPEN', '尚未挂载知识库');
    }
    return this.dataDb;
  }

  getIndexDb(): IndexDb {
    if (!this.indexDb) {
      throw new StorageError('WORKSPACE_NOT_OPEN', '尚未挂载知识库');
    }
    return this.indexDb;
  }

  isReadOnly(): boolean {
    if (!this.dataDb || this.dataDb.getMode() !== 'real') return false;
    return this.checkReadOnly();
  }

  private checkReadOnly(): boolean {
    if (!this.vaultPath || !this.arkDir) return false;
    try {
      fs.accessSync(this.vaultPath, fs.constants.W_OK);
      fs.accessSync(this.arkDir, fs.constants.W_OK);
      return false;
    } catch {
      return true;
    }
  }

  setUserDisplayName(name: string): string {
    if (!this.dataDb) return '';
    return this.dataDb.setUserDisplayName(name);
  }

  getHealth(): WorkspaceHealth | null {
    if (!this.dataDb || !this.indexDb) return null;
    return {
      connected: true,
      mode: this.dataDb.getMode(),
      vaultPath: this.vaultPath,
      workspaceId: this.dataDb.getWorkspaceId(),
      arkDir: this.arkDir,
      readOnly: this.dataDb.getMode() === 'real' ? this.checkReadOnly() : false,
      dataDb: this.dataDb.getHealth(),
      indexDb: this.indexDb.getHealth(),
      lastScan: this.dataDb.getScanSummary(),
    };
  }

  private discoverProjectSuggestions(containers: WorkbenchSnapshot['containers']): string[] {
    if (!this.vaultPath || !this.dataDb || this.dataDb.getMode() !== 'real') return [];
    const projectContainers = containers.filter(
      (c) => c.semanticRole === 'projects' && c.containerCode.startsWith('dir:') && Boolean(c.relPath),
    );
    if (!projectContainers.length) return [];

    const ignoredNames = new Set(['node_modules', '.git', '.ark', '.obsidian', '.trash', '_草稿归档']);
    const seen = new Set<string>();
    const out: string[] = [];

    try {
      const realVault = fs.realpathSync(this.vaultPath);
      for (const c of projectContainers) {
        const absDir = path.resolve(realVault, c.relPath);
        if (!fs.existsSync(absDir)) continue;
        const realDir = fs.realpathSync(absDir);
        if (realDir !== realVault && !isPathInside(realVault, realDir)) continue;

        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(realDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const ent of entries) {
          if (!ent.isDirectory()) continue;
          const name = ent.name.trim();
          if (!name || name.startsWith('.') || ignoredNames.has(name)) continue;
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(name);
        }
      }
    } catch {
      return [];
    }

    return out.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }

  private briefCache = new Map<string, WorkbenchBrief>();
  private cachedCatalogExtras: {
    key: string;
    value: {
      briefs: WorkbenchBrief[];
      briefSourceDirs: string[];
      recommendedBriefDirs: WorkbenchSnapshot['recommendedBriefDirs'];
      projectSuggestions: string[];
    };
  } | null = null;

  getWorkbenchSnapshot(includeBody = true): WorkbenchSnapshot {
    const dataDb = this.getDataDb();
    const snap = dataDb.getWorkbenchSnapshot(includeBody);
    return { ...snap, ...this.catalogExtras(snap) };
  }

  getCatalogUpdate(ids: string[]): import('../../contracts').CatalogUpdate {
    const db = this.getDataDb();
    const containers = db.getContainersCache();
    const inputs = {
      mode: db.getMode(),
      sampleDay: db.getSampleDay(),
      containers,
      docs: db.listDocs(false, undefined, false, true),
      briefs: [],
      recommendedBriefDirs: [],
      briefSourceDirs: db.getBriefSourceDirs(),
    };
    return {
      ...this.catalogExtras(inputs),
      workspaceId: db.getWorkspaceId(),
      docs: db.listDocs(false, ids),
      containers,
      scanSummary: db.getScanSummary(),
    };
  }

  private catalogExtras(
    snap: Pick<
      WorkbenchSnapshot,
      'mode' | 'sampleDay' | 'containers' | 'docs' | 'briefs' | 'briefSourceDirs' | 'recommendedBriefDirs'
    >,
  ) {
    const isReal = snap.mode === 'real' && Boolean(this.vaultPath);
    const cacheKey = isReal
      ? `${this.vaultPath}|${snap.sampleDay}|${this.syncEpoch}|${snap.docs.length}|${snap.containers.length}|${JSON.stringify(snap.briefSourceDirs)}`
      : '';
    if (isReal && this.cachedCatalogExtras?.key === cacheKey) {
      return this.cachedCatalogExtras.value;
    }

    let briefs = snap.briefs;
    let briefSourceDirs = snap.briefSourceDirs;
    let recommendedBriefDirs = snap.recommendedBriefDirs;

    if (isReal) {
      briefSourceDirs = normalizeBriefSourceDirs(this.vaultPath, snap.briefSourceDirs);
      const excluded = new Set(this.getDataDb().assets.documentTrash().map(row => row.relPath));
      for (const doc of snap.docs) excluded.delete(doc.relPath);
      briefs = discoverDiskBriefs({
        vaultPath: this.vaultPath,
        todayIso: snap.sampleDay,
        docs: snap.docs,
        containers: snap.containers,
        configuredDirs: briefSourceDirs,
      }).filter(brief => !excluded.has(brief.relPath));
      recommendedBriefDirs = discoverBriefDirSuggestions(this.vaultPath, snap.containers, briefSourceDirs);
    }

    this.briefCache.clear();
    for (const b of briefs) {
      this.briefCache.set(b.briefId, b);
    }

    const result = {
      briefs,
      briefSourceDirs,
      recommendedBriefDirs,
      projectSuggestions: this.discoverProjectSuggestions(snap.containers),
    };
    if (isReal) {
      this.cachedCatalogExtras = { key: cacheKey, value: result };
    }
    return result;
  }

  getBriefHtmlPreview(briefId: string): string | null {
    if (!this.dataDb) return null;
    let brief = this.briefCache.get(briefId);
    if (!brief) {
      this.getWorkbenchSnapshot(false);
      brief = this.briefCache.get(briefId);
    }
    if (!brief) return null;
    if (brief.sourceKind === 'demo') {
      return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>body{font-family:-apple-system,"PingFang SC",sans-serif;line-height:1.8;color:#23352f;background:#fffefa;padding:20px 24px;margin:0}h2{font-size:18px;color:#143a2f;margin:20px 0 8px}p{margin:0 0 12px}</style></head><body>${brief.bodyHtml}</body></html>`;
    }
    return readDiskBriefHtml(this.vaultPath, brief.relPath);
  }

  getBriefFileRelPath(briefId: string): string | null {
    let brief = this.briefCache.get(briefId);
    if (!brief) {
      this.getWorkbenchSnapshot(false);
      brief = this.briefCache.get(briefId);
    }
    if (!brief || brief.sourceKind !== 'disk' || !brief.relPath) return null;
    return brief.relPath;
  }

  addBriefSourceDir(rawDirPath: string): string[] {
    const dataDb = this.getDataDb();
    if (!this.vaultPath || dataDb.getMode() !== 'real') {
      throw new StorageError('NOT_REAL_WORKSPACE', '仅正式知识库支持配置晨报来源目录。');
    }
    const normalizedNew = normalizeBriefSourceDirs(this.vaultPath, [rawDirPath]);
    if (!normalizedNew.length) {
      throw new StorageError('INVALID_BRIEF_DIR', '请选择当前知识库内的有效子目录（不能越出知识库边界）。');
    }
    const existing = normalizeBriefSourceDirs(this.vaultPath, dataDb.getBriefSourceDirs());
    const merged = normalizeBriefSourceDirs(this.vaultPath, [...existing, ...normalizedNew]);
    dataDb.setBriefSourceDirs(merged);
    this.cachedCatalogExtras = null;
    return merged;
  }

  removeBriefSourceDir(relDir: string): string[] {
    const dataDb = this.getDataDb();
    const target = relDir
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .toLowerCase();
    const existing = normalizeBriefSourceDirs(this.vaultPath, dataDb.getBriefSourceDirs());
    const next = existing.filter((d) => d.toLowerCase() !== target);
    dataDb.setBriefSourceDirs(next);
    this.cachedCatalogExtras = null;
    return next;
  }

  getDocHtmlPreview(assetId: string): string | null {
    if (!this.dataDb) return null;
    const doc = this.dataDb.getDocPreviewMeta(assetId);
    if (!doc || doc.fileTypeCode !== 'html') return null;
    if (this.dataDb.getMode() === 'real' && doc.relPath && this.vaultPath) {
      try {
        const realVault = fs.realpathSync(this.vaultPath);
        const resolved = path.resolve(realVault, doc.relPath);
        if (fs.existsSync(resolved)) {
          const realFile = fs.realpathSync(resolved);
          if (isPathInside(realVault, realFile)) {
            return fs.readFileSync(realFile, 'utf-8');
          }
        }
      } catch {
        // Fall back to stored body snapshot below.
      }
    }
    return this.dataDb.getDocBodyById(assetId);
  }

  createQuickNote(text: string): WorkbenchDoc {
    const res = this.createQuickCapture({
      requestId: `legacy_${crypto.randomUUID()}`,
      kind: 'text',
      text,
    });
    return res.docs[0];
  }

  createQuickCapture(input: QuickCaptureInput): QuickCaptureResult {
    return new CaptureService(
      this.vaultPath,
      this.arkDir,
      this.getDataDb(),
      this.getIndexDb(),
    ).createQuickCapture(input);
  }

  createQuickCaptureAsync(
    input: QuickCaptureInput,
    options?: { deferIndex?: boolean },
  ): Promise<QuickCaptureResult> {
    return new CaptureService(
      this.vaultPath,
      this.arkDir,
      this.getDataDb(),
      this.getIndexDb(),
    ).createQuickCaptureAsync(input, options);
  }

  setDocReadStatus(assetId: string, read: boolean): void {
    this.getDataDb().setDocReadStatus(assetId, read);
  }

  setDocsReadBatch(entries: Array<{ assetId: string; status: import('../types').ReadStatusCode }>): number {
    return this.getDataDb().setDocsReadBatch(entries);
  }

  createTodo(input: TodoCreateInput): WorkbenchTodo {
    if (!input.title.trim()) {
      throw new StorageError('EMPTY_CONTENT', '待办标题不能为空。');
    }
    return this.getDataDb().createTodo(input);
  }

  updateTodo(taskId: string, patch: TodoPatch): WorkbenchTodo {
    return this.getDataDb().updateTodo(taskId, patch);
  }

  toggleTodo(taskId: string): WorkbenchTodo {
    return this.getDataDb().toggleTodo(taskId);
  }

  deferTodo(taskId: string, preset: TodoDeferPreset, nowDate?: Date): WorkbenchTodo {
    return this.getDataDb().deferTodo(taskId, preset, nowDate);
  }

  deleteTodo(taskId: string, options?: { keepSubtasks?: boolean }): DeleteTodoResult {
    return this.getDataDb().deleteTodo(taskId, options);
  }

  restoreTodo(taskId: string): WorkbenchTodo {
    return this.getDataDb().restoreTodo(taskId);
  }

  purgeDeletedTodo(taskId: string): void {
    this.getDataDb().purgeDeletedTodo(taskId);
  }

  emptyDeletedTodos(): number {
    return this.getDataDb().emptyDeletedTodos();
  }

  promoteSubtaskToTodo(subtaskId: string): { parent: WorkbenchTodo; created: WorkbenchTodo } {
    return this.getDataDb().promoteSubtaskToTodo(subtaskId);
  }

  addSubtask(taskId: string, title: string): WorkbenchTodo {
    return this.getDataDb().addSubtask(taskId, title);
  }

  toggleSubtask(subtaskId: string): WorkbenchTodo {
    return this.getDataDb().toggleSubtask(subtaskId);
  }

  deleteSubtask(subtaskId: string): WorkbenchTodo {
    return this.getDataDb().deleteSubtask(subtaskId);
  }

  reorderSubtasks(taskId: string, orderedSubtaskIds: string[]): WorkbenchTodo {
    return this.getDataDb().reorderSubtasks(taskId, orderedSubtaskIds);
  }

  attachTodoAsSubtask(
    parentTaskId: string,
    sourceTaskId: string,
  ): { parent: WorkbenchTodo; removedTaskId: string } {
    return this.getDataDb().attachTodoAsSubtask(parentTaskId, sourceTaskId);
  }

  claimDueReminders(nowIso?: string): WorkbenchTodo[] {
    if (!this.dataDb) return [];
    return this.dataDb.claimDueReminders(nowIso);
  }

  decideReview(reviewId: string, decision: 'accepted' | 'rejected'): void {
    this.getDataDb().decideReview(reviewId, decision);
  }

  saveReflection(answerText: string): WorkbenchReflection {
    return this.getDataDb().saveReflection(answerText);
  }

  resetDemoData(): WorkbenchSnapshot {
    const dataDb = this.getDataDb();
    if (dataDb.getMode() !== 'demo') {
      throw new StorageError('NOT_DEMO_WORKSPACE', '仅演示工作空间支持重置演示数据，正式库受保护。');
    }
    dataDb.seedDemoData(true);
    dataDb.deleteSetting('document_trash');
    this.rebuildIndex('reset-demo');
    return this.getWorkbenchSnapshot(false);
  }

  getDocMediaFile(assetId: string): {
    absPath: string;
    mimeType: string;
    fileTypeCode: FileTypeCode;
    isSvg: boolean;
  } | null {
    if (!this.dataDb || !this.vaultPath) return null;
    const doc = this.dataDb.getDocPreviewMeta(assetId);
    if (!doc || (doc.fileTypeCode !== 'image' && doc.fileTypeCode !== 'pdf')) return null;
    if (this.dataDb.getMode() !== 'real' && !doc.isInbox) return null;
    if (!doc.relPath) return null;
    try {
      const realVault = fs.realpathSync(this.vaultPath);
      const resolved = path.resolve(realVault, doc.relPath);
      if (!fs.existsSync(resolved)) return null;
      const realFile = fs.realpathSync(resolved);
      if (!isPathInside(realVault, realFile)) return null;
      const ext = path.extname(realFile).toLowerCase();
      const mimeType = MEDIA_MIME_BY_EXT[ext];
      if (!mimeType) return null;
      return {
        absPath: realFile,
        mimeType,
        fileTypeCode: doc.fileTypeCode,
        isSvg: ext === '.svg',
      };
    } catch {
      return null;
    }
  }

  private syncEpoch = 0;
  private recentSelfWrites = new Map<string, { fingerprint: string; sha256: string; expiresAt: number }>();

  private recordSelfWrite(assetId: string, fingerprint: string, sha256: string): void {
    const now = Date.now();
    for (const [key, entry] of this.recentSelfWrites) {
      if (entry.expiresAt <= now) this.recentSelfWrites.delete(key);
    }
    this.recentSelfWrites.set(assetId, {
      fingerprint,
      sha256,
      expiresAt: now + 15_000,
    });
    this.cachedCatalogExtras = null;
  }

  private docEditor(): DocumentEditorService {
    return new DocumentEditorService(
      this.vaultPath,
      this.arkDir,
      this.getDataDb(),
      this.getIndexDb(),
      () => this.isReadOnly(),
      (assetId, fingerprint, sha256) => this.recordSelfWrite(assetId, fingerprint, sha256),
    );
  }

  createVaultFolder(input: CreateVaultFolderInput): CreateVaultFolderResult {
    this.syncEpoch++;
    return this.docEditor().createVaultFolder(input);
  }

  createVaultDoc(input: CreateVaultDocInput): WorkbenchDoc {
    this.syncEpoch++;
    return this.docEditor().createVaultDoc(input);
  }

  saveVaultDoc(input: SaveVaultDocInput): SaveVaultDocResult {
    this.syncEpoch++;
    return this.docEditor().saveVaultDoc(input);
  }

  restoreDocRevision(input: RestoreDocRevisionInput): SaveVaultDocResult {
    this.syncEpoch++;
    return this.docEditor().restoreDocRevision(input);
  }

  toggleDocTask(input: ToggleDocTaskInput): SaveVaultDocResult {
    this.syncEpoch++;
    return this.docEditor().toggleDocTask(input);
  }

  renameVaultDoc(input: RenameVaultDocInput): WorkbenchDoc {
    this.syncEpoch++;
    return this.docEditor().renameVaultDoc(input);
  }

  renameVaultFolder(input: RenameVaultFolderInput): RenameVaultFolderResult {
    this.syncEpoch++;
    return this.docEditor().renameVaultFolder(input);
  }

  trashVaultDoc(assetId: string, trashHandler?: TrashFileHandler): Promise<TrashVaultDocResult> {
    this.syncEpoch++;
    return this.docEditor().trashVaultDoc(assetId, trashHandler);
  }

  previewRemoval(assetId: string) {
    return this.docEditor().previewRemoval(assetId);
  }

  async removeDocument(assetId: string, mode: 'platform' | 'local', token?: string, trash?: TrashFileHandler) {
    this.syncEpoch++;
    const result = await this.docEditor().removeDocument(assetId, mode, token, trash);
    this.syncEpoch++;
    return result;
  }

  restoreDocument(assetId: string, selectedPath?: string) {
    this.syncEpoch++;
    return this.docEditor().restoreDocument(assetId, selectedPath);
  }

  clearDocumentTrash(ids: string[]) {
    if (this.isReadOnly()) throw new StorageError('VAULT_READ_ONLY', '只读知识库无法清空回收站。');
    this.getDataDb().assets.clearDocumentTrash(ids);
  }

  savePastedImage(input: SavePastedImageInput): SavePastedImageResult {
    this.syncEpoch++;
    return this.docEditor().savePastedImage(input);
  }

  async syncInBackground(paths: string[] = []) {
    const db = this.getDataDb();
    if (this.activeRescanPromise) {
      await this.activeRescanPromise.catch(() => undefined);
      if (this.dataDb !== db) return { changed: false, event: null };
    }
    const epoch = ++this.syncEpoch;
    const scan = await scanInBackground(
      this.vaultPath,
      db.listDiskAssets(),
      paths,
      db.getScanSummary(),
      db.getSetting<string[]>('top_level_dirs') ?? [],
    );
    if (this.dataDb !== db || epoch !== this.syncEpoch || this.activeRescanPromise) {
      return { changed: false, event: null };
    }
    return this.syncFromWatcher(scan);
  }

  syncFromWatcher(report?: import('../vault/scanner').ScanReport): {
    changed: boolean;
    event: VaultChangeEvent | null;
  } {
    if (!this.dataDb || !this.indexDb || this.dataDb.getMode() !== 'real' || !this.vaultPath) {
      return { changed: false, event: null };
    }
    const { changes } = syncRealVault({
      vaultRoot: this.vaultPath,
      dataDb: this.dataDb,
      indexDb: this.indexDb,
      incremental: true,
      report,
    });
    if (this.recentSelfWrites.size > 0) {
      const now = Date.now();
      for (const [key, entry] of this.recentSelfWrites) {
        if (entry.expiresAt <= now) this.recentSelfWrites.delete(key);
      }
      if (changes.updatedIds.length > 0 && this.recentSelfWrites.size > 0) {
        changes.updatedIds = changes.updatedIds.filter((id) => {
          const selfWrite = this.recentSelfWrites.get(id);
          if (!selfWrite) return true;
          const current = this.dataDb?.assets.getActiveAssetById(id);
          if (current && current.fingerprint === selfWrite.fingerprint) {
            return false;
          }
          this.recentSelfWrites.delete(id);
          return true;
        });
      }
      if (changes.addedIds.length > 0 && this.recentSelfWrites.size > 0) {
        changes.addedIds = changes.addedIds.filter((id) => {
          const selfWrite = this.recentSelfWrites.get(id);
          if (!selfWrite) return true;
          const current = this.dataDb?.assets.getActiveAssetById(id);
          return !(current && current.fingerprint === selfWrite.fingerprint);
        });
      }
    }
    changes.workspaceId = this.dataDb.getWorkspaceId();
    let proposalsAbsorbed = false;
    if (countHandoffInbox(this.vaultPath) > 0) {
      try {
        const absorbed = scanHandoffInbox(this.dataDb, this.vaultPath);
        proposalsAbsorbed = absorbed.processedFiles > 0 || absorbed.failedFiles > 0;
      } catch {
        // Non-fatal watcher proposal absorption
      }
    }
    const changed =
      proposalsAbsorbed ||
      !!changes.foldersChanged ||
      changes.addedIds.length > 0 ||
      changes.updatedIds.length > 0 ||
      changes.renamed.length > 0 ||
      changes.missingIds.length > 0;
    if (changed) {
      this.cachedCatalogExtras = null;
    }
    return { changed, event: changed ? changes : null };
  }

  getDocumentBody(assetId: string) {
    const db = this.getDataDb();
    const doc = db.getDocPreviewMeta(assetId);
    if (!doc) throw new StorageError('FILE_NOT_FOUND', '文档已移动或删除');
    if (
      db.getMode() === 'real' &&
      !doc.relPath.startsWith('.ark/') &&
      ['md', 'txt'].includes(doc.fileTypeCode)
    ) {
      return fs.readFileSync(resolveVaultFilePath(this.vaultPath, doc.relPath), 'utf8');
    }
    return db.getDocBodyById(assetId);
  }

  private memory() {
    return new MemoryService(this.vaultPath, this.getDataDb(), this.getIndexDb());
  }
  getPersonalMemory() {
    return this.memory().getPersonalMemory();
  }
  updateMemoryBlock(input: UpdateMemoryBlockInput) {
    this.syncEpoch++;
    return this.memory().updateMemoryBlock(input);
  }

  getDreamActivitySnapshot(): DreamActivitySnapshot {
    const dataDb = this.getDataDb();
    return {
      runs: dataDb.dream.listDreamRuns(40),
      artifacts: dataDb.dream.listArtifacts(),
      promptCards: dataDb.dream.listPromptCards(),
      recentActivities: dataDb.dream.listRecentActivity(40),
      inboxPendingCount: dataDb.getMode() === 'real' ? countHandoffInbox(this.vaultPath) : 0,
    };
  }

  listAllReviews(status?: ReviewStatus | 'all'): WorkbenchReview[] {
    return this.getDataDb().dream.listReviews(status);
  }

  getDreamIncrementalManifest(options: IncrementalManifestOptions = {}): DreamIncrementalManifest {
    return computeIncrementalManifest(this.getDataDb(), options);
  }

  ingestDreamHandoff(rawPayload: unknown): DreamHandoffIngestResult {
    return ingestHandoffPayload(this.getDataDb(), rawPayload);
  }

  scanDreamHandoffInbox(): DreamScanInboxResult {
    const dataDb = this.getDataDb();
    if (dataDb.getMode() !== 'real' || !this.vaultPath) {
      return { scannedFiles: 0, processedFiles: 0, failedFiles: 0, results: [], errors: [] };
    }
    // Sync newly created Markdown/HTML files on disk first so artifact targetDocId resolves immediately
    if (this.indexDb) {
      syncRealVault({
        vaultRoot: this.vaultPath,
        dataDb,
        indexDb: this.indexDb,
        incremental: true,
      });
    }
    return scanHandoffInbox(dataDb, this.vaultPath);
  }

  importDreamHandoffFile(filePath: string): DreamHandoffIngestResult {
    return importHandoffFile(this.getDataDb(), this.vaultPath, filePath);
  }

  decideReviewProposal(input: ReviewDecisionInput): ReviewDecisionResult {
    return decideReviewProposal({
      dataDb: this.getDataDb(),
      indexDb: this.getIndexDb(),
      vaultRoot: this.vaultPath,
      input,
      onDiskChanged: () => {
        this.syncEpoch++;
      },
    });
  }

  rollbackReviewProposal(reviewId: string): WorkbenchReview {
    return rollbackReviewProposal({
      dataDb: this.getDataDb(),
      indexDb: this.getIndexDb(),
      vaultRoot: this.vaultPath,
      reviewId,
      onDiskChanged: () => {
        this.syncEpoch++;
      },
    });
  }

  answerDreamPromptCard(questionId: string, answerText: string, dismiss = false): DreamPromptCard | null {
    return this.getDataDb().dream.answerPromptCard(questionId, answerText, dismiss);
  }

  listCaptureDigests(): CaptureDigestRecord[] {
    return this.getDataDb().dream.listCaptureDigests();
  }

  updateCaptureDigestStatus(
    digestId: string,
    status: 'pending_review' | 'digested' | 'dismissed',
  ): CaptureDigestRecord | null {
    return this.getDataDb().dream.updateCaptureDigestStatus(digestId, status);
  }

  searchWorkbench(
    rawQuery: string,
    options: { includeArchived?: boolean; pathPrefix?: string; excludingInbox?: boolean } = {},
  ): WorkbenchSearchResult {
    return queryWorkspace(this.getDataDb(), this.getIndexDb(), rawQuery, options);
  }

  rebuildIndex(reason = 'manual'): RebuildIndexResult {
    this.syncEpoch++;
    const indexDb = this.getIndexDb();
    const start = performance.now();
    indexDb.rebuild(reason);
    if (this.getDataDb().getMode() === 'real') {
      syncRealVault({
        vaultRoot: this.vaultPath,
        dataDb: this.getDataDb(),
        indexDb,
      });
    } else {
      this.syncDocsToIndex();
    }
    const elapsedMs = +(performance.now() - start).toFixed(2);
    return {
      elapsedMs,
      health: indexDb.getHealth(),
    };
  }

  async backupDataDb(): Promise<BackupResult> {
    const dataDb = this.getDataDb();
    const backupsDir = path.join(this.arkDir, 'backups');
    const dest = path.join(backupsDir, `data_${Date.now() + '_' + crypto.randomUUID()}.db`);
    const result = await dataDb.backupTo(dest);
    dataDb.appendActivity({
      actor: 'system',
      action: 'backup_data_db',
      targetId: path.basename(dest),
      payload: { sizeBytes: result.sizeBytes, verified: result.verified },
    });
    return result;
  }

  close(): void {
    this.mountEpoch++;
    this.syncEpoch++;
    this.activeRescanPromise = null;
    this.cachedCatalogExtras = null;
    this.recentSelfWrites.clear();
    this.briefCache.clear();
    this.indexDb?.close();
    this.dataDb?.close();
    this.indexDb = null;
    this.dataDb = null;
    this.vaultPath = '';
    this.arkDir = '';
  }
}
