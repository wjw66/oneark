import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { FavoriteSnapshot } from '../contracts/favorites';
import type { ProjectVerificationCommand, ProjectVerificationView } from '../contracts/project-verification';
import type { ReadingReviewCommand, ReadingReviewView } from '../contracts/reading-review';
import type { DigestScheduleStatus } from '../contracts/digest-schedule';
import type {
  ApiResponse,
  AppConfig,
  AppStatePayload,
  BackupResult,
  CaptureDigestRecord,
  CreateVaultDocInput,
  CreateVaultFolderInput,
  CreateVaultFolderResult,
  DeleteTodoResult,
  DreamActivitySnapshot,
  DreamHandoffIngestResult,
  DreamPromptCard,
  DreamScanInboxResult,
  GoalChange,
  GoalCreateInput,
  GoalLinkInput,
  GoalOverview,
  GoalRecord,
  GoalUpdateInput,
  MilestoneCreateInput,
  MilestoneRecord,
  MilestoneUpdateInput,
  NotificationStatusPayload,
  OpenFileResult,
  PersonalMemorySnapshot,
  PreferencesPatch,
  QuickCaptureInput,
  QuickCaptureResult,
  ReaderSkinPack,
  RebuildIndexResult,
  ReminderFiredPayload,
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
  RemovalPreview,
  UiReadyPayload,
  UiSnapshotInfo,
  UpdateMemoryBlockInput,
  VaultChangeEvent,
  WorkbenchDoc,
  WorkbenchGoal,
  WorkbenchReflection,
  WorkbenchReview,
  WorkbenchSearchResult,
  WorkbenchSnapshot,
  WorkbenchTodo,
  WorkspaceHealth,
} from './types';

let workspaceId = '';
let taskVersions = new Map<string, number>();
function command(channel: string, data?: unknown, requestId?: string) {
  const task = data as { taskId?: string; subtaskId?: string; sourceTaskId?: string } | undefined;
  const id = task?.taskId ?? task?.subtaskId ?? task?.sourceTaskId;
  return ipcRenderer.invoke(channel, data, {
    workspaceId,
    requestId: requestId ?? crypto.randomUUID(),
    expectedVersion: id ? taskVersions.get(id) : undefined,
  });
}

