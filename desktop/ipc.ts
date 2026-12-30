import path from 'node:path';
import { executeTask, taskOperations } from '../core/modules/tasks/service';
import type {
  CommandContext,
  GoalCreateInput,
  GoalLinkInput,
  GoalUpdateInput,
  MilestoneCreateInput,
  MilestoneUpdateInput,
  WorkbenchGoal,
} from '../contracts';
import { dialog, ipcMain, shell } from 'electron';
import { StorageError } from './storage/data-db';
import { FavoriteStoreError, readFavorites, withFavoriteSources, writeFavorites } from '../core/modules/favorites/store';
import { checkFavoriteLink } from '../core/modules/favorites/link-check';
import { digestScheduleStatus, setDigestSchedule } from '../core/modules/dream/digest-schedule';
import type { FavoriteSnapshot } from '../contracts/favorites';
import type { ProjectVerificationCommand } from '../contracts/project-verification';
import { listProjectVerifications, updateProjectVerification } from '../core/modules/verification/project-verification';
import type { ReadingReviewCommand } from '../contracts/reading-review';
import { listReadingReviews, readingRemindersEnabled, readingReviewSnapshot, setReadingReminders,
  updateReadingReview } from '../core/modules/reader/reading-review';
import type { WorkspaceStore } from './storage/workspace-store';
import {
  fail,
  ok,
  type AppConfig,
  type AppStatePayload,
  type CreateVaultDocInput,
  type CreateVaultFolderInput,
  type NotificationStatusPayload,
  type PreferencesPatch,
  type QuickCaptureInput,
  type RenameVaultDocInput,
  type RenameVaultFolderInput,
  type RestoreDocRevisionInput,
  type ReviewDecisionInput,
  type ReviewStatus,
  type SavePastedImageInput,
  type SaveVaultDocInput,
  type SemanticRoleCode,
  type ToggleDocTaskInput,
  type UiReadyPayload,
  type UpdateMemoryBlockInput,
  type WorkspaceHealth,
} from './types';
import { getOneArkHomeDir } from './config';
import {
  deleteReaderSkin,
  ensureReaderSkinsDir,
  importReaderSkin,
  listReaderSkins,
} from '../core/modules/reader/skins';
import { normalizeLocale } from './vault/codes';
import { ExternalOpenError, openWithPreferredEditor, revealInFileManager } from './vault/opener';
import {
  UiSecurityError,
  createUiSnapshot,
  getActiveUiDir,
  listUiSnapshots,
  resetUiToFactory,
  resolveVaultFilePath,
  rollbackUiSnapshot,
} from './ui-manager';

export interface IpcRuntimeContext {
  getConfig: () => AppConfig;
  getAppVersion: () => string;
  getActiveBuildId: () => string;
  getWorkspaceError: () => { code: string; message: string } | null;
  getFactoryUiDir: () => string;
  store: WorkspaceStore;
  updatePreferences: (patch: PreferencesPatch) => AppConfig;
  chooseAndOpenWorkspace: () => Promise<{
    cancelled: boolean;
    health?: WorkspaceHealth;
    error?: { code: string; message: string };
  }>;
  openWorkspaceAt: (dirPath: string) => Promise<WorkspaceHealth>;
  openDemoWorkspace: () => Promise<WorkspaceHealth>;
  markUiReady: (payload: UiReadyPayload) => void;
  reloadUi: () => void;
  waitForWorkspaceBoot?: () => Promise<void>;
  resolveWindowClose?: (action: 'tray' | 'quit' | 'cancel', remember: boolean) => AppConfig;
  getNotificationStatus?: () => NotificationStatusPayload;
  sendTestNotification?: () => { delivered: boolean; status: NotificationStatusPayload };
}

function errorResponse(err: unknown, fallbackCode: string) {
  if (err instanceof StorageError || err instanceof UiSecurityError || err instanceof ExternalOpenError
      || err instanceof FavoriteStoreError) {
    return fail(err.code, err.message);
  }
  return fail(fallbackCode, err instanceof Error ? err.message : String(err));
}

