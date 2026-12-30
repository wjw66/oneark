import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import type {
  BackupResult,
  DataDbHealth,
  FileTypeCode,
  ReadStatusCode,
  SemanticRoleCode,
  WorkspaceMode,
} from '../types';

import { TaskRepository } from './tasks-repository';
import { AssetRepository } from './assets-repository';
import { WorkbenchQueries } from './workbench-repository';
import { DemoSeeder } from './demo-repository';
import { DreamRepository } from './dream-repository';
import { GoalRepository } from './goals-repository';
import { StorageError } from './errors';
import { checkVersion, migrate, DATA_SCHEMA_VERSION } from './migrations';
export { StorageError, DATA_SCHEMA_VERSION };
export interface AssetStateRecord {
  assetId: string;
  readStatus: ReadStatusCode;
  readPosition: string | null;
  importance: 'normal' | 'key' | 'reference' | 'timely';
  temperature: 'active' | 'normal' | 'cold';
  updatedAt: string;
}

export interface PersistedAssetRecord {
  assetId: string;
  relPath: string;
  title: string;
  containerCode: string;
  containerLabel: string;
  semanticRole: SemanticRoleCode;
  fileTypeCode: FileTypeCode;
  sizeBytes: number;
  mtimeMs: number;
  fsIno: string;
  fingerprint: string;
  body: string;
  hasBody?: boolean;
  isInbox: boolean;
  isMissing: boolean;
  excluded?: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  displayTimeHint?: string;
}