const onearkBridge = {
  favorites: {
    list: (): Promise<ApiResponse<FavoriteSnapshot>> => command('favorites:list'),
    save: (input: FavoriteSnapshot): Promise<ApiResponse<FavoriteSnapshot>> => command('favorites:save', input),
    checkLink: (id: string, revision: string): Promise<ApiResponse<FavoriteSnapshot>> =>
      command('favorites:check-link', { id, revision }),
  },
  app: {
    getState: (): Promise<ApiResponse<AppStatePayload>> => ipcRenderer.invoke('app:get-state'),
    updatePreferences: (patch: PreferencesPatch): Promise<ApiResponse<AppConfig>> =>
      ipcRenderer.invoke('app:update-preferences', patch),
    resolveClose: (
      action: 'tray' | 'quit' | 'cancel',
      remember?: boolean,
    ): Promise<ApiResponse<AppConfig>> =>
      ipcRenderer.invoke('app:resolve-close', { action, remember: Boolean(remember) }),
    openUiDir: (): Promise<ApiResponse<{ opened: boolean; uiDir: string }>> =>
      ipcRenderer.invoke('app:open-ui-dir'),
    getNotificationStatus: (): Promise<ApiResponse<NotificationStatusPayload>> =>
      ipcRenderer.invoke('app:get-notification-status'),
    testNotification: (): Promise<ApiResponse<{ delivered: boolean; status: NotificationStatusPayload }>> =>
      ipcRenderer.invoke('app:test-notification'),
    openNotificationSettings: (): Promise<ApiResponse<{ opened: boolean }>> =>
      ipcRenderer.invoke('app:open-notification-settings'),
  },
  workspace: {
    choose: (): Promise<ApiResponse<WorkspaceHealth>> => ipcRenderer.invoke('workspace:choose'),
    open: (dirPath: string): Promise<ApiResponse<WorkspaceHealth>> =>
      ipcRenderer.invoke('workspace:open', { dirPath }),
    openDemo: (): Promise<ApiResponse<WorkspaceHealth>> => ipcRenderer.invoke('workspace:open-demo'),
    getHealth: (): Promise<ApiResponse<WorkspaceHealth | null>> => ipcRenderer.invoke('workspace:health'),
    rescan: (): Promise<ApiResponse<RescanResult>> => command('workspace:rescan'),
    getScanSummary: (): Promise<ApiResponse<ScanSummary | null>> =>
      ipcRenderer.invoke('workspace:scan-summary'),
    setContainerRole: (containerCode: string, role: SemanticRoleCode): Promise<ApiResponse<RescanResult>> =>
      command('workspace:set-container-role', { containerCode, role }),
    rebuildIndex: (): Promise<ApiResponse<RebuildIndexResult>> => command('workspace:rebuild-index'),
    backupDataDb: (): Promise<ApiResponse<BackupResult>> => command('workspace:backup-data'),
    openFile: (relPath: string, options?: { useDefault?: boolean }): Promise<ApiResponse<OpenFileResult>> =>
      ipcRenderer.invoke('workspace:open-file', {
        relPath,
        useDefault: Boolean(options?.useDefault),
      }),
    revealFile: (relPath: string): Promise<ApiResponse<{ revealed: boolean }>> =>
      ipcRenderer.invoke('workspace:reveal-file', { relPath }),
    chooseBriefDir: (): Promise<ApiResponse<{ canceled: boolean; dirs: string[] }>> =>
      command('workspace:choose-brief-dir'),
    addBriefDir: (dirPath: string): Promise<ApiResponse<{ dirs: string[] }>> =>
      command('workspace:add-brief-dir', { dirPath }),
    removeBriefDir: (relDir: string): Promise<ApiResponse<{ dirs: string[] }>> =>
      command('workspace:remove-brief-dir', { relDir }),
    openExternalUrl: (url: string): Promise<ApiResponse<{ opened: boolean }>> =>
      ipcRenderer.invoke('workspace:open-external-url', { url }),
    pickCaptureFiles: (): Promise<ApiResponse<{ canceled: boolean; filePaths: string[] }>> =>
      ipcRenderer.invoke('dialog:pick-capture-files'),
  },
  workbench: {
    bind: (id: string, versions: [string, number][]) => {
      workspaceId = id;
      taskVersions = new Map(versions);
    },
    createParent: (
      sourceTaskId: string,
      title: string,
    ): Promise<ApiResponse<{ parent: WorkbenchTodo; removedTaskId: string }>> =>
      command('workbench:create-parent', { sourceTaskId, title }),
    catalogChanges: (ids: string[]): Promise<ApiResponse<import('../contracts').CatalogUpdate>> =>
      command('workbench:catalog-changes', ids),
    body: (assetId: string): Promise<ApiResponse<string>> => command('workbench:body', { assetId }),
    getSnapshot: (): Promise<ApiResponse<WorkbenchSnapshot>> => ipcRenderer.invoke('workbench:get-snapshot'),
    listGoals: (): Promise<ApiResponse<GoalRecord[]>> => command('workbench:list-goals'),
    goalOverview: (): Promise<ApiResponse<GoalOverview>> => command('workbench:goal-overview'),
    listReadingReviews: (): Promise<ApiResponse<ReadingReviewView[]>> => command('workbench:list-reading-reviews'),
    readingReminders: (): Promise<ApiResponse<boolean>> => command('workbench:reading-reminders'),
    setReadingReminders: (enabled: boolean): Promise<ApiResponse<boolean>> =>
      command('workbench:set-reading-reminders', { enabled }),
    updateReadingReview: (input: ReadingReviewCommand, requestId?: string): Promise<ApiResponse<string>> =>
      command('workbench:update-reading-review', input, requestId),
    readingReviewSnapshot: (id: string, attemptId: string): Promise<ApiResponse<string>> =>
      command('workbench:reading-review-snapshot', { id, attemptId }),
    listProjectVerifications: (projectPath: string): Promise<ApiResponse<ProjectVerificationView[]>> =>
      command('workbench:list-project-verifications', { projectPath }),
    updateProjectVerification: (input: ProjectVerificationCommand, requestId?: string): Promise<ApiResponse<string>> =>
      command('workbench:update-project-verification', input, requestId),
    goalHistory: (goalId: string): Promise<ApiResponse<GoalChange[]>> =>
      command('workbench:goal-history', { goalId }),
    createGoal: (input: GoalCreateInput, requestId?: string): Promise<ApiResponse<GoalRecord>> =>
      command('workbench:create-goal', input, requestId),
    updateGoal: (input: GoalUpdateInput, requestId?: string): Promise<ApiResponse<GoalRecord>> =>
      command('workbench:update-goal', input, requestId),
    createMilestone: (input: MilestoneCreateInput, requestId?: string): Promise<ApiResponse<MilestoneRecord>> =>
      command('workbench:create-milestone', input, requestId),
    updateMilestone: (input: MilestoneUpdateInput): Promise<ApiResponse<MilestoneRecord>> =>
      command('workbench:update-milestone', input),
    setGoalLink: (input: GoalLinkInput): Promise<ApiResponse<boolean>> =>
      command('workbench:set-goal-link', input),
    setGoalFocus: (goalId: string, focused: boolean): Promise<ApiResponse<boolean>> =>
      command('workbench:set-goal-focus', { goalId, focused }),
    importLegacyGoal: (input: WorkbenchGoal): Promise<ApiResponse<GoalRecord>> =>
      command('workbench:import-legacy-goal', input),
    createQuickNote: (text: string): Promise<ApiResponse<WorkbenchDoc>> =>
      command('workbench:create-quick-note', { text }),
    createQuickCapture: (input: QuickCaptureInput): Promise<ApiResponse<QuickCaptureResult>> =>
      command('workbench:create-quick-capture', input),
    openBriefExternal: (briefId: string): Promise<ApiResponse<OpenFileResult>> =>
      ipcRenderer.invoke('workbench:open-brief-external', { briefId }),
    setDocRead: (assetId: string, read: boolean): Promise<ApiResponse<{ ok: boolean }>> =>
      command('workbench:set-doc-read', { assetId, read }),
    setDocsReadBatch: (
      entries: Array<{ assetId: string; status: 'read' | 'unread' | 'unknown' }>,
    ): Promise<ApiResponse<{ updated: number }>> =>
      command('workbench:set-docs-read-batch', { entries }),
    createTodo: (input: TodoCreateInput, requestId?: string): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:create-todo', input, requestId),
    updateTodo: (taskId: string, patch: TodoPatch): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:update-todo', { taskId, patch }),
    toggleTodo: (taskId: string): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:toggle-todo', { taskId }),
    deferTodo: (taskId: string, preset: TodoDeferPreset): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:defer-todo', { taskId, preset }),
    deleteTodo: (
      taskId: string,
      options?: { keepSubtasks?: boolean },
    ): Promise<ApiResponse<DeleteTodoResult>> =>
      command('workbench:delete-todo', {
        taskId,
        keepSubtasks: Boolean(options?.keepSubtasks),
      }),
    restoreTodo: (taskId: string): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:restore-todo', { taskId }),
    purgeDeletedTodo: (taskId: string): Promise<ApiResponse<{ purged: boolean }>> =>
      command('workbench:purge-deleted-todo', { taskId }),
    emptyDeletedTodos: (): Promise<ApiResponse<{ purgedCount: number }>> =>
      command('workbench:empty-deleted-todos'),
    promoteSubtask: (
      subtaskId: string,
    ): Promise<ApiResponse<{ parent: WorkbenchTodo; created: WorkbenchTodo }>> =>
      command('workbench:promote-subtask', { subtaskId }),
    addSubtask: (taskId: string, title: string): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:add-subtask', { taskId, title }),
    toggleSubtask: (subtaskId: string): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:toggle-subtask', { subtaskId }),
    deleteSubtask: (subtaskId: string): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:delete-subtask', { subtaskId }),
    reorderSubtasks: (
      taskId: string,
      orderedSubtaskIds: string[],
    ): Promise<ApiResponse<WorkbenchTodo>> =>
      command('workbench:reorder-subtasks', { taskId, orderedSubtaskIds }),
    attachTodoAsSubtask: (
      parentTaskId: string,
      sourceTaskId: string,
    ): Promise<ApiResponse<{ parent: WorkbenchTodo; removedTaskId: string }>> =>
      command('workbench:attach-todo-as-subtask', { parentTaskId, sourceTaskId }),
    decideReview: (
      reviewId: string,
      decision: 'accepted' | 'rejected',
    ): Promise<ApiResponse<{ ok: boolean }>> => command('workbench:decide-review', { reviewId, decision }),
    saveReflection: (answerText: string): Promise<ApiResponse<WorkbenchReflection>> =>
      command('workbench:save-reflection', { answerText }),
    search: (
      query: string,
      options?: { includeArchived?: boolean; excludingInbox?: boolean; pathPrefix?: string },
    ): Promise<ApiResponse<WorkbenchSearchResult>> =>
      ipcRenderer.invoke('workbench:search', {
        query,
        includeArchived: options?.includeArchived !== false,
        excludingInbox: !!options?.excludingInbox,
        pathPrefix: options?.pathPrefix ?? '',
      }),
    getMemory: (): Promise<ApiResponse<PersonalMemorySnapshot>> => ipcRenderer.invoke('workbench:get-memory'),
    updateMemoryBlock: (input: UpdateMemoryBlockInput): Promise<ApiResponse<PersonalMemorySnapshot>> =>
      command('workbench:update-memory-block', input),
    resetDemo: (): Promise<ApiResponse<WorkbenchSnapshot>> => command('workbench:reset-demo'),
  },
  docs: {
    createFolder: (input: CreateVaultFolderInput): Promise<ApiResponse<CreateVaultFolderResult>> =>
      command('docs:create-folder', input),
    create: (input: CreateVaultDocInput): Promise<ApiResponse<WorkbenchDoc>> =>
      command('docs:create', input),
    save: (input: SaveVaultDocInput): Promise<ApiResponse<SaveVaultDocResult>> =>
      command('docs:save', input),
    restoreRevision: (input: RestoreDocRevisionInput): Promise<ApiResponse<SaveVaultDocResult>> =>
      command('docs:restore-revision', input),
    toggleTask: (input: ToggleDocTaskInput): Promise<ApiResponse<SaveVaultDocResult>> =>
      command('docs:toggle-task', input),
    rename: (input: RenameVaultDocInput): Promise<ApiResponse<WorkbenchDoc>> =>
      command('docs:rename', input),
    renameFolder: (input: RenameVaultFolderInput): Promise<ApiResponse<RenameVaultFolderResult>> =>
      command('docs:rename-folder', input),
    previewRemoval: (assetId: string): Promise<ApiResponse<RemovalPreview>> =>
      command('docs:preview-removal', { assetId }),
    trash: (assetId: string, mode: 'platform' | 'local', token?: string): Promise<ApiResponse<TrashVaultDocResult>> =>
      command('docs:trash', { assetId, mode, token }),
    restore: (assetId: string, choose = false): Promise<ApiResponse<boolean>> =>
      command('docs:restore-removed', { assetId, choose }),
    clearTrash: (ids: string[]): Promise<ApiResponse<boolean>> => command('docs:clear-trash', { ids }),
    pasteImage: (input: SavePastedImageInput): Promise<ApiResponse<SavePastedImageResult>> =>
      command('docs:paste-image', input),
  },
  dream: {
    digestSchedule: (): Promise<ApiResponse<DigestScheduleStatus>> => command('dream:digest-schedule'),
    setDigestSchedule: (enabled: boolean): Promise<ApiResponse<DigestScheduleStatus>> =>
      command('dream:set-digest-schedule', { enabled }),
    getActivity: (): Promise<ApiResponse<DreamActivitySnapshot>> => ipcRenderer.invoke('dream:get-activity'),
    listReviews: (status?: ReviewStatus | 'all'): Promise<ApiResponse<WorkbenchReview[]>> =>
      ipcRenderer.invoke('dream:list-reviews', { status }),
    scanInbox: (): Promise<ApiResponse<DreamScanInboxResult>> => command('dream:scan-inbox'),
    importHandoff: (): Promise<ApiResponse<{ canceled: boolean; result: DreamHandoffIngestResult | null }>> =>
      command('dream:import-handoff'),
    decideReview: (input: ReviewDecisionInput): Promise<ApiResponse<ReviewDecisionResult>> =>
      command('dream:decide-review', input),
    rollbackReview: (reviewId: string): Promise<ApiResponse<WorkbenchReview>> =>
      command('dream:rollback-review', { reviewId }),
    answerPromptCard: (
      questionId: string,
      answerText: string,
      dismiss = false,
    ): Promise<ApiResponse<DreamPromptCard>> =>
      command('dream:answer-prompt-card', { questionId, answerText, dismiss }),
    listCaptureDigests: (): Promise<ApiResponse<CaptureDigestRecord[]>> =>
      ipcRenderer.invoke('dream:list-capture-digests'),
    updateCaptureDigest: (
      digestId: string,
      status: 'pending_review' | 'digested' | 'dismissed',
    ): Promise<ApiResponse<CaptureDigestRecord>> =>
      command('dream:update-capture-digest', { digestId, status }),
  },
  ui: {
    ready: (payload: UiReadyPayload): Promise<ApiResponse<{ ack: boolean }>> =>
      ipcRenderer.invoke('ui:ready', payload),
    snapshot: (reason?: string): Promise<ApiResponse<UiSnapshotInfo>> =>
      ipcRenderer.invoke('ui:snapshot', { reason: reason ?? 'manual' }),
    listSnapshots: (): Promise<ApiResponse<UiSnapshotInfo[]>> => ipcRenderer.invoke('ui:list-snapshots'),
    rollback: (snapshotId?: string): Promise<ApiResponse<UiSnapshotInfo>> =>
      ipcRenderer.invoke('ui:rollback', { snapshotId }),
    resetFactory: (): Promise<ApiResponse<{ backupSnapshotId: string | null; buildId: string }>> =>
      ipcRenderer.invoke('ui:reset-factory'),
    reload: (): Promise<ApiResponse<{ reloaded: boolean }>> => ipcRenderer.invoke('ui:reload'),
  },
  reader: {
    listSkins: (): Promise<ApiResponse<ReaderSkinPack[]>> => ipcRenderer.invoke('reader:list-skins'),
    importSkin: (): Promise<ApiResponse<{ canceled: boolean; skin: ReaderSkinPack | null; skins: ReaderSkinPack[] }>> =>
      ipcRenderer.invoke('reader:import-skin'),
    deleteSkin: (skinId: string): Promise<ApiResponse<ReaderSkinPack[]>> =>
      ipcRenderer.invoke('reader:delete-skin', { skinId }),
    openSkinsDir: (): Promise<ApiResponse<{ opened: boolean; dir: string }>> =>
      ipcRenderer.invoke('reader:open-skins-dir'),
  },
  utils: {
    getPathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },
  events: {
    onFocusReading: (handler: (workspaceId: string) => void): (() => void) => {
      const listener = (_evt: Electron.IpcRendererEvent, id: string) => handler(id);
      ipcRenderer.on('ui:focus-reading', listener);
      return () => ipcRenderer.removeListener('ui:focus-reading', listener);
    },
    onFocusSearch: (handler: () => void): (() => void) => {
      const listener = () => handler();
      ipcRenderer.on('ui:focus-search', listener);
      return () => ipcRenderer.removeListener('ui:focus-search', listener);
    },
    onWorkspaceUpdated: (handler: (health: WorkspaceHealth | null) => void): (() => void) => {
      const listener = (_evt: Electron.IpcRendererEvent, health: WorkspaceHealth | null) => handler(health);
      ipcRenderer.on('workspace:updated', listener);
      return () => ipcRenderer.removeListener('workspace:updated', listener);
    },
    onWorkspaceChanged: (handler: (event: VaultChangeEvent) => void): (() => void) => {
      const listener = (_evt: Electron.IpcRendererEvent, event: VaultChangeEvent) => handler(event);
      ipcRenderer.on('workspace:changed', listener);
      return () => ipcRenderer.removeListener('workspace:changed', listener);
    },
    onReminderFired: (handler: (payload: ReminderFiredPayload) => void): (() => void) => {
      const listener = (_evt: Electron.IpcRendererEvent, payload: ReminderFiredPayload) => handler(payload);
      ipcRenderer.on('reminder:fired', listener);
      return () => ipcRenderer.removeListener('reminder:fired', listener);
    },
    onFocusTodo: (handler: (taskId: string) => void): (() => void) => {
      const listener = (_evt: Electron.IpcRendererEvent, taskId: string) => handler(taskId);
      ipcRenderer.on('ui:focus-todo', listener);
      return () => ipcRenderer.removeListener('ui:focus-todo', listener);
    },
    onOpenWebTab: (handler: (payload: { url: string; title?: string }) => void): (() => void) => {
      const listener = (_evt: Electron.IpcRendererEvent, payload: { url: string; title?: string }) =>
        handler(payload);
      ipcRenderer.on('webview:open-url-in-tab', listener);
      return () => ipcRenderer.removeListener('webview:open-url-in-tab', listener);
    },
    onCloseRequested: (handler: () => void): (() => void) => {
      const listener = () => handler();
      ipcRenderer.on('ui:request-close-choice', listener);
      return () => ipcRenderer.removeListener('ui:request-close-choice', listener);
    },
  },
};

export type OneArkBridge = typeof onearkBridge;

contextBridge.exposeInMainWorld('oneark', onearkBridge);
