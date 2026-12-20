import type { ComputedRef, Ref } from 'vue';
import type {
  AppStatePayload,
  LocaleCode,
  NotificationStatusPayload,
  SemanticRoleCode,
  VaultChangeEvent,
  WorkbenchDoc,
  WorkbenchSnapshot,
  WorkspaceHealth,
} from '../../../contracts';
import type { PageEntry, PrimaryView } from '../../app/navigation';

export function useDocumentActions(options: {
  locale: ComputedRef<LocaleCode>;
  isDemo: ComputedRef<boolean>;
  workspace: ComputedRef<WorkspaceHealth | null>;
  docs: ComputedRef<WorkbenchDoc[]>;
  snapshot: Ref<WorkbenchSnapshot | null>;
  appState: Ref<AppStatePayload | null>;
  notificationStatus: Ref<NotificationStatusPayload | null>;
  busy: Ref<boolean>;
  rescanning: Ref<boolean>;
  activePrimaryView: Ref<PrimaryView>;
  currentPage: ComputedRef<PageEntry | null>;
  searchOpen: Ref<boolean>;
  runSearch: () => Promise<void> | void;
  openPage: (entry: PageEntry) => void;
  loadAll: () => Promise<void>;
  loadPersonalMemory: () => Promise<void>;
  loadDreamState: () => Promise<void>;
  resetTransientWorkspaceUiState: () => void;
  showNotice: (
    text: string,
    opts?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
  tr: (key: string, params?: Record<string, string | number>) => string;
  getReaderRefs: () => {
    frozenReaderDoc: Ref<WorkbenchDoc | null>;
    externalChangeNotice: Ref<{ kind: 'modified' | 'deleted' | 'renamed'; newRelPath?: string } | null>;
  };
}) {
  const {
    locale,
    isDemo,
    workspace,
    docs,
    snapshot,
    appState,
    notificationStatus,
    busy,
    rescanning,
    activePrimaryView,
    currentPage,
    searchOpen,
    runSearch,
    openPage,
    loadAll,
    loadPersonalMemory,
    loadDreamState,
    resetTransientWorkspaceUiState,
    showNotice,
    tr,
    getReaderRefs,
  } = options;

  async function openExternalUrl(url: string): Promise<void> {
    if (!window.oneark || !url) return;
    const res = await window.oneark.workspace.openExternalUrl(url);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to open URL', { tone: 'error' });
    }
  }

  async function openDoc(
    doc: WorkbenchDoc,
    opts: Pick<PageEntry, 'highlightTerms' | 'point' | 'fragment'> = {},
  ): Promise<void> {
    const { frozenReaderDoc, externalChangeNotice } = getReaderRefs();
    const wasUnread = doc.readStatus === 'unread';
    frozenReaderDoc.value = { ...doc };
    externalChangeNotice.value = null;
    openPage({
      kind: 'document',
      docId: doc.assetId,
      justReadDocId: wasUnread ? doc.assetId : undefined,
      point: opts.point,
      fragment: opts.fragment,
      highlightTerms: opts.highlightTerms?.length ? [...opts.highlightTerms] : undefined,
    });
    if (doc.readStatus !== 'read' && window.oneark) {
      const prev = doc.readStatus;
      const liveDoc = docs.value.find((d) => d.assetId === doc.assetId);
      doc.readStatus = 'read';
      if (liveDoc) liveDoc.readStatus = 'read';
      if (frozenReaderDoc.value && frozenReaderDoc.value.assetId === doc.assetId) {
        frozenReaderDoc.value.readStatus = 'read';
      }
      const res = await window.oneark.workbench.setDocRead(doc.assetId, true);
      if (!res.isSuccess) {
        doc.readStatus = prev;
        if (liveDoc) liveDoc.readStatus = prev;
        if (frozenReaderDoc.value && frozenReaderDoc.value.assetId === doc.assetId) {
          frozenReaderDoc.value.readStatus = prev;
        }
        showNotice(res.errorMsg || 'Failed to update read status', { tone: 'error' });
      }
    }
  }

  async function openDocById(docId: string): Promise<void> {
    const target = docs.value.find((d) => d.assetId === docId);
    if (target) await openDoc(target);
  }

  async function openDocExternally(relPath: string, useDefault = false): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.openFile(relPath, { useDefault });
    if (!res.isSuccess) {
      if (res.errorCode === 'EDITOR_NOT_FOUND' && !useDefault) {
        showNotice(res.errorMsg || 'Preferred external editor is not installed', {
          tone: 'error',
          actionLabel: tr('btn.openWithDefault'),
          onAction: () => void openDocExternally(relPath, true),
        });
        return;
      }
      showNotice(res.errorMsg || 'Failed to open external file', { tone: 'error' });
    }
  }

  function openDocByRelPath(relPath: string): void {
    const norm = relPath.replaceAll('\\', '/').replace(/^\/+/, '');
    const hit = docs.value.find((d) => d.relPath.replaceAll('\\', '/').replace(/^\/+/, '') === norm);
    if (hit) {
      void openDoc(hit);
    } else if (!isDemo.value && norm) {
      void openDocExternally(norm);
    }
  }

  async function revealDocInFinder(relPath: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.revealFile(relPath);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to reveal file', { tone: 'error' });
    }
  }

  async function setDocReadState(assetId: string, read: boolean): Promise<void> {
    const { frozenReaderDoc } = getReaderRefs();
    const target = docs.value.find((d) => d.assetId === assetId);
    if (!target || !window.oneark) return;
    const prev = target.readStatus;
    const nextStatus = read ? 'read' : 'unread';
    target.readStatus = nextStatus;
    if (frozenReaderDoc.value && frozenReaderDoc.value.assetId === assetId) {
      frozenReaderDoc.value.readStatus = nextStatus;
    }
    const res = await window.oneark.workbench.setDocRead(assetId, read);
    if (!res.isSuccess) {
      target.readStatus = prev;
      if (frozenReaderDoc.value && frozenReaderDoc.value.assetId === assetId) {
        frozenReaderDoc.value.readStatus = prev;
      }
      showNotice(res.errorMsg || 'Failed to update read status', { tone: 'error' });
      return;
    }
    showNotice(
      read
        ? locale.value === 'en-US'
          ? 'Marked as read'
          : '已标为已读'
        : locale.value === 'en-US'
          ? 'Marked as unread'
          : '已标为未读',
    );
    if (searchOpen.value) {
      void runSearch();
    }
  }

  async function markDocUnread(assetId: string): Promise<void> {
    await setDocReadState(assetId, false);
  }

  async function handleWorkspaceChanged(event: VaultChangeEvent): Promise<void> {
    const space = workspace.value?.workspaceId;
    if (!space || (event.workspaceId && space !== event.workspaceId)) return;
    const ids = [
      ...new Set([...event.addedIds, ...event.updatedIds, ...event.renamed.map((item) => item.assetId)]),
    ];
    const delta = await window.oneark?.workbench.catalogChanges(ids);
    if (space !== workspace.value?.workspaceId) return;
    if (!delta?.isSuccess || !delta.data || !snapshot.value) {
      await loadAll();
    } else {
      const { docs: changed, workspaceId, ...patch } = delta.data;
      if (workspaceId !== space) return;
      const removed = new Set([...event.missingIds, ...ids]);
      const retained = snapshot.value.docs.filter((d) => !removed.has(d.assetId));
      snapshot.value = { ...snapshot.value, ...patch, docs: [...changed, ...retained] };
      if (activePrimaryView.value === 'memory') void loadPersonalMemory();
      void loadDreamState();
    }
    if (searchOpen.value) {
      void runSearch();
    }
    const { externalChangeNotice } = getReaderRefs();
    const activeDocId = currentPage.value?.kind === 'document' ? currentPage.value.docId : null;
    if (activeDocId) {
      if (event.missingIds.includes(activeDocId)) {
        externalChangeNotice.value = { kind: 'deleted' };
        return;
      }
      const renamed = event.renamed.find((r) => r.assetId === activeDocId);
      if (renamed) {
        externalChangeNotice.value = { kind: 'renamed', newRelPath: renamed.newRelPath };
        return;
      }
      if (event.updatedIds.includes(activeDocId)) {
        externalChangeNotice.value = { kind: 'modified' };
        return;
      }
    }
    if (event.addedIds.length > 0) {
      showNotice(tr('reader.autoNewFound', { n: event.addedIds.length }));
    }
  }

  async function handleRescan(): Promise<void> {
    if (!window.oneark || rescanning.value) return;
    rescanning.value = true;
    try {
      const res = await window.oneark.workspace.rescan();
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || 'Rescan failed', { tone: 'error' });
        return;
      }
      snapshot.value = res.data.snapshot;
      if (appState.value) {
        appState.value = { ...appState.value, workspace: res.data.health };
      }
      void loadDreamState();
      const s = res.data.summary;
      const msg =
        !s.isBaselineScan && s.newlyDiscovered > 0
          ? `${tr('files.scanSummary', { supported: s.totalSupported, skipped: s.skippedTotal })} · ${tr('files.newFound', { n: s.newlyDiscovered })}`
          : tr('files.scanSummary', { supported: s.totalSupported, skipped: s.skippedTotal });
      showNotice(msg);
    } finally {
      rescanning.value = false;
    }
  }

  async function handleSetContainerRole(containerCode: string, role: SemanticRoleCode): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.setContainerRole(containerCode, role);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to update folder role', { tone: 'error' });
      return;
    }
    snapshot.value = res.data.snapshot;
    showNotice(locale.value === 'en-US' ? 'Folder role updated' : '目录语义归类已更新');
  }

  async function handleOpenNotificationSettings(): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.app.openNotificationSettings();
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Unable to open system settings', { tone: 'error' });
    }
  }

  async function handleTestNotification(): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.app.testNotification();
    if (res.isSuccess && res.data) {
      notificationStatus.value = res.data.status;
      if (res.data.delivered) {
        showNotice(locale.value === 'en-US' ? 'Test notification sent' : '已发送系统测试通知');
      } else {
        showNotice(tr('todos.notifDenied'), {
          tone: 'error',
          actionLabel: tr('todos.notifOpenSys'),
          onAction: () => void handleOpenNotificationSettings(),
        });
      }
    }
  }

  async function handleChooseRealVault(): Promise<void> {
    if (!window.oneark || busy.value) return;
    busy.value = true;
    try {
      const res = await window.oneark.workspace.choose();
      if (!res.isSuccess) {
        if (res.errorCode !== 'CANCELLED') {
          showNotice(res.errorMsg || 'Failed to switch vault', { tone: 'error' });
        }
        return;
      }
      resetTransientWorkspaceUiState();
      await loadAll();
      showNotice(
        locale.value === 'en-US'
          ? `Switched to vault: ${res.data?.vaultPath ?? ''}`
          : `已无缝切换并扫描正式库：${res.data?.vaultPath ?? ''}`,
      );
    } finally {
      busy.value = false;
    }
  }

  async function handleSwitchToDemo(): Promise<void> {
    if (!window.oneark || busy.value) return;
    busy.value = true;
    try {
      const res = await window.oneark.workspace.openDemo();
      if (!res.isSuccess) {
        showNotice(res.errorMsg || 'Failed to open demo', { tone: 'error' });
        return;
      }
      resetTransientWorkspaceUiState();
      await loadAll();
      showNotice(locale.value === 'en-US' ? 'Switched to local demo vault' : '已切换至本地演示空间');
    } finally {
      busy.value = false;
    }
  }

  return {
    openExternalUrl,
    openDoc,
    openDocById,
    openDocByRelPath,
    openDocExternally,
    revealDocInFinder,
    setDocReadState,
    markDocUnread,
    handleWorkspaceChanged,
    handleRescan,
    handleSetContainerRole,
    handleTestNotification,
    handleOpenNotificationSettings,
    handleChooseRealVault,
    handleSwitchToDemo,
  };
}
