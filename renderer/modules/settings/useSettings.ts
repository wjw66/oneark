import { ref, type Ref } from 'vue';
import type {
  AppStatePayload,
  ExternalEditor,
  LocaleCode,
  UiSnapshotInfo,
  WorkbenchSnapshot,
} from '../../../contracts';

export type SettingsActionKind =
  | null
  | 'resetDemo'
  | 'backup'
  | 'rebuildIndex'
  | 'uiSnapshot'
  | 'uiRollback'
  | 'uiReset';

interface Options {
  locale: Readonly<Ref<LocaleCode>>;
  showNotice: (
    text: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
  tr: (key: string, params?: Record<string, string | number>) => string;
  loadAll: () => Promise<void>;
  snapshots: Ref<UiSnapshotInfo[]>;
  snapshot: Ref<WorkbenchSnapshot | null>;
  appState: Ref<AppStatePayload | null>;
  displayNameDraft: Ref<string>;
  effectiveDisplayName: Readonly<Ref<string>>;
  resetTransientWorkspaceUiState: () => void;
  formatBytes: (bytes: number) => string;
}

export function useSettings({
  locale,
  showNotice,
  loadAll,
  snapshots,
  snapshot,
  appState,
  displayNameDraft,
  effectiveDisplayName,
  resetTransientWorkspaceUiState,
  formatBytes,
}: Options) {
  const settingsAction = ref<SettingsActionKind>(null);

  async function refreshUiSnapshots(): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.ui.listSnapshots();
    if (res.isSuccess && res.data) {
      snapshots.value = res.data;
    }
  }

  async function handleResetDemo(): Promise<void> {
    if (!window.oneark || settingsAction.value) return;
    settingsAction.value = 'resetDemo';
    try {
      const res = await window.oneark.workbench.resetDemo();
      if (!res.isSuccess) {
        showNotice(res.errorMsg || 'Failed to reset demo', { tone: 'error' });
        return;
      }
      resetTransientWorkspaceUiState();
      await loadAll();
      showNotice(locale.value === 'en-US' ? 'Demo data reset' : '演示数据已还原为初始状态');
    } finally {
      settingsAction.value = null;
    }
  }

  async function handleBackupData(): Promise<void> {
    if (!window.oneark || settingsAction.value) return;
    settingsAction.value = 'backup';
    try {
      const res = await window.oneark.workspace.backupDataDb();
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || 'Backup failed', { tone: 'error' });
        return;
      }
      const stateRes = await window.oneark.app.getState();
      if (stateRes.isSuccess && stateRes.data) {
        appState.value = stateRes.data;
      }
      showNotice(
        locale.value === 'en-US'
          ? `Business DB backed up (${formatBytes(res.data.sizeBytes)})`
          : `业务库在线备份成功（${formatBytes(res.data.sizeBytes)}）并校验通过`,
      );
    } finally {
      settingsAction.value = null;
    }
  }

  async function handleRebuildIndex(): Promise<void> {
    if (!window.oneark || settingsAction.value) return;
    settingsAction.value = 'rebuildIndex';
    try {
      const res = await window.oneark.workspace.rebuildIndex();
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || 'Rebuild failed', { tone: 'error' });
        return;
      }
      await loadAll();
      showNotice(
        locale.value === 'en-US'
          ? `Index rebuilt in ${res.data.elapsedMs} ms`
          : `检索索引库已重建（${res.data.elapsedMs} ms），业务库未受影响`,
      );
    } finally {
      settingsAction.value = null;
    }
  }

  async function handleCreateUiSnapshot(): Promise<void> {
    if (!window.oneark || settingsAction.value) return;
    settingsAction.value = 'uiSnapshot';
    try {
      const res = await window.oneark.ui.snapshot('workbench-manual');
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || 'Snapshot failed', { tone: 'error' });
        return;
      }
      await refreshUiSnapshots();
      showNotice(
        locale.value === 'en-US'
          ? `Saved UI snapshot ${res.data.snapshotId}`
          : `已保存界面快照 ${res.data.snapshotId}`,
      );
    } finally {
      settingsAction.value = null;
    }
  }

  async function handleRollbackSnapshot(id: string): Promise<void> {
    if (!window.oneark || settingsAction.value) return;
    settingsAction.value = 'uiRollback';
    try {
      const res = await window.oneark.ui.rollback(id);
      if (!res.isSuccess) showNotice(res.errorMsg || 'Rollback failed', { tone: 'error' });
    } finally {
      settingsAction.value = null;
    }
  }

  async function handleResetFactory(): Promise<void> {
    if (!window.oneark || settingsAction.value) return;
    settingsAction.value = 'uiReset';
    try {
      const res = await window.oneark.ui.resetFactory();
      if (!res.isSuccess) showNotice(res.errorMsg || 'Reset failed', { tone: 'error' });
    } finally {
      settingsAction.value = null;
    }
  }

  async function handleUpdatePref(patch: {
    closeToTray?: boolean;
    externalEditor?: ExternalEditor;
    locale?: LocaleCode;
    displayName?: string;
  }): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.app.updatePreferences(patch);
    if (res.isSuccess && res.data && appState.value) {
      appState.value = { ...appState.value, config: res.data };
      if (patch.displayName !== undefined && snapshot.value) {
        snapshot.value = { ...snapshot.value, displayName: res.data.displayName };
      }
      showNotice(res.data.locale === 'en-US' ? 'Preferences saved' : '偏好设置已保存');
    } else if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to save preferences', { tone: 'error' });
    }
  }

  async function handleSaveDisplayName(): Promise<void> {
    const clean = displayNameDraft.value.trim().slice(0, 32);
    displayNameDraft.value = clean;
    if (clean === effectiveDisplayName.value) return;
    await handleUpdatePref({ displayName: clean });
  }
  return {
    settingsAction,
    refreshUiSnapshots,
    handleResetDemo,
    handleBackupData,
    handleRebuildIndex,
    handleCreateUiSnapshot,
    handleRollbackSnapshot,
    handleResetFactory,
    handleUpdatePref,
    handleSaveDisplayName,
  };
}