export class DataDb {
  readonly dbPath: string;
  private db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string, initialMode: WorkspaceMode = 'real') {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    let instance: DatabaseSync;
    try {
      instance = new DatabaseSync(dbPath);
    } catch (err) {
      throw new StorageError(
        'DATA_DB_OPEN_FAILED',
        `无法打开业务库 ${dbPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.db = instance;
    this.tasks = new TaskRepository(this.db, this);
    this.assets = new AssetRepository(this.db, this);
    this.workbench = new WorkbenchQueries(this.db, this);
    this.demo = new DemoSeeder(this.db, this);
    this.dream = new DreamRepository(this.db, this);
    this.goals = new GoalRepository(this.db, this);

    try {
      const checkRow = this.db.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
      if (checkRow?.quick_check !== 'ok') {
        this.close();
        throw new StorageError(
          'DATA_DB_CORRUPTED',
          '业务库 .ark/data.db 校验未通过，已停止写入以保护数据，请从备份恢复。',
        );
      }

      const previousVersion = checkVersion(this.db);
      if (previousVersion !== undefined && previousVersion < DATA_SCHEMA_VERSION) {
        const dir = path.join(path.dirname(dbPath), 'backups');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const snapshot = path.join(dir, 'pre-v' + DATA_SCHEMA_VERSION + '-' + crypto.randomUUID() + '.db');
        this.db.prepare('VACUUM INTO ?').run(snapshot);
        const verify = new DatabaseSync(snapshot, { readOnly: true });
        try {
          if (
            verify.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok' ||
            checkVersion(verify) !== previousVersion
          ) {
            throw new StorageError('MIGRATION_BACKUP_FAILED', '升级前备份校验失败');
          }
        } finally {
          verify.close();
        }
      }
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
      `);

      this.transaction(() =>
        migrate(this.db, initialMode, this.getMetaValue.bind(this), this.setMetaValue.bind(this)),
      );
    } catch (err) {
      this.close();
      if (err instanceof StorageError) throw err;
      throw new StorageError(
        'DATA_DB_INIT_FAILED',
        `初始化业务库失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Detect commits made by another connection while scanning outside the write lock.
  changeVersion(): number {
    return Number(this.db.prepare('PRAGMA data_version').get()?.data_version);
  }

  transaction<T>(action: () => T): T {
    this.ensureOpen();
    if (this.depth) return action();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const value = action();
      this.db.exec('COMMIT');
      return value;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth--;
    }
  }
  private depth = 0;
  private actor?: string;

  execute<T>(
    ctx: import('../../contracts').CommandContext,
    operation: string,
    input: unknown,
    run: () => T,
  ): T {
    if (!ctx.workspaceId || ctx.workspaceId !== this.getWorkspaceId())
      throw new StorageError('WORKSPACE_CHANGED', '工作空间已变化，请刷新');
    if (!ctx.requestId || typeof ctx.requestId !== 'string' || ctx.requestId.length > 160)
      throw new StorageError('INVALID_REQUEST', '缺少有效请求标识');
    const digest = crypto
      .createHash('sha256')
      .update(JSON.stringify([ctx.actor, operation, input, ctx.expectedVersion]))
      .digest('hex');
    return this.transaction(() => {
      const prior = this.db
        .prepare('SELECT digest, result FROM command_receipts WHERE request_id=?')
        .get(ctx.requestId);
      if (prior) {
        if (prior.digest !== digest) throw new StorageError('REQUEST_CONFLICT', '请求标识已用于另一操作');
        return JSON.parse(String(prior.result)).value as T;
      }
      this.actor = ctx.actor;
      try {
        const value = run();
        this.db
          .prepare('INSERT INTO command_receipts VALUES (?,?,?,?)')
          .run(ctx.requestId, digest, JSON.stringify({ value }), new Date().toISOString());
        return value;
      } finally {
        this.actor = undefined;
      }
    });
  }

  readonly goals: GoalRepository;
  private readonly tasks: TaskRepository;
  getTodoById(...args: Parameters<TaskRepository['getTodoById']>) {
    return this.tasks.getTodoById(...args);
  }
  listTodos(...args: Parameters<TaskRepository['listTodos']>) {
    return this.tasks.listTodos(...args);
  }
  listDeletedTodos(...args: Parameters<TaskRepository['listDeletedTodos']>) {
    return this.tasks.listDeletedTodos(...args);
  }
  createTodo(...args: Parameters<TaskRepository['createTodo']>) {
    return this.transaction(() => this.tasks.createTodo(...args));
  }
  updateTodo(...args: Parameters<TaskRepository['updateTodo']>) {
    return this.transaction(() => this.tasks.updateTodo(...args));
  }
  toggleTodo(...args: Parameters<TaskRepository['toggleTodo']>) {
    return this.transaction(() => this.tasks.toggleTodo(...args));
  }
  deferTodo(...args: Parameters<TaskRepository['deferTodo']>) {
    return this.transaction(() => this.tasks.deferTodo(...args));
  }
  deleteTodo(...args: Parameters<TaskRepository['deleteTodo']>) {
    return this.transaction(() => this.tasks.deleteTodo(...args));
  }
  restoreTodo(...args: Parameters<TaskRepository['restoreTodo']>) {
    return this.transaction(() => this.tasks.restoreTodo(...args));
  }
  purgeDeletedTodo(...args: Parameters<TaskRepository['purgeDeletedTodo']>) {
    return this.transaction(() => this.tasks.purgeDeletedTodo(...args));
  }
  emptyDeletedTodos(...args: Parameters<TaskRepository['emptyDeletedTodos']>) {
    return this.transaction(() => this.tasks.emptyDeletedTodos(...args));
  }
  promoteSubtaskToTodo(...args: Parameters<TaskRepository['promoteSubtaskToTodo']>) {
    return this.transaction(() => this.tasks.promoteSubtaskToTodo(...args));
  }
  addSubtask(...args: Parameters<TaskRepository['addSubtask']>) {
    return this.transaction(() => this.tasks.addSubtask(...args));
  }
  toggleSubtask(...args: Parameters<TaskRepository['toggleSubtask']>) {
    return this.transaction(() => this.tasks.toggleSubtask(...args));
  }
  deleteSubtask(...args: Parameters<TaskRepository['deleteSubtask']>) {
    return this.transaction(() => this.tasks.deleteSubtask(...args));
  }
  reorderSubtasks(...args: Parameters<TaskRepository['reorderSubtasks']>) {
    return this.transaction(() => this.tasks.reorderSubtasks(...args));
  }
  attachTodoAsSubtask(...args: Parameters<TaskRepository['attachTodoAsSubtask']>) {
    return this.transaction(() => this.tasks.attachTodoAsSubtask(...args));
  }
  claimDueReminders(...args: Parameters<TaskRepository['claimDueReminders']>) {
    return this.transaction(() => this.tasks.claimDueReminders(...args));
  }
  readonly assets: AssetRepository;
  listDiskAssets(...args: Parameters<AssetRepository['listDiskAssets']>) {
    return this.assets.listDiskAssets(...args);
  }
  listAllActiveAssets(...args: Parameters<AssetRepository['listAllActiveAssets']>) {
    return this.assets.listAllActiveAssets(...args);
  }
  applyDiskSyncBatch(...args: Parameters<AssetRepository['applyDiskSyncBatch']>) {
    return this.assets.applyDiskSyncBatch(...args);
  }
  saveScanSummary(...args: Parameters<AssetRepository['saveScanSummary']>) {
    return this.assets.saveScanSummary(...args);
  }
  getScanSummary(...args: Parameters<AssetRepository['getScanSummary']>) {
    return this.assets.getScanSummary(...args);
  }
  saveContainersCache(...args: Parameters<AssetRepository['saveContainersCache']>) {
    return this.assets.saveContainersCache(...args);
  }
  getContainerCounts() {
    return this.assets.getContainerCounts();
  }
  countActiveAssets() {
    return this.assets.countActiveAssets();
  }
  getContainersCache(...args: Parameters<AssetRepository['getContainersCache']>) {
    return this.assets.getContainersCache(...args);
  }
  listDocs(...args: Parameters<AssetRepository['listDocs']>) {
    return this.assets.listDocs(...args);
  }
  getDocPreviewMeta(...args: Parameters<AssetRepository['getDocPreviewMeta']>) {
    return this.assets.getDocPreviewMeta(...args);
  }
  getDocBodyById(...args: Parameters<AssetRepository['getDocBodyById']>) {
    return this.assets.getDocBodyById(...args);
  }
  findDocByCaptureRequestId(...args: Parameters<AssetRepository['findDocByCaptureRequestId']>) {
    return this.assets.findDocByCaptureRequestId(...args);
  }
  createQuickCaptureRecord(...args: Parameters<AssetRepository['createQuickCaptureRecord']>) {
    return this.assets.createQuickCaptureRecord(...args);
  }
  getBriefSourceDirs(...args: Parameters<AssetRepository['getBriefSourceDirs']>) {
    return this.assets.getBriefSourceDirs(...args);
  }
  setBriefSourceDirs(...args: Parameters<AssetRepository['setBriefSourceDirs']>) {
    return this.assets.setBriefSourceDirs(...args);
  }
  setDocReadStatus(...args: Parameters<AssetRepository['setDocReadStatus']>) {
    return this.transaction(() => this.assets.setDocReadStatus(...args));
  }
  setDocsReadBatch(...args: Parameters<AssetRepository['setDocsReadBatch']>) {
    return this.transaction(() => this.assets.setDocsReadBatch(...args));
  }
  updateDocBodyAndStats(...args: Parameters<AssetRepository['updateDocBodyAndStats']>) {
    return this.transaction(() => this.assets.updateDocBodyAndStats(...args));
  }
  upsertAssetState(...args: Parameters<AssetRepository['upsertAssetState']>) {
    return this.assets.upsertAssetState(...args);
  }
  getAssetState(...args: Parameters<AssetRepository['getAssetState']>) {
    return this.assets.getAssetState(...args);
  }
  private readonly workbench: WorkbenchQueries;
  listPendingReviews(...args: Parameters<WorkbenchQueries['listPendingReviews']>) {
    return this.workbench.listPendingReviews(...args);
  }
  decideReview(...args: Parameters<WorkbenchQueries['decideReview']>) {
    return this.transaction(() => this.workbench.decideReview(...args));
  }
  saveReflection(...args: Parameters<WorkbenchQueries['saveReflection']>) {
    return this.transaction(() => this.workbench.saveReflection(...args));
  }
  getReflection(...args: Parameters<WorkbenchQueries['getReflection']>) {
    return this.workbench.getReflection(...args);
  }
  getSampleDay() {
    return this.workbench.getSampleDay();
  }
  getWorkbenchSnapshot(...args: Parameters<WorkbenchQueries['getWorkbenchSnapshot']>) {
    return this.workbench.getWorkbenchSnapshot(...args);
  }
  private readonly demo: DemoSeeder;
  seedDemoData(...args: Parameters<DemoSeeder['seedDemoData']>) {
    return this.demo.seedDemoData(...args);
  }
  readonly dream: DreamRepository;
  ensureOpen(): void {
    if (this.closed) {
      throw new StorageError('DATA_DB_CLOSED', '业务库连接已关闭');
    }
  }

  isClosed(): boolean {
    return this.closed;
  }

  getMetaValue(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM workspace_meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  setMetaValue(key: string, value: string, now = new Date().toISOString()): void {
    this.db
      .prepare(
        `INSERT INTO workspace_meta(key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, now);
  }

  getWorkspaceId(): string {
    this.ensureOpen();
    return this.getMetaValue('workspace_id') ?? '';
  }

  getMode(): WorkspaceMode {
    this.ensureOpen();
    return this.getMetaValue('workspace_mode') === 'demo' ? 'demo' : 'real';
  }

  getSchemaVersion(): number {
    this.ensureOpen();
    return Number(this.getMetaValue('schema_version') ?? DATA_SCHEMA_VERSION);
  }

  getBaselineEstablishedAt(): string | null {
    this.ensureOpen();
    return this.getMetaValue('baseline_established_at');
  }

  isDemoSeeded(): boolean {
    this.ensureOpen();
    return this.getMetaValue('demo_seeded_v3') === '1';
  }

  getUserDisplayName(): string {
    const raw = this.getSetting<unknown>('user_display_name');
    return typeof raw === 'string' ? raw.trim().slice(0, 32) : '';
  }

  setUserDisplayName(name: string): string {
    const clean = typeof name === 'string' ? name.trim().slice(0, 32) : '';
    this.setSetting('user_display_name', clean);
    return clean;
  }

  setSetting(key: string, value: unknown): void {
    this.ensureOpen();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO kv_settings(key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now);
  }

  deleteSetting(key: string): void {
    this.ensureOpen();
    this.db.prepare('DELETE FROM kv_settings WHERE key = ?').run(key);
  }

  getSetting<T = unknown>(key: string): T | null {
    this.ensureOpen();
    const row = this.db.prepare('SELECT value_json FROM kv_settings WHERE key = ?').get(key) as
      | { value_json?: string }
      | undefined;
    if (typeof row?.value_json !== 'string') return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  appendActivity(input: {
    actor: string;
    action: string;
    targetId?: string | null;
    payload?: unknown;
  }): string {
    this.ensureOpen();
    const eventId = `evt_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO activity_log(event_id, actor, action, target_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        this.actor ?? input.actor,
        input.action,
        input.targetId ?? null,
        input.payload === undefined ? null : JSON.stringify(input.payload),
        now,
      );
    return eventId;
  }

  getHealth(): DataDbHealth {
    this.ensureOpen();
    const count = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as {
        c?: number;
      };
      return Number(row?.c ?? 0);
    };
    const journalRow = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    const sizeBytes = fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;

    return {
      path: this.dbPath,
      schemaVersion: this.getSchemaVersion(),
      sizeBytes,
      assetStateCount: count('asset_state'),
      settingsCount: count('kv_settings'),
      activityCount: count('activity_log'),
      journalMode: journalRow?.journal_mode ?? 'unknown',
    };
  }

  async backupTo(destPath: string): Promise<BackupResult> {
    this.ensureOpen();
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpDest = `${destPath}.${process.pid}.tmp`;
    if (fs.existsSync(tmpDest)) {
      fs.rmSync(tmpDest, { force: true });
    }

    try {
      await backup(this.db, tmpDest);
      fs.renameSync(tmpDest, destPath);
    } catch (err) {
      if (fs.existsSync(tmpDest)) {
        fs.rmSync(tmpDest, { force: true });
      }
      throw new StorageError(
        'DATA_DB_BACKUP_FAILED',
        `在线备份业务库失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let verified = false;
    let verifyDb: DatabaseSync | null = null;
    try {
      verifyDb = new DatabaseSync(destPath, { readOnly: true });
      const checkRow = verifyDb.prepare('PRAGMA quick_check(1)').get() as
        | { quick_check?: string }
        | undefined;
      const wsRow = verifyDb.prepare("SELECT value FROM workspace_meta WHERE key = 'workspace_id'").get() as
        | { value?: string }
        | undefined;
      verified = checkRow?.quick_check === 'ok' && wsRow?.value === this.getWorkspaceId();
    } finally {
      verifyDb?.close();
    }

    if (!verified) {
      throw new StorageError('DATA_DB_BACKUP_INVALID', '业务库备份校验未通过');
    }

    return {
      backupPath: destPath,
      sizeBytes: fs.statSync(destPath).size,
      createdAt: new Date().toISOString(),
      verified,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // Ignore already-closed handle.
    }
  }
}