export function registerIpcHandlers(ctx: IpcRuntimeContext): void {
  const ensureBooted = async () => {
    if (ctx.waitForWorkspaceBoot) {
      await ctx.waitForWorkspaceBoot();
    }
  };

  function scoped<T>(
    channel: string,
    handler: (event: Electron.IpcMainInvokeEvent, body: T, command: CommandContext) => unknown,
  ) {
    ipcMain.handle(channel, async (event, body, command: CommandContext) => {
      await ensureBooted();
      if (
        !command?.workspaceId ||
        !ctx.store.isOpen() ||
        command.workspaceId !== ctx.store.getDataDb().getWorkspaceId()
      )
        return fail('WORKSPACE_CHANGED', '工作空间已变化，请刷新后重试');
      try {
        if (
          ['workbench:set-doc-read', 'workbench:decide-review', 'workbench:save-reflection'].includes(channel)
        ) {
          return ctx.store.getDataDb().execute({ ...command, actor: 'user' }, channel, body, () => {
            const response = handler(event, body, command) as ReturnType<typeof ok>;
            if (!response.isSuccess)
              throw new StorageError(response.errorCode || 'COMMAND_FAILED', response.errorMsg || '提交失败');
            return response;
          });
        }
        return handler(event, body, command);
      } catch (error) {
        return errorResponse(error, 'COMMAND_FAILED');
      }
    });
  }
  const listFavorites = () => withFavoriteSources(readFavorites(ctx.store.getVaultPath()), ctx.store.getDataDb());
  scoped('favorites:list', () => ok(listFavorites()));
  scoped<FavoriteSnapshot>('favorites:save', (_event, input) => {
    if (ctx.store.isReadOnly()) return fail('READ_ONLY', '知识库为只读，无法修改收藏');
    const db = ctx.store.getDataDb();
    return ok(withFavoriteSources(writeFavorites(ctx.store.getVaultPath(), input, db), db));
  });
  const activeFavoriteChecks = new Set<string>();
  const MAX_CONCURRENT_LINK_CHECKS = 4;
  scoped<{ id: string; revision: string }>('favorites:check-link', async (_event, body, command) => {
    if (ctx.store.isReadOnly()) return fail('READ_ONLY', '知识库为只读，无法记录检查');
    const checkKey = `${command.workspaceId}:${String(body?.id ?? '')}`;
    if (activeFavoriteChecks.has(checkKey)) return fail('LINK_CHECK_BUSY', '该网址正在检查中');
    if (activeFavoriteChecks.size >= MAX_CONCURRENT_LINK_CHECKS) {
      return fail('LINK_CHECK_BUSY', '并发网址检查已达上限，请稍后重试');
    }
    const vault = ctx.store.getVaultPath();
    activeFavoriteChecks.add(checkKey);
    try {
      const snapshot = readFavorites(vault);
      if (body?.revision !== snapshot.revision) return fail('FAVORITES_CHANGED', '收藏已变化，请刷新后重试');
      const item = snapshot.items.find(row => row.id === body.id);
      if (item?.kind !== 'url') return fail('LINK_NOT_FOUND', '找不到这条网址收藏');
      const linkCheck = await checkFavoriteLink(item.url);
      if (!ctx.store.isOpen() || ctx.store.getVaultPath() !== vault ||
        ctx.store.getDataDb().getWorkspaceId() !== command.workspaceId || ctx.store.isReadOnly()) {
        return fail('WORKSPACE_CHANGED', '工作空间已变化，请刷新后重试');
      }
      const latest = readFavorites(vault);
      const latestItem = latest.items.find(row => row.id === body.id);
      if (latestItem?.kind !== 'url') return fail('LINK_NOT_FOUND', '找不到这条网址收藏');
      latestItem.linkCheck = linkCheck;
      return ok(withFavoriteSources(writeFavorites(vault, latest), ctx.store.getDataDb()));
    } catch (error) {
      return errorResponse(error, 'LINK_CHECK_FAILED');
    } finally {
      activeFavoriteChecks.delete(checkKey);
    }
  });
  ipcMain.handle('app:get-state', async () => {
    await ensureBooted();
    const payload: AppStatePayload = {
      config: ctx.getConfig(),
      platform: process.platform,
      appVersion: ctx.getAppVersion(),
      activeBuildId: ctx.getActiveBuildId(),
      workspace: ctx.store.getHealth(),
      workspaceError: ctx.getWorkspaceError(),
    };
    return ok(payload);
  });

  ipcMain.handle(
    'app:resolve-close',
    (_evt, body: { action?: 'tray' | 'quit' | 'cancel'; remember?: boolean }) => {
      try {
        const action = body?.action === 'tray' || body?.action === 'quit' ? body.action : 'cancel';
        const remember = Boolean(body?.remember);
        const nextCfg = ctx.resolveWindowClose ? ctx.resolveWindowClose(action, remember) : ctx.getConfig();
        return ok(nextCfg);
      } catch (err) {
        return errorResponse(err, 'RESOLVE_CLOSE_FAILED');
      }
    },
  );

  ipcMain.handle('app:update-preferences', (_evt, body: PreferencesPatch) => {
    try {
      const patch: PreferencesPatch = {};
      if (body && typeof body === 'object') {
        if (
          body.closeBehavior === 'ask' ||
          body.closeBehavior === 'tray' ||
          body.closeBehavior === 'quit'
        ) {
          patch.closeBehavior = body.closeBehavior;
        }
        if (typeof body.closeToTray === 'boolean') {
          patch.closeToTray = body.closeToTray;
        }
        if (
          body.externalEditor === 'typora' ||
          body.externalEditor === 'obsidian' ||
          body.externalEditor === 'default'
        ) {
          patch.externalEditor = body.externalEditor;
        }
        if (typeof body.globalHotkey === 'string' && body.globalHotkey.trim()) {
          patch.globalHotkey = body.globalHotkey.trim();
        }
        if (body.locale === 'zh-CN' || body.locale === 'en-US') {
          patch.locale = normalizeLocale(body.locale);
        }
        if (typeof body.displayName === 'string') {
          patch.displayName = body.displayName.trim().slice(0, 32);
        }
      }
      const next = ctx.updatePreferences(patch);
      return ok(next);
    } catch (err) {
      return errorResponse(err, 'UPDATE_PREFERENCES_FAILED');
    }
  });

  ipcMain.handle('app:open-ui-dir', async () => {
    const target = getActiveUiDir(ctx.getConfig().uiDir);
    const errText = await shell.openPath(target);
    if (errText) {
      return fail('OPEN_DIR_FAILED', errText);
    }
    return ok({ opened: true, uiDir: target });
  });

  ipcMain.handle('app:get-notification-status', () => {
    const status: NotificationStatusPayload = ctx.getNotificationStatus
      ? ctx.getNotificationStatus()
      : { supported: false, permissionHint: 'unsupported', lastError: '' };
    return ok(status);
  });

  ipcMain.handle('app:test-notification', () => {
    if (!ctx.sendTestNotification) {
      return ok({
        delivered: false,
        status: { supported: false, permissionHint: 'unsupported', lastError: 'Scheduler unavailable' },
      });
    }
    return ok(ctx.sendTestNotification());
  });

  ipcMain.handle('app:open-notification-settings', async () => {
    try {
      if (process.platform === 'darwin') {
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.notifications');
        return ok({ opened: true });
      }
      return fail('UNSUPPORTED_PLATFORM', 'System notification settings shortcut is only available on macOS');
    } catch (err) {
      return errorResponse(err, 'OPEN_SETTINGS_FAILED');
    }
  });

  ipcMain.handle('workspace:choose', async () => {
    const res = await ctx.chooseAndOpenWorkspace();
    if (res.cancelled) {
      return fail('CANCELLED', '用户取消了目录选择');
    }
    if (res.error) {
      return fail(res.error.code, res.error.message);
    }
    return ok(res.health!);
  });

  ipcMain.handle('workspace:open', async (_evt, body: { dirPath?: string }) => {
    try {
      const dirPath = String(body?.dirPath ?? '').trim();
      const health = await ctx.openWorkspaceAt(dirPath);
      return ok(health);
    } catch (err) {
      return errorResponse(err, 'WORKSPACE_OPEN_FAILED');
    }
  });

  ipcMain.handle('workspace:open-demo', async () => {
    try {
      const health = await ctx.openDemoWorkspace();
      return ok(health);
    } catch (err) {
      return errorResponse(err, 'DEMO_OPEN_FAILED');
    }
  });

  ipcMain.handle('workspace:health', async () => {
    await ensureBooted();
    return ok(ctx.store.getHealth());
  });

  scoped('workspace:rescan', async () => {
    try {
      return ok(await ctx.store.rescanInBackground());
    } catch (err) {
      return errorResponse(err, 'WORKSPACE_RESCAN_FAILED');
    }
  });

  ipcMain.handle('workspace:scan-summary', async () => {
    await ensureBooted();
    try {
      return ok(ctx.store.getScanSummary());
    } catch (err) {
      return errorResponse(err, 'SCAN_SUMMARY_FAILED');
    }
  });

  scoped(
    'workspace:set-container-role',
    (_evt, body: { containerCode?: string; role?: SemanticRoleCode }) => {
      try {
        const code = String(body?.containerCode ?? '').trim();
        const role = body?.role;
        const allowed: SemanticRoleCode[] = [
          'personal',
          'areas',
          'projects',
          'archive',
          'inbox',
          'custom',
          'root',
        ];
        if (!code || !role || !allowed.includes(role)) {
          return fail('INVALID_CONTAINER_ROLE', '目录标识或语义角色无效');
        }
        return ok(ctx.store.setContainerRole(code, role));
      } catch (err) {
        return errorResponse(err, 'SET_CONTAINER_ROLE_FAILED');
      }
    },
  );

  scoped('workspace:rebuild-index', () => {
    try {
      const result = ctx.store.rebuildIndex('manual');
      return ok(result);
    } catch (err) {
      return errorResponse(err, 'INDEX_REBUILD_FAILED');
    }
  });

  scoped('workspace:backup-data', async () => {
    try {
      const result = await ctx.store.backupDataDb();
      return ok(result);
    } catch (err) {
      return errorResponse(err, 'DATA_BACKUP_FAILED');
    }
  });

  ipcMain.handle('workspace:open-file', async (_evt, body: { relPath?: string; useDefault?: boolean }) => {
    try {
      const vaultRoot = ctx.store.getVaultPath();
      const relPath = String(body?.relPath ?? '').trim();
      const realTarget = resolveVaultFilePath(vaultRoot, relPath);
      const preferred = ctx.getConfig().externalEditor;
      const result = await openWithPreferredEditor(realTarget, preferred, {
        useDefault: Boolean(body?.useDefault),
      });
      return ok(result);
    } catch (err) {
      return errorResponse(err, 'OPEN_FAILED');
    }
  });

  ipcMain.handle('workspace:reveal-file', (_evt, body: { relPath?: string }) => {
    try {
      const vaultRoot = ctx.store.getVaultPath();
      const relPath = String(body?.relPath ?? '').trim();
      const realTarget = resolveVaultFilePath(vaultRoot, relPath);
      revealInFileManager(realTarget);
      return ok({ revealed: true });
    } catch (err) {
      return errorResponse(err, 'REVEAL_FAILED');
    }
  });

  scoped('workspace:choose-brief-dir', async () => {
    try {
      const vaultRoot = ctx.store.getVaultPath();
      if (!vaultRoot) return fail('WORKSPACE_NOT_OPEN', '尚未挂载知识库');
      const result = await dialog.showOpenDialog({
        title: '选择晨报 / 资讯来源目录',
        defaultPath: vaultRoot,
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths.length) {
        return ok({ canceled: true, dirs: ctx.store.getWorkbenchSnapshot(false).briefSourceDirs });
      }
      if (vaultRoot !== ctx.store.getVaultPath())
        return fail('WORKSPACE_CHANGED', '目录选择期间工作空间已变化');
      const dirs = ctx.store.addBriefSourceDir(result.filePaths[0]);
      return ok({ canceled: false, dirs });
    } catch (err) {
      return errorResponse(err, 'CHOOSE_BRIEF_DIR_FAILED');
    }
  });

  scoped('workspace:add-brief-dir', (_evt, body: { dirPath?: string }) => {
    try {
      const dirs = ctx.store.addBriefSourceDir(String(body?.dirPath ?? ''));
      return ok({ dirs });
    } catch (err) {
      return errorResponse(err, 'ADD_BRIEF_DIR_FAILED');
    }
  });

  scoped('workspace:remove-brief-dir', (_evt, body: { relDir?: string }) => {
    try {
      const dirs = ctx.store.removeBriefSourceDir(String(body?.relDir ?? ''));
      return ok({ dirs });
    } catch (err) {
      return errorResponse(err, 'REMOVE_BRIEF_DIR_FAILED');
    }
  });

  ipcMain.handle('workspace:open-external-url', async (_evt, body: { url?: string }) => {
    try {
      const raw = String(body?.url ?? '').trim();
      const parsed = new URL(raw);
      if (
        parsed.protocol !== 'http:' &&
        parsed.protocol !== 'https:' &&
        parsed.protocol !== 'mailto:'
      ) {
        return fail('INVALID_URL', '仅支持打开 http/https/mailto 链接。');
      }
      await shell.openExternal(parsed.toString());
      return ok({ opened: true });
    } catch (err) {
      return errorResponse(err, 'OPEN_URL_FAILED');
    }
  });

  ipcMain.handle('dialog:pick-capture-files', async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: '选择要保存到随手记的文件',
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled) return ok({ canceled: true, filePaths: [] as string[] });
      return ok({ canceled: false, filePaths: result.filePaths });
    } catch (err) {
      return errorResponse(err, 'PICK_FILES_FAILED');
    }
  });

  // Workbench data operations (all persisted in SQLite dual-db)
  scoped('workbench:catalog-changes', (_event, ids: string[]) => {
    try {
      return ok(ctx.store.getCatalogUpdate(ids));
    } catch (error) {
      return errorResponse(error, 'CATALOG_QUERY_FAILED');
    }
  });
  scoped('workbench:body', (_event, body: { assetId: string }) => {
    try {
      return ok(ctx.store.getDocumentBody(body.assetId));
    } catch (error) {
      return errorResponse(error, 'DOC_READ_FAILED');
    }
  });
  ipcMain.handle('workbench:get-snapshot', async () => {
    await ensureBooted();
    try {
      return ok(ctx.store.getWorkbenchSnapshot(false));
    } catch (err) {
      return errorResponse(err, 'WORKBENCH_SNAPSHOT_FAILED');
    }
  });

  scoped('workbench:list-goals', () => ok(ctx.store.getDataDb().goals.list()));
  scoped('workbench:goal-overview', () => ok(ctx.store.getDataDb().goals.overview()));
  scoped('workbench:list-reading-reviews', () => ok(listReadingReviews(ctx.store.getDataDb())));
  scoped('workbench:reading-reminders', () => ok(readingRemindersEnabled(ctx.store.getDataDb())));
  scoped<{ enabled: boolean }>('workbench:set-reading-reminders', (_evt, body) => {
    if (ctx.store.isReadOnly()) return fail('READ_ONLY', '知识库为只读，无法修改提醒');
    if (typeof body?.enabled !== 'boolean') return fail('INVALID_READING_REVIEW', '请选择启用或停用提醒');
    return ok(setReadingReminders(ctx.store.getDataDb(), body.enabled));
  });
  scoped('workbench:reading-review-snapshot', (_evt, body: { id: string; attemptId: string }) =>
    ok(readingReviewSnapshot(ctx.store.getDataDb(), body?.id, body?.attemptId)),
  );
  scoped('workbench:update-reading-review', (_evt, body: ReadingReviewCommand, context) => {
    if (ctx.store.isReadOnly()) return fail('READ_ONLY', '知识库为只读，无法保存回顾。');
    return ok(updateReadingReview(ctx.store.getDataDb(), ctx.store.getVaultPath(), { ...context, actor: 'user' }, body));
  });
  scoped('workbench:list-project-verifications', (_evt, body: { projectPath: string }) =>
    ok(listProjectVerifications(ctx.store.getDataDb(), body?.projectPath)),
  );
  scoped('workbench:update-project-verification', (_evt, body: ProjectVerificationCommand, context) => {
    if (ctx.store.isReadOnly()) return fail('READ_ONLY', '知识库为只读，无法保存项目验证。');
    return ok(updateProjectVerification(ctx.store.getDataDb(), { ...context, actor: 'user' }, body));
  });
  scoped('workbench:goal-history', (_evt, body: { goalId: string }) =>
    ok(ctx.store.getDataDb().goals.history(body?.goalId)),
  );
  scoped('workbench:create-goal', (_evt, body: GoalCreateInput, context) =>
    ok(ctx.store.getDataDb().goals.create({ ...context, actor: 'user' }, body)),
  );
  scoped('workbench:update-goal', (_evt, body: GoalUpdateInput, context) =>
    ok(ctx.store.getDataDb().goals.update({ ...context, actor: 'user' }, body)),
  );
  scoped('workbench:create-milestone', (_evt, body: MilestoneCreateInput, context) =>
    ok(ctx.store.getDataDb().goals.createMilestone({ ...context, actor: 'user' }, body)),
  );
  scoped('workbench:update-milestone', (_evt, body: MilestoneUpdateInput, context) =>
    ok(ctx.store.getDataDb().goals.updateMilestone({ ...context, actor: 'user' }, body)),
  );
  scoped('workbench:set-goal-link', (_evt, body: GoalLinkInput, context) =>
    ok(ctx.store.getDataDb().goals.setLink({ ...context, actor: 'user' }, body)),
  );
  scoped('workbench:set-goal-focus', (_evt, body: { goalId: string; focused: boolean }, context) =>
    ok(ctx.store.getDataDb().goals.setFocus({ ...context, actor: 'user' }, body?.goalId, body?.focused)),
  );
  scoped('workbench:import-legacy-goal', (_evt, body: WorkbenchGoal, context) =>
    ok(ctx.store.getDataDb().goals.importLegacy({ ...context, actor: 'user' }, body)),
  );

  scoped('workbench:create-quick-note', (_evt, body: { text?: string }) => {
    try {
      return ok(ctx.store.createQuickNote(String(body?.text ?? '')));
    } catch (err) {
      return errorResponse(err, 'CREATE_QUICK_NOTE_FAILED');
    }
  });

  scoped('workbench:create-quick-capture', async (_evt, body: QuickCaptureInput, command) => {
    try {
      const kind =
        body?.kind === 'link' || body?.kind === 'file' || body?.kind === 'image' ? body.kind : 'text';
      const result = await ctx.store.createQuickCaptureAsync(
        {
          requestId: String(body?.requestId ?? ''),
          kind,
          text: typeof body?.text === 'string' ? body.text : '',
          url: typeof body?.url === 'string' ? body.url : '',
          title: typeof body?.title === 'string' ? body.title : '',
          sourceFilePaths: Array.isArray(body?.sourceFilePaths)
            ? body.sourceFilePaths.map((p) => String(p))
            : [],
          imageDataUrl: typeof body?.imageDataUrl === 'string' ? body.imageDataUrl : undefined,
          imageMimeType: typeof body?.imageMimeType === 'string' ? body.imageMimeType : undefined,
        },
        { deferIndex: true },
      );
      if (!ctx.store.isOpen() || ctx.store.getDataDb().getWorkspaceId() !== command.workspaceId) {
        return fail('WORKSPACE_CHANGED', '工作空间已变化，请刷新后重试');
      }
      return ok(result);
    } catch (err) {
      return errorResponse(err, 'CREATE_QUICK_CAPTURE_FAILED');
    }
  });

  ipcMain.handle('workbench:open-brief-external', async (_evt, body: { briefId?: string }) => {
    try {
      const relPath = ctx.store.getBriefFileRelPath(String(body?.briefId ?? ''));
      if (!relPath) return fail('BRIEF_NOT_FOUND', '仅本地磁盘真实晨报支持外部打开。');
      const vaultRoot = ctx.store.getVaultPath();
      const realTarget = resolveVaultFilePath(vaultRoot, relPath);
      const res = await openWithPreferredEditor(realTarget, 'default', { useDefault: true });
      return ok(res);
    } catch (err) {
      return errorResponse(err, 'OPEN_BRIEF_FAILED');
    }
  });

  scoped('workbench:set-doc-read', (_evt, body: { assetId?: string; read?: boolean }) => {
    try {
      ctx.store.setDocReadStatus(String(body?.assetId ?? ''), Boolean(body?.read));
      return ok({ ok: true });
    } catch (err) {
      return errorResponse(err, 'SET_DOC_READ_FAILED');
    }
  });

  scoped(
    'workbench:set-docs-read-batch',
    (_evt, body: { entries?: Array<{ assetId?: string; status?: 'read' | 'unread' | 'unknown' }> }) => {
      try {
        const raw = Array.isArray(body?.entries) ? body.entries : [];
        const entries = raw
          .filter((e) => typeof e?.assetId === 'string' && e.assetId.length > 0)
          .map((e) => ({
            assetId: String(e.assetId),
            status: (e.status === 'read' || e.status === 'unread' ? e.status : 'unknown') as
              | 'read'
              | 'unread'
              | 'unknown',
          }));
        const updated = ctx.store.setDocsReadBatch(entries);
        return ok({ updated });
      } catch (err) {
        return errorResponse(err, 'SET_DOCS_READ_BATCH_FAILED');
      }
    },
  );

  for (const op of taskOperations) {
    ipcMain.handle('workbench:' + op, async (_event, input, context: CommandContext) => {
      await ensureBooted();
      try {
        return ok(executeTask(ctx.store.getDataDb(), { ...context, actor: 'user' }, op, input));
      } catch (error) {
        return errorResponse(error, 'TASK_COMMAND_FAILED');
      }
    });
  }

  scoped(
    'workbench:decide-review',
    (_evt, body: { reviewId?: string; decision?: 'accepted' | 'rejected' }) => {
      try {
        const decision = body?.decision;
        if (decision !== 'accepted' && decision !== 'rejected')
          return fail('INVALID_DECISION', '审批动作无效');
        ctx.store.decideReview(String(body?.reviewId ?? ''), decision);
        return ok({ ok: true });
      } catch (err) {
        return errorResponse(err, 'DECIDE_REVIEW_FAILED');
      }
    },
  );

  scoped('workbench:save-reflection', (_evt, body: { answerText?: string }) => {
    try {
      return ok(ctx.store.saveReflection(String(body?.answerText ?? '')));
    } catch (err) {
      return errorResponse(err, 'SAVE_REFLECTION_FAILED');
    }
  });

  ipcMain.handle(
    'workbench:search',
    async (
      _evt,
      body: { query?: string; includeArchived?: boolean; excludingInbox?: boolean; pathPrefix?: string },
    ) => {
      await ensureBooted();
      try {
        return ok(
          ctx.store.searchWorkbench(String(body?.query ?? ''), {
            includeArchived: body?.includeArchived !== false,
            excludingInbox: !!body?.excludingInbox,
            pathPrefix: typeof body?.pathPrefix === 'string' ? body.pathPrefix : '',
          }),
        );
      } catch (err) {
        return errorResponse(err, 'WORKBENCH_SEARCH_FAILED');
      }
    },
  );

  ipcMain.handle('workbench:get-memory', async () => {
    await ensureBooted();
    try {
      return ok(ctx.store.getPersonalMemory());
    } catch (err) {
      return errorResponse(err, 'GET_MEMORY_FAILED');
    }
  });

  scoped('workbench:update-memory-block', (_evt, body: UpdateMemoryBlockInput) => {
    try {
      return ok(
        ctx.store.updateMemoryBlock({
          docId: String(body?.docId ?? ''),
          relPath: String(body?.relPath ?? ''),
          expectedHash: String(body?.expectedHash ?? ''),
          expectedMtimeMs: Number(body?.expectedMtimeMs ?? 0),
          startLine: Number(body?.startLine ?? -1),
          endLine: Number(body?.endLine ?? -1),
          headingLevel: body?.headingLevel === 3 ? 3 : body?.headingLevel === 2 ? 2 : undefined,
          newTitle: typeof body?.newTitle === 'string' ? body.newTitle : undefined,
          newBody: String(body?.newBody ?? ''),
        }),
      );
    } catch (err) {
      return errorResponse(err, 'UPDATE_MEMORY_BLOCK_FAILED');
    }
  });

  scoped('workbench:reset-demo', () => {
    try {
      return ok(ctx.store.resetDemoData());
    } catch (err) {
      return errorResponse(err, 'RESET_DEMO_FAILED');
    }
  });

  // M4-04 (022-document-editor): Document authoring & vault file lifecycle IPC handlers
  scoped('docs:create-folder', (_evt, body: CreateVaultFolderInput) => {
    try {
      return ok(
        ctx.store.createVaultFolder({
          parentRelPath: typeof body?.parentRelPath === 'string' ? body.parentRelPath : '',
          folderName: String(body?.folderName ?? ''),
        }),
      );
    } catch (err) {
      return errorResponse(err, 'CREATE_FOLDER_FAILED');
    }
  });

  scoped('docs:create', (_evt, body: CreateVaultDocInput) => {
    try {
      return ok(
        ctx.store.createVaultDoc({
          dirRelPath: typeof body?.dirRelPath === 'string' ? body.dirRelPath : '',
          fileName: String(body?.fileName ?? ''),
          ext: body?.ext === 'txt' ? 'txt' : 'md',
          initialBody: typeof body?.initialBody === 'string' ? body.initialBody : '',
          autoRename: Boolean(body?.autoRename),
        }),
      );
    } catch (err) {
      return errorResponse(err, 'CREATE_DOC_FAILED');
    }
  });

  scoped('docs:save', (_evt, body: SaveVaultDocInput) => {
    try {
      return ok(
        ctx.store.saveVaultDoc({
          assetId: String(body?.assetId ?? ''),
          content: typeof body?.content === 'string' ? body.content : '',
          expectedMtimeMs:
            typeof body?.expectedMtimeMs === 'number' && Number.isFinite(body.expectedMtimeMs)
              ? body.expectedMtimeMs
              : undefined,
          expectedHash: typeof body?.expectedHash === 'string' ? body.expectedHash : undefined,
          sessionBaselineHash:
            typeof body?.sessionBaselineHash === 'string' ? body.sessionBaselineHash : undefined,
          forceOverwrite: Boolean(body?.forceOverwrite),
        }),
      );
    } catch (err) {
      return errorResponse(err, 'SAVE_DOC_FAILED');
    }
  });

  scoped('docs:restore-revision', (_evt, body: RestoreDocRevisionInput) => {
    try {
      return ok(
        ctx.store.restoreDocRevision({
          assetId: String(body?.assetId ?? ''),
          revisionHash: String(body?.revisionHash ?? ''),
        }),
      );
    } catch (err) {
      return errorResponse(err, 'RESTORE_REVISION_FAILED');
    }
  });

  scoped('docs:toggle-task', (_evt, body: ToggleDocTaskInput) => {
    try {
      return ok(
        ctx.store.toggleDocTask({
          assetId: String(body?.assetId ?? ''),
          taskIndex: Number(body?.taskIndex ?? -1),
          checked: Boolean(body?.checked),
          expectedMtimeMs:
            typeof body?.expectedMtimeMs === 'number' ? body.expectedMtimeMs : undefined,
          expectedHash: typeof body?.expectedHash === 'string' ? body.expectedHash : undefined,
        }),
      );
    } catch (err) {
      return errorResponse(err, 'TOGGLE_DOC_TASK_FAILED');
    }
  });

  scoped('docs:rename', (_evt, body: RenameVaultDocInput) => {
    try {
      return ok(
        ctx.store.renameVaultDoc({
          assetId: String(body?.assetId ?? ''),
          newName: String(body?.newName ?? ''),
          targetDirRelPath:
            typeof body?.targetDirRelPath === 'string' ? body.targetDirRelPath : undefined,
        }),
      );
    } catch (err) {
      return errorResponse(err, 'RENAME_DOC_FAILED');
    }
  });

  scoped('docs:rename-folder', (_evt, body: RenameVaultFolderInput) => {
    try {
      return ok(
        ctx.store.renameVaultFolder({
          folderRelPath: String(body?.folderRelPath ?? ''),
          newFolderName: String(body?.newFolderName ?? ''),
        }),
      );
    } catch (err) {
      return errorResponse(err, 'RENAME_FOLDER_FAILED');
    }
  });

  scoped('docs:preview-removal', (_, body: { assetId: string }) => ok(ctx.store.previewRemoval(body.assetId)));
  scoped('docs:trash', async (_, body: { assetId: string; mode: 'platform' | 'local'; token?: string }) => {
    try {
      return ok(await ctx.store.removeDocument(body.assetId, body.mode, body.token, file => shell.trashItem(file)));
    } catch (err) {
      return errorResponse(err, 'TRASH_DOC_FAILED');
    }
  });
  scoped('docs:restore-removed', async (_, body: { assetId: string; choose?: boolean }, command) => {
    try {
      let selected: string | undefined;
      if (body.choose) {
        const picked = await dialog.showOpenDialog({ properties: ['openFile'], defaultPath: ctx.store.getVaultPath() });
        if (picked.canceled || !picked.filePaths[0]) return ok(false);
        if (ctx.store.getDataDb().getWorkspaceId() !== command.workspaceId) return fail('WORKSPACE_CHANGED', '知识库已变化。');
        selected = picked.filePaths[0];
      }
      ctx.store.restoreDocument(body.assetId, selected);
      return ok(true);
    } catch (err) {
      return errorResponse(err, 'RESTORE_DOC_FAILED');
    }
  });
  scoped('docs:clear-trash', (_, body: { ids: string[] }) => {
    ctx.store.clearDocumentTrash(body.ids);
    return ok(true);
  });

  scoped('docs:paste-image', (_evt, body: SavePastedImageInput) => {
    try {
      return ok(
        ctx.store.savePastedImage({
          docAssetId: String(body?.docAssetId ?? ''),
          dataUrl: String(body?.dataUrl ?? ''),
          mimeType: typeof body?.mimeType === 'string' ? body.mimeType : undefined,
        }),
      );
    } catch (err) {
      return errorResponse(err, 'PASTE_IMAGE_FAILED');
    }
  });

  // M2-01 Dream handoff, review proposals & activity center
  scoped('dream:digest-schedule', () => ok(digestScheduleStatus(ctx.store.getDataDb())));
  scoped<{ enabled: boolean }>('dream:set-digest-schedule', (_event, body) => {
    if (ctx.store.isReadOnly()) return fail('READ_ONLY', '知识库为只读，无法修改定时归纳');
    if (typeof body?.enabled !== 'boolean') return fail('INVALID_DREAM_SCHEDULE', '请选择启用或暂停归纳');
    return ok(setDigestSchedule(ctx.store.getDataDb(), body.enabled));
  });
  ipcMain.handle('dream:get-activity', async () => {
    await ensureBooted();
    try {
      return ok(ctx.store.getDreamActivitySnapshot());
    } catch (err) {
      return errorResponse(err, 'DREAM_ACTIVITY_FAILED');
    }
  });

  ipcMain.handle('dream:list-reviews', async (_evt, body?: { status?: ReviewStatus | 'all' }) => {
    await ensureBooted();
    try {
      return ok(ctx.store.listAllReviews(body?.status));
    } catch (err) {
      return errorResponse(err, 'DREAM_LIST_REVIEWS_FAILED');
    }
  });

  scoped('dream:scan-inbox', () => {
    try {
      return ok(ctx.store.scanDreamHandoffInbox());
    } catch (err) {
      return errorResponse(err, 'DREAM_SCAN_INBOX_FAILED');
    }
  });

  scoped('dream:import-handoff', async () => {
    try {
      const vaultRoot = ctx.store.getVaultPath();
      if (!vaultRoot) return fail('WORKSPACE_NOT_OPEN', '尚未挂载知识库');
      const picked = await dialog.showOpenDialog({
        title: '导入 Agent 交接包（JSON）',
        defaultPath: vaultRoot,
        properties: ['openFile'],
        filters: [{ name: 'JSON 交接包', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePaths.length) {
        return ok({ canceled: true, result: null });
      }
      if (vaultRoot !== ctx.store.getVaultPath()) {
        return fail('WORKSPACE_CHANGED', '选择文件期间工作空间已变化');
      }
      const result = ctx.store.importDreamHandoffFile(picked.filePaths[0]);
      return ok({ canceled: false, result });
    } catch (err) {
      return errorResponse(err, 'DREAM_IMPORT_HANDOFF_FAILED');
    }
  });

  scoped('dream:decide-review', (_evt, body: ReviewDecisionInput) => {
    try {
      return ok(
        ctx.store.decideReviewProposal({
          reviewId: String(body?.reviewId ?? ''),
          action: body?.action,
          editedSuggestion: typeof body?.editedSuggestion === 'string' ? body.editedSuggestion : undefined,
          decisionNote: typeof body?.decisionNote === 'string' ? body.decisionNote : undefined,
        }),
      );
    } catch (err) {
      return errorResponse(err, 'DREAM_DECIDE_REVIEW_FAILED');
    }
  });

  scoped('dream:rollback-review', (_evt, body: { reviewId?: string }) => {
    try {
      return ok(ctx.store.rollbackReviewProposal(String(body?.reviewId ?? '')));
    } catch (err) {
      return errorResponse(err, 'DREAM_ROLLBACK_REVIEW_FAILED');
    }
  });

  scoped(
    'dream:answer-prompt-card',
    (_evt, body: { questionId?: string; answerText?: string; dismiss?: boolean }) => {
      try {
        const card = ctx.store.answerDreamPromptCard(
          String(body?.questionId ?? ''),
          String(body?.answerText ?? ''),
          Boolean(body?.dismiss),
        );
        if (!card) return fail('PROMPT_CARD_NOT_FOUND', '未找到对应问题卡');
        return ok(card);
      } catch (err) {
        return errorResponse(err, 'DREAM_ANSWER_PROMPT_FAILED');
      }
    },
  );

  ipcMain.handle('dream:list-capture-digests', async () => {
    await ensureBooted();
    try {
      return ok(ctx.store.listCaptureDigests());
    } catch (err) {
      return errorResponse(err, 'DREAM_LIST_DIGESTS_FAILED');
    }
  });

  scoped(
    'dream:update-capture-digest',
    (_evt, body: { digestId?: string; status?: 'pending_review' | 'digested' | 'dismissed' }) => {
      try {
        const status =
          body?.status === 'digested' || body?.status === 'dismissed' ? body.status : 'pending_review';
        const updated = ctx.store.updateCaptureDigestStatus(String(body?.digestId ?? ''), status);
        if (!updated) return fail('DIGEST_NOT_FOUND', '未找到随手记归纳记录');
        return ok(updated);
      } catch (err) {
        return errorResponse(err, 'DREAM_UPDATE_DIGEST_FAILED');
      }
    },
  );

  // UI escape hatch & snapshots
  ipcMain.handle('ui:ready', (_evt, payload: UiReadyPayload) => {
    ctx.markUiReady(payload);
    return ok({ ack: true });
  });

  ipcMain.handle('ui:snapshot', (_evt, body: { reason?: string }) => {
    try {
      const cfg = ctx.getConfig();
      const snap = createUiSnapshot(cfg.uiDir, cfg.uiSnapshotsDir, body?.reason ?? 'manual');
      return ok(snap);
    } catch (err) {
      return errorResponse(err, 'SNAPSHOT_FAILED');
    }
  });

  ipcMain.handle('ui:list-snapshots', () => {
    return ok(listUiSnapshots(ctx.getConfig().uiSnapshotsDir));
  });

  ipcMain.handle('ui:rollback', (_evt, body: { snapshotId?: string }) => {
    try {
      const cfg = ctx.getConfig();
      const restored = rollbackUiSnapshot(cfg.uiDir, cfg.uiSnapshotsDir, body?.snapshotId);
      ctx.reloadUi();
      return ok(restored);
    } catch (err) {
      return errorResponse(err, 'ROLLBACK_FAILED');
    }
  });

  ipcMain.handle('ui:reset-factory', () => {
    try {
      const cfg = ctx.getConfig();
      const result = resetUiToFactory(ctx.getFactoryUiDir(), cfg.uiDir, cfg.uiSnapshotsDir);
      ctx.reloadUi();
      return ok(result);
    } catch (err) {
      return errorResponse(err, 'RESET_FAILED');
    }
  });

  ipcMain.handle('ui:reload', () => {
    ctx.reloadUi();
    return ok({ reloaded: true });
  });

  // M2-04 (BL-008): Declarative CSS reader theme packs (strictly scoped to Markdown reader)
  const getSkinsDir = () => path.join(getOneArkHomeDir(), 'reader-themes');

  ipcMain.handle('reader:list-skins', () => {
    try {
      return ok(listReaderSkins(getSkinsDir()));
    } catch (err) {
      return errorResponse(err, 'LIST_SKINS_FAILED');
    }
  });

  ipcMain.handle('reader:import-skin', async () => {
    try {
      const picked = await dialog.showOpenDialog({
        title: '导入 Markdown 阅读器皮肤（.css）',
        properties: ['openFile'],
        filters: [{ name: 'CSS 皮肤文件', extensions: ['css'] }],
      });
      if (picked.canceled || !picked.filePaths.length) {
        return ok({ canceled: true, skin: null, skins: listReaderSkins(getSkinsDir()) });
      }
      const res = importReaderSkin(getSkinsDir(), picked.filePaths[0]);
      return ok({ canceled: false, ...res });
    } catch (err) {
      return errorResponse(err, 'IMPORT_SKIN_FAILED');
    }
  });

  ipcMain.handle('reader:delete-skin', (_evt, body: { skinId?: string }) => {
    try {
      return ok(deleteReaderSkin(getSkinsDir(), String(body?.skinId ?? '')));
    } catch (err) {
      return errorResponse(err, 'DELETE_SKIN_FAILED');
    }
  });

  ipcMain.handle('reader:open-skins-dir', async () => {
    try {
      const dir = ensureReaderSkinsDir(getSkinsDir());
      await shell.openPath(dir);
      return ok({ opened: true, dir });
    } catch (err) {
      return errorResponse(err, 'OPEN_SKINS_DIR_FAILED');
    }
  });
}
