import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type {
  AppStatePayload,
  DirectoryContainer,
  LocaleCode,
  NotificationStatusPayload,
  ReminderFiredPayload,
  UiSnapshotInfo,
  WorkbenchDoc,
  WorkbenchReview,
  WorkbenchSnapshot,
  WorkbenchTodo,
} from '../../contracts';
import { t } from '../i18n';
import { useBriefs } from '../modules/briefs/useBriefs';
import { useCapture } from '../modules/capture/useCapture';
import { useFavorites } from '../modules/favorites/useFavorites';
import { useDocumentActions } from '../modules/files/useDocumentActions';
import { useFileFilters } from '../modules/files/useFileFilters';
import { useWorkbenchQuickActions } from '../modules/goals/useWorkbenchQuickActions';
import { useTodaySummary } from '../modules/home/useTodaySummary';
import { useMemory } from '../modules/memory/useMemory';
import { useReader } from '../modules/reader/useReader';
import { useReaderTabs, type ReaderTab } from '../modules/reader/useReaderTabs';
import { useReviews } from '../modules/reviews/useReviews';
import { useSearch } from '../modules/search/useSearch';
import { useSettings } from '../modules/settings/useSettings';
import { useTasks } from '../modules/tasks/useTasks';
import type { ModalKind, PageEntry } from './navigation';
import { useWorkbenchShell } from './useWorkbenchShell';
import {
  artifactToneClass,
  createWorkbenchFormatters,
  docToneClass,
  FILTER_CODES,
  formatBytes,
  highlightTermsParts,
  reviewIcon,
  ROLE_OPTIONS,
  SKIP_REASON_CODES,
} from './workbenchFormatters';

export function useWorkbench() {
  const appState = ref<AppStatePayload | null>(null);
  const snapshot = ref<WorkbenchSnapshot | null>(null);
  const snapshots = ref<UiSnapshotInfo[]>([]);
  const loading = ref(true);
  const busy = ref(false);
  const rescanning = ref(false);
  const notificationStatus = ref<NotificationStatusPayload | null>(null);
  const activeReminders = ref<ReminderFiredPayload[]>([]);

  const selectedTaskId = ref<string | null>(null);
  const selectedGoalId = ref<string | undefined>(undefined);
  const selectedReviewId = ref<string | null>(null);
  const questionDraft = ref('');
  const cleanups: Array<() => void> = [];

  const locale = computed<LocaleCode>(() => appState.value?.config.locale ?? 'zh-CN');
  const isMac = computed(() => appState.value?.platform === 'darwin');
  const workspace = computed(() => appState.value?.workspace ?? null);
  const workspaceError = computed(() => appState.value?.workspaceError ?? null);
  const isReadOnlyVault = computed(() => Boolean(workspace.value?.readOnly));
  const isDemo = computed(() => (snapshot.value?.mode ?? workspace.value?.mode) === 'demo');
  const sampleDay = computed(() => snapshot.value?.sampleDay ?? '2026-12-13');

  const containers = computed<DirectoryContainer[]>(() => snapshot.value?.containers ?? []);
  const documentTrash = computed(() => snapshot.value?.documentTrash ?? []);
  const removedIds = computed(() => new Set(documentTrash.value.map(row => row.assetId)));
  const docs = computed(() => snapshot.value?.docs ?? []);
  const rawBriefs = computed(() => snapshot.value?.briefs ?? []);
  const vaultPath = computed(() => workspace.value?.vaultPath);
  const readerTabs = useReaderTabs({ docs, briefs: rawBriefs });
  const todos = computed(() => snapshot.value?.todos ?? []);
  const reflection = computed(() => snapshot.value?.reflection ?? null);
  const scanSummary = computed(() => snapshot.value?.scanSummary ?? workspace.value?.lastScan ?? null);
  const projectSuggestions = computed<string[]>(() => snapshot.value?.projectSuggestions ?? []);

  watch(
    [snapshot, () => appState.value?.workspace?.workspaceId],
    ([state, id]) => {
      const versions: [string, number][] = [];
      for (const item of [...(state?.todos ?? []), ...(state?.deletedTodos ?? [])]) {
        if (item.version) versions.push([item.taskId, item.version]);
        for (const child of item.subtasks) if (child.version) versions.push([child.subtaskId, child.version]);
      }
      window.oneark?.workbench.bind(id ?? '', versions);
    },
    { flush: 'sync' },
  );

  const tr = (key: string, params?: Record<string, string | number>) => t(locale.value, key, params);
  const { docMeta, isLate, todoSubLabel } = createWorkbenchFormatters({ locale, sampleDay, tr });

  const shell = useWorkbenchShell({
    locale,
    isDemo,
    docs,
    reflection,
    selectedTaskId,
    selectedGoalId,
    selectedReviewId,
    questionDraft,
  });
  const {
    notice,
    showNotice,
    disposeNotice,
    menuOpen,
    profileMenuOpen,
    profileMenuRef,
    profileBtnRef,
    activePrimaryView,
    filesInitialFolder,
    inboxInitialTab,
    sidebarHidden,
    setSidebarHidden,
    toggleSidebarVisibility,
    switchPrimaryView,
    pageStack,
    currentPage,
    settingsTab,
    showAllBriefRecs,
    openSettings,
    openPage,
    popPage,
    modalRef,
    modalKind,
    modalDatePickerOpen,
    openModal,
    closeModal,
    handleModalBackdropClick,
    onModalWheel,
    onGlobalKeydown,
    onGlobalPointerDown,
    onGlobalDragGuard,
  } = shell;

  const favorites = useFavorites(workspace, locale, showNotice, removedIds);

  const search = useSearch({ currentPage, showNotice });
  const {
    searchOpen,
    searchQuery,
    searchIncludeArchived,
    searchResults,
    searchBtnRef,
    searchInputRef,
    lookupRef,
    lookupStyle,
    activeSearchHits,
    archivedSearchHits,
    positionLookup,
    runSearch,
    toggleSearch,
    closeSearch,
    handleSearchKeydown,
  } = search;

  let loadEpoch = 0;
  async function loadAll(): Promise<void> {
    const epoch = ++loadEpoch;
    if (!window.oneark) {
      loading.value = false;
      return;
    }
    const [stateRes, snapRes, notifRes] = await Promise.all([
      window.oneark.app.getState(),
      window.oneark.workbench.getSnapshot(),
      window.oneark.app.getNotificationStatus(),
    ]);
    if (epoch !== loadEpoch) return;
    if (stateRes.isSuccess && stateRes.data) {
      if (workspace.value && workspace.value.workspaceId !== stateRes.data.workspace?.workspaceId) {
        resetTransientWorkspaceUiState();
        snapshot.value = null;
      }
      appState.value = stateRes.data;
    }
    if (snapRes.isSuccess && snapRes.data) {
      snapshot.value = snapRes.data;
      if (
        fileFilters.activeContainerCode.value &&
        !snapRes.data.containers.some((c) => c.containerCode === fileFilters.activeContainerCode.value)
      ) {
        fileFilters.activeContainerCode.value = '';
      }
    }
    if (notifRes.isSuccess && notifRes.data) {
      notificationStatus.value = notifRes.data;
    }
    if (currentPage.value?.kind === 'settings' && settingsTab.value === 'data') {
      void refreshUiSnapshots();
    }
    if (activePrimaryView.value === 'memory') {
      void loadPersonalMemory();
    }
    void loadDreamState();
    loading.value = false;
  }

  async function refreshSnapshotLight(): Promise<void> {
    const expectedId = workspace.value?.workspaceId;
    if (!window.oneark || !expectedId) return;
    const res = await window.oneark.workbench.getSnapshot();
    if (expectedId !== workspace.value?.workspaceId) return;
    if (res.isSuccess && res.data) {
      snapshot.value = res.data;
    }
  }

  function applyQuickCaptureDocs(createdDocs: WorkbenchDoc[]): void {
    if (!createdDocs.length) return;
    if (!snapshot.value) {
      void refreshSnapshotLight();
      return;
    }
    const normalized = createdDocs.map((d) => ({
      ...d,
      isInbox: true,
      capturePreview: d.capturePreview || (d.body ? d.body.slice(0, 4096) : undefined),
    }));
    const incomingIds = new Set(normalized.map((d) => d.assetId));
    const kept = snapshot.value.docs.filter((d) => !incomingIds.has(d.assetId));
    snapshot.value = {
      ...snapshot.value,
      docs: [...normalized, ...kept],
    };
    if (searchOpen.value && searchQuery.value.trim()) {
      setTimeout(() => {
        void runSearch();
      }, 25);
    }
  }

  const tasks = useTasks({
    snapshot,
    todos,
    selectedTaskId,
    activeReminders,
    modalKind,
    loadAll,
    searchOpen,
    runSearch,
    openModal,
    closeModal,
    locale,
    tr,
    showNotice,
  });
  const {
    deleteBusy,
    deletedTodos,
    pendingDeleteTodo,
    handleCreateTodoDirect,
    handleUpdateTodo,
    handleDeferTodo,
    handleDeleteTodo,
    confirmDeleteTodo,
    handleRestoreTodo,
    requestPurgeTodo,
    confirmPurgeTodo,
    requestEmptyTrash,
    confirmEmptyTrash,
    handleCreateParentTodo,
    handlePromoteSubtask,
    handleAddSubtask,
    handleToggleSubtask,
    handleDeleteSubtask,
    handleReorderSubtasks,
    handleAttachTodoAsSubtask,
    handleToggleTodo,
  } = tasks;

  const { personalMemory, memoryLoading, loadPersonalMemory, handleSaveMemoryBlock } = useMemory({
    loadAll,
    showNotice,
    locale,
  });

  const reviewState = useReviews({
    locale,
    selectedReviewId,
    showNotice,
    refreshWorkbench: loadAll,
    refreshMemory: loadPersonalMemory,
  });
  const {
    allReviews,
    activitySnapshot,
    captureDigests,
    captureDigestsLoading,
    reviewsLoading,
    activityLoading,
    reviewBusy,
    pendingOrConflictCount,
    inboxPendingCount,
    loadDreamState,
    resetDreamState,
    handleScanHandoffInbox,
    handleImportHandoff,
    handleDecideReviewProposal,
    handleRollbackReviewProposal,
    handleAnswerPromptCard,
    handleUpdateCaptureDigestStatus,
  } = reviewState;

  const reviews = computed(() => allReviews.value.filter((r) => r.status === 'pending'));
  const artifacts = computed(() => (activitySnapshot.value?.artifacts ?? snapshot.value?.artifacts ?? [])
    .filter(item => !removedIds.value.has(item.targetDocId)));
  const memoryReviews = computed(() =>
    allReviews.value.filter((r) => r.categoryCode === 'memory' || r.operation === 'update_memory'),
  );
  const showHomeArtifactsCard = computed(
    () => isDemo.value || artifacts.value.length > 0 || inboxPendingCount.value > 0,
  );
  const showHomeReviewsCard = computed(
    () => isDemo.value || reviews.value.length > 0 || pendingOrConflictCount.value > 0,
  );
  const showAssistantNav = computed(() => true);

  const fileFilters = useFileFilters({
    docs,
    containers,
    currentPage,
    locale,
    sampleDay,
  });
  const {
    TIME_RANGE_CODES,
    HOME_INITIAL_LIMIT,
    HOME_STEP,
    HOME_MAX_LIMIT,
    ALL_FILES_BATCH,
    activeContainerCode,
    activeFilter,
    activeTimeRange,
    activeFileType,
    homeFileLimit,
    pageFileLimit,
    inboxDocs,
    activeContainerObj,
    availableFileTypes,
    hasActiveFileFilter,
    filteredDocsAll,
    unreadCountInScope,
    visibleHomeDocs,
    resetFileFilters,
    pageFileList,
    visiblePageFiles,
  } = fileFilters;

  const docActions = useDocumentActions({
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
    getReaderRefs: () => ({
      frozenReaderDoc: reader.frozenReaderDoc,
      externalChangeNotice: reader.externalChangeNotice,
      workspaceElRef: reader.workspaceElRef,
    }),
    onOpenDocTab: (doc, opts) => readerTabs.openDocTab(doc, opts),
    onOpenWebUrlTab: (url, title) => {
      const currentScrollTop =
        currentPage.value?.kind === 'document' ? reader.workspaceElRef.value?.scrollTop : undefined;
      return readerTabs.openWebTab(url, { title, currentScrollTop });
    },
  });
  const {
    openExternalUrl,
    openSystemExternalUrl,
    openDoc,
    openDocById,
    openDocByRelPath,
    openDocExternally,
    revealDocInFinder,
    setDocReadState,
    markDocUnread,
    markDocsReadBatch,
    handleWorkspaceChanged,
    handleRescan,
    handleSetContainerRole,
    handleTestNotification,
    handleOpenNotificationSettings,
    handleChooseRealVault,
    handleSwitchToDemo,
  } = docActions;

  const reader = useReader({
    currentPage,
    docs,
    briefs: rawBriefs,
    vaultPath,
    locale,
    pageFileLimit,
    pageFileList,
    ALL_FILES_BATCH,
    showNotice,
    tr,
    openDoc: (doc: WorkbenchDoc, opts?: Pick<PageEntry, 'highlightTerms' | 'point' | 'fragment'>) =>
      openDoc(doc, opts),
    openDocExternally: (relPath: string) => openDocExternally(relPath),
    openVaultFolder: (folderPath: string) => {
      switchPrimaryView('files', folderPath);
    },
    openExternalUrl,
    openSystemExternalUrl,
  });
  const {
    frozenReaderDoc,
    externalChangeNotice,
    previewReloadTick,
    readerBodyRef,
    workspaceElRef,
    readerTocOpen,
    readerScrollProgress,
    activeHeadingId,
    showBackToTop,
    currentDoc,
    isHtmlDoc,
    isPdfDoc,
    isImageDoc,
    isFullFrameReader,
    isImmersiveReading,
    focusChromeRef,
    briefFrameRef,
    focusChromeHidden,
    focusManualHidden,
    focusChromeScrolled,
    focusChromeHeight,
    collapseFocusChromeManually,
    revealFocusChrome,
    onFocusIframeLoad,
    htmlPreviewUrl,
    mediaPreviewUrl,
    isMarkdownDoc,
    readerLightboxSrc,
    readerLightboxAlt,
    readerLightboxSvg,
    htmlReaderFrameRef,
    onReaderIframeMessage,
    openReaderImageLightbox,
    closeReaderLightbox,
    parsedMarkdownDoc,
    readerHeadings,
    showReaderToc,
    renderedPlainState,
    renderedMarkdown,
    readerHitCount,
    onWorkspaceScroll,
    scrollToHeading,
    scrollReaderToTop,
    onReaderProseClick,
    clearReaderHighlight,
    reloadCurrentReaderDoc,
  } = reader;

  const capture = useCapture({
    locale,
    modalKind,
    tr,
    showNotice,
    closeModal,
    applyQuickCaptureDocs,
    openDocById,
    switchPrimaryView,
  });
  const {
    newCaptureRequestId,
    quickKind,
    quickDraft,
    quickUrlDraft,
    quickTitleDraft,
    quickFilePaths,
    quickError,
    quickSaving,
    quickDropHover,
    setQuickKind,
    handlePickCaptureFiles,
    onQuickFileDrop,
    removeQuickFilePath,
    basenameOf,
    submitQuickNote,
  } = capture;

  const quickActions = useWorkbenchQuickActions({
    locale,
    workspace,
    isReadOnlyVault,
    sampleDay,
    snapshot,
    docs,
    todos,
    projectSuggestions,
    reflection,
    favorites,
    activePrimaryView,
    currentPage,
    modalKind,
    selectedTaskId,
    selectedGoalId,
    selectedReviewId,
    questionDraft,
    newCaptureRequestId,
    handleCreateTodoDirect,
    openDoc,
    openExternalUrl,
    openModal,
    closeModal,
    switchPrimaryView,
    loadAll,
    applyQuickCaptureDocs,
    showNotice,
    tr,
  });
  const {
    goalOverview,
    focusedGoals,
    refreshGoals,
    selectGoal,
    favoriteUrlDraft,
    favoriteTitleDraft,
    openFavoriteLink,
    submitFavoriteLink,
    openFavorite,
    queueingFavorite,
    queueFavoriteCapture,
    taskTitleDraft,
    taskPriorityDraft,
    taskStartDraft,
    taskDueDraft,
    taskProjectDraft,
    taskTagsDraft,
    taskDescDraft,
    allModalProjectOptions,
    handleConvertCaptureToTodo,
    submitNewTodo,
    submitReflection,
    handleDecideReview,
    hasUnsavedTaskOrQuestionDraft,
    resetFavoriteDrafts,
  } = quickActions;

  const todaySummary = useTodaySummary({
    locale,
    isDemo,
    sampleDay,
    appState,
    snapshot,
    todos,
    currentPage,
    previewReloadTick,
    tr,
  });
  const {
    quoteOffset,
    startGreetingTimer,
    stopGreetingTimer,
    effectiveDisplayName,
    displayNameDraft,
    greetingText,
    profilePrimaryLabel,
    profileSecondaryLabel,
    profileAvatarChar,
    briefs,
    briefSourceDirs,
    recommendedBriefDirs,
    todayBriefs,
    todayBrief,
    latestPastBrief,
    currentBrief,
    briefPreviewUrl,
    shortTodayDate,
    dailyQuote,
    headerDateLabel,
    activeTodoCount,
    todayTodos,
    todayDoneCount,
    todayLeftCount,
    progressScale,
  } = todaySummary;

  const selectedTask = computed<WorkbenchTodo | null>(
    () => todos.value.find((todo) => todo.taskId === selectedTaskId.value) ?? null,
  );
  const selectedReview = computed<WorkbenchReview | null>(
    () => reviews.value.find((r) => r.reviewId === selectedReviewId.value) ?? null,
  );

  const {
    handleChooseBriefDir,
    handleAddBriefDir,
    handleRemoveBriefDir,
    handleOpenBriefExternal,
    handleCopyBriefAgentGuide,
  } = useBriefs({
    locale,
    tr,
    showNotice,
    loadAll,
    briefSourceDirs,
    workspace,
    recommendedBriefDirs,
  });

  function syncFocusPageWithTab(tab: ReaderTab | null): void {
    if (!tab) {
      if (
        currentPage.value?.kind === 'document' ||
        currentPage.value?.kind === 'brief' ||
        currentPage.value?.kind === 'web'
      ) {
        popPage();
      }
      return;
    }
    externalChangeNotice.value = null;
    if (tab.kind === 'document' && tab.docId) {
      const targetDoc = docs.value.find((d) => d.assetId === tab.docId) ?? null;
      frozenReaderDoc.value = targetDoc ? { ...targetDoc } : null;
      openPage({
        kind: 'document',
        tabId: tab.tabId,
        docId: tab.docId,
        fragment: tab.fragment,
        highlightTerms: tab.highlightTerms,
        savedScrollTop: tab.savedScrollTop,
        point: tab.point,
      });
    } else if (tab.kind === 'brief' && tab.briefId) {
      frozenReaderDoc.value = null;
      openPage({
        kind: 'brief',
        tabId: tab.tabId,
        briefId: tab.briefId,
      });
    } else if (tab.kind === 'web' && (tab.url || tab.initialUrl)) {
      frozenReaderDoc.value = null;
      openPage({
        kind: 'web',
        tabId: tab.tabId,
        webUrl: tab.url || tab.initialUrl,
        webTitle: tab.title,
      });
    }
  }

  function markHomeScopeAllRead(): void {
    const scopeDocs = docs.value.filter(
      (d) =>
        !d.isInbox &&
        (!activeContainerCode.value || d.containerCode === activeContainerCode.value) &&
        d.readStatus === 'unread',
    );
    void markDocsReadBatch(scopeDocs);
  }

  function selectFocusTab(tabId: string): void {
    const scrollTop =
      currentPage.value?.kind === 'document' ? workspaceElRef.value?.scrollTop : undefined;
    const next = readerTabs.selectTab(tabId, scrollTop);
    if (next) syncFocusPageWithTab(next);
  }

  function closeFocusTab(tabId: string): void {
    const next = readerTabs.closeTab(tabId);
    syncFocusPageWithTab(next);
  }

  function closeOtherFocusTabs(keepTabId: string): void {
    const next = readerTabs.closeOtherTabs(keepTabId);
    syncFocusPageWithTab(next);
  }

  function closeAllFocusTabs(): void {
    readerTabs.closeAllTabs();
    syncFocusPageWithTab(null);
  }

  function stepFocusTabBack(): boolean {
    const scrollTop =
      currentPage.value?.kind === 'document' ? workspaceElRef.value?.scrollTop : undefined;
    const next = readerTabs.stepBack(scrollTop);
    if (!next) return false;
    if (currentPage.value) syncFocusPageWithTab(next);
    return true;
  }

  function stepFocusTabForward(): boolean {
    const scrollTop =
      currentPage.value?.kind === 'document' ? workspaceElRef.value?.scrollTop : undefined;
    const next = readerTabs.stepForward(scrollTop);
    if (!next) return false;
    if (currentPage.value) syncFocusPageWithTab(next);
    return true;
  }

  watch(docs, () => {
    readerTabs.syncRenamedOrUpdatedDocs();
  });

  function resetTransientWorkspaceUiState(): void {
    closeSearch();
    pageStack.value = [];
    readerTabs.resetAllTabState();
    resetFileFilters();
    resetFavoriteDrafts();
    selectedTaskId.value = null;
    activeReminders.value = [];
    externalChangeNotice.value = null;
    frozenReaderDoc.value = null;
    searchQuery.value = '';
    searchResults.value = { docs: [], docHits: [], todos: [], terms: [] };
    settingsTab.value = 'general';
    showAllBriefRecs.value = false;
    personalMemory.value = null;
    filesInitialFolder.value = '';
    resetDreamState();
  }

  const closeChoiceAction = ref<'tray' | 'quit'>('tray');
  const closeChoiceRemember = ref(false);
  const closeChoiceSubmitting = ref(false);

  function openCloseConfirmModal(): void {
    closeChoiceAction.value = 'tray';
    closeChoiceRemember.value = false;
    openModal('closeConfirm');
  }

  async function cancelCloseChoice(): Promise<void> {
    closeModal(true);
    await window.oneark?.app.resolveClose?.('cancel', false);
  }

  async function submitCloseChoice(): Promise<void> {
    if (closeChoiceSubmitting.value) return;
    closeChoiceSubmitting.value = true;
    try {
      const action = closeChoiceAction.value;
      const remember = closeChoiceRemember.value;
      closeModal(true);
      const res = await window.oneark?.app.resolveClose?.(action, remember);
      if (res?.isSuccess && res.data && appState.value) {
        appState.value = { ...appState.value, config: res.data };
      }
    } finally {
      closeChoiceSubmitting.value = false;
    }
  }

  const {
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
  } = useSettings({
    locale,
    showNotice,
    tr,
    loadAll,
    snapshots,
    snapshot,
    appState,
    displayNameDraft,
    effectiveDisplayName,
    resetTransientWorkspaceUiState,
    formatBytes,
  });

  watch(
    () => (currentPage.value?.kind === 'settings' ? settingsTab.value : null),
    (tab) => {
      if (tab === 'data') {
        void refreshUiSnapshots();
      }
    },
  );

  shell.bindShellHooks({
    closeSearch,
    toggleSearch,
    searchOpen,
    searchBtnRef,
    searchInputRef,
    lookupRef,
    workspaceElRef,
    frozenReaderDoc,
    externalChangeNotice,
    activeFilter,
    pageFileLimit,
    allFilesBatch: ALL_FILES_BATCH,
    markDocUnread,
    refreshSnapshotLight,
    loadPersonalMemory,
    refreshFavorites: () => favorites.refresh(),
    loadDreamState,
    onOpenBriefEntry: (briefId: string) => {
      const targetBrief = briefs.value.find((b) => b.briefId === briefId);
      if (targetBrief) {
        const scrollTop =
          currentPage.value?.kind === 'document' ? workspaceElRef.value?.scrollTop : undefined;
        readerTabs.openBriefTab(targetBrief, { currentScrollTop: scrollTop });
      }
    },
    canStepTabBack: () => Boolean(isImmersiveReading.value && readerTabs.canStepBack.value),
    canStepTabForward: () => Boolean(isImmersiveReading.value && readerTabs.canStepForward.value),
    stepTabBack: stepFocusTabBack,
    stepTabForward: stepFocusTabForward,
    hasUnsavedDraft: (kind: ModalKind) => {
      if (kind === 'quick') {
        return (
          quickDraft.value.trim().length > 0 ||
          quickUrlDraft.value.trim().length > 0 ||
          quickTitleDraft.value.trim().length > 0 ||
          quickFilePaths.value.length > 0
        );
      }
      return hasUnsavedTaskOrQuestionDraft(kind);
    },
  });

  onMounted(async () => {
    await loadAll();
    if (window.oneark) {
      await window.oneark.ui.ready({
        appVersion: appState.value?.appVersion ?? '0.1.0',
        buildId: appState.value?.activeBuildId ?? 'unknown',
        timestamp: new Date().toISOString(),
      });
      cleanups.push(
        window.oneark.events.onWorkspaceUpdated(() => {
          void loadAll();
        }),
      );
      cleanups.push(
        window.oneark.events.onWorkspaceChanged((event) => {
          void handleWorkspaceChanged(event);
        }),
      );
      cleanups.push(
        window.oneark.events.onFocusSearch(() => {
          if (!searchOpen.value) void toggleSearch();
          else searchInputRef.value?.focus();
        }),
      );
      cleanups.push(
        window.oneark.events.onReminderFired((payload) => {
          if (
            !activeReminders.value.some(
              (r) => r.taskId === payload.taskId && r.reminderAt === payload.reminderAt,
            )
          ) {
            activeReminders.value = [payload, ...activeReminders.value].slice(0, 4);
          }
          if (!payload.nativeDelivered && notificationStatus.value) {
            notificationStatus.value = {
              ...notificationStatus.value,
              permissionHint: notificationStatus.value.supported ? 'denied' : 'unsupported',
              lastError: payload.nativeReason,
            };
          }
          void loadAll();
        }),
      );
      cleanups.push(
        window.oneark.events.onFocusTodo((taskId) => {
          switchPrimaryView('tasks', taskId);
        }),
      );
      if (window.oneark.events.onOpenWebTab) {
        cleanups.push(
          window.oneark.events.onOpenWebTab(({ url, title }) => {
            if (url) void openExternalUrl(url, title);
          }),
        );
      }
      if (window.oneark.events.onCloseRequested) {
        cleanups.push(
          window.oneark.events.onCloseRequested(() => {
            openCloseConfirmModal();
          }),
        );
      }
    }
    window.addEventListener('keydown', onGlobalKeydown);
    window.addEventListener('pointerdown', onGlobalPointerDown);
    window.addEventListener('resize', positionLookup);
    window.addEventListener('dragover', onGlobalDragGuard);
    window.addEventListener('drop', onGlobalDragGuard);
    window.addEventListener('message', onReaderIframeMessage);
    startGreetingTimer();
  });

  onUnmounted(() => {
    disposeNotice();
    stopGreetingTimer();
    for (const fn of cleanups) fn();
    window.removeEventListener('keydown', onGlobalKeydown);
    window.removeEventListener('pointerdown', onGlobalPointerDown);
    window.removeEventListener('resize', positionLookup);
    window.removeEventListener('dragover', onGlobalDragGuard);
    window.removeEventListener('drop', onGlobalDragGuard);
    window.removeEventListener('message', onReaderIframeMessage);
  });

  function onDocumentRemoved(doc: WorkbenchDoc) {
    const briefIds = new Set(rawBriefs.value.filter(b => b.relPath === doc.relPath).map(b => b.briefId));
    for (const tab of [...readerTabs.tabs.value]) {
      if (tab.docId === doc.assetId || (tab.briefId && briefIds.has(tab.briefId))) readerTabs.closeTab(tab.tabId);
    }
    pageStack.value = pageStack.value.filter(page => page.docId !== doc.assetId && !briefIds.has(page.briefId ?? ''));
    closeSearch();
    frozenReaderDoc.value = null;
    externalChangeNotice.value = null;
  }

  return {
    documentTrash, onDocumentRemoved,
    favorites,
    openFavorite,
    openFavoriteLink,
    loading,
    busy,
    rescanning,
    menuOpen,
    activePrimaryView,
    filesInitialFolder,
    sidebarHidden,
    toggleSidebarVisibility,
    switchPrimaryView,
    notificationStatus,
    activeReminders,
    currentPage,
    selectedTaskId,
    notice,
    locale,
    isMac,
    workspace,
    workspaceError,
    isReadOnlyVault,
    isDemo,
    sampleDay,
    effectiveDisplayName,
    containers,
    docs,
    todos,
    projectSuggestions,
    goalOverview,
    selectedGoalId,
    refreshGoals,
    selectGoal,
    tr,
    readerLightboxSrc,
    readerLightboxAlt,
    readerLightboxSvg,
    closeReaderLightbox,
    showNotice,
    docToneClass,
    docMeta,
    loadAll,
    applyQuickCaptureDocs,
    openDoc,
    openDocById,
    openDocExternally,
    revealDocInFinder,
    setDocReadState,
    markDocsReadBatch,
    handleRescan,
    handleTestNotification,
    handleOpenNotificationSettings,
    openModal,
    openExternalUrl,
    openSystemExternalUrl,
    readerTabs,
    syncFocusPageWithTab,
    handleChooseRealVault,
    handleSwitchToDemo,
    deletedTodos,
    handleCreateTodoDirect,
    handleUpdateTodo,
    handleDeferTodo,
    handleDeleteTodo,
    handleRestoreTodo,
    requestPurgeTodo,
    requestEmptyTrash,
    handleCreateParentTodo,
    handlePromoteSubtask,
    handleAddSubtask,
    handleToggleSubtask,
    handleDeleteSubtask,
    handleReorderSubtasks,
    handleAttachTodoAsSubtask,
    handleToggleTodo,
    inboxDocs,
    inboxInitialTab,
    queueingFavorite,
    queueFavoriteCapture,
    personalMemory,
    memoryLoading,
    loadPersonalMemory,
    handleSaveMemoryBlock,
    allReviews,
    activitySnapshot,
    captureDigests,
    captureDigestsLoading,
    memoryReviews,
    reviewsLoading,
    activityLoading,
    reviewBusy,
    selectedReviewId,
    pendingOrConflictCount,
    inboxPendingCount,
    artifacts,
    openDocByRelPath,
    openReaderImageLightbox,
    handleScanHandoffInbox,
    handleImportHandoff,
    handleDecideReviewProposal,
    handleRollbackReviewProposal,
    handleAnswerPromptCard,
    handleUpdateCaptureDigestStatus,
    handleConvertCaptureToTodo,
    todayView: {
      FILTER_CODES,
      loading,
      rescanning,
      menuOpen,
      quoteOffset,
      sidebarHidden,
      toggleSidebarVisibility,
      switchPrimaryView,
      openSettings,
      locale,
      isMac,
      isDemo,
      greetingText,
      showHomeArtifactsCard,
      showHomeReviewsCard,
      containers,
      docs,
      reviews,
      briefs,
      artifacts,
      reflection,
      focusedGoals,
      scanSummary,
      tr,
      todayBriefs,
      todayBrief,
      latestPastBrief,
      shortTodayDate,
      dailyQuote,
      headerDateLabel,
      todayTodos,
      todayDoneCount,
      todayLeftCount,
      progressScale,
      docToneClass,
      artifactToneClass,
      docMeta,
      reviewIcon,
      isLate,
      todoSubLabel,
      openPage,
      openDoc,
      openDocById,
      markDocUnread,
      markHomeScopeAllRead,
      handleRescan,
      openModal,
      searchOpen,
      searchBtnRef,
      toggleSearch,
      handleToggleTodo,
      TIME_RANGE_CODES,
      HOME_INITIAL_LIMIT,
      HOME_STEP,
      HOME_MAX_LIMIT,
      activeContainerCode,
      activeFilter,
      activeTimeRange,
      activeFileType,
      homeFileLimit,
      inboxDocs,
      activeContainerObj,
      availableFileTypes,
      hasActiveFileFilter,
      filteredDocsAll,
      unreadCountInScope,
      visibleHomeDocs,
      resetFileFilters,
    },
    searchOverlay: {
      switchPrimaryView,
      locale,
      tr,
      docToneClass,
      docMeta,
      todoSubLabel,
      highlightTermsParts,
      openDoc,
      searchOpen,
      searchQuery,
      searchIncludeArchived,
      searchResults,
      searchInputRef,
      lookupRef,
      lookupStyle,
      activeSearchHits,
      archivedSearchHits,
      handleSearchKeydown,
    },
    focusView: {
      readerTabs,
      selectFocusTab,
      closeFocusTab,
      closeOtherFocusTabs,
      closeAllFocusTabs,
      stepFocusTabBack,
      stepFocusTabForward,
      openSystemExternalUrl,
      showNotice,
      favorites,
      workspace,
      SKIP_REASON_CODES,
      ROLE_OPTIONS,
      appState,
      snapshots,
      busy,
      settingsAction,
      rescanning,
      notificationStatus,
      settingsTab,
      showAllBriefRecs,
      openSettings,
      currentPage,
      externalChangeNotice,
      readerBodyRef,
      workspaceElRef,
      readerTocOpen,
      readerScrollProgress,
      activeHeadingId,
      showBackToTop,
      locale,
      isMac,
      isDemo,
      displayNameDraft,
      containers,
      docs,
      reviews,
      briefs,
      artifacts,
      goalOverview,
      refreshGoals,
      selectGoal,
      isReadOnlyVault,
      todos,
      scanSummary,
      tr,
      briefSourceDirs,
      recommendedBriefDirs,
      todayBriefs,
      briefPreviewUrl,
      currentDoc,
      isHtmlDoc,
      isPdfDoc,
      isImageDoc,
      isFullFrameReader,
      isImmersiveReading,
      focusChromeRef,
      briefFrameRef,
      focusChromeHidden,
      focusManualHidden,
      focusChromeScrolled,
      focusChromeHeight,
      collapseFocusChromeManually,
      revealFocusChrome,
      onFocusIframeLoad,
      htmlPreviewUrl,
      mediaPreviewUrl,
      isMarkdownDoc,
      htmlReaderFrameRef,
      openReaderImageLightbox,
      parsedMarkdownDoc,
      readerHeadings,
      showReaderToc,
      renderedPlainState,
      renderedMarkdown,
      readerHitCount,
      currentBrief,
      onWorkspaceScroll,
      scrollToHeading,
      scrollReaderToTop,
      onReaderProseClick,
      formatBytes,
      docToneClass,
      artifactToneClass,
      docMeta,
      reviewIcon,
      openPage,
      popPage,
      clearReaderHighlight,
      openDoc,
      openDocById,
      openDocExternally,
      revealDocInFinder,
      setDocReadState,
      reloadCurrentReaderDoc,
      handleRescan,
      handleSetContainerRole,
      handleTestNotification,
      handleOpenNotificationSettings,
      openModal,
      openExternalUrl,
      handleChooseRealVault,
      handleSwitchToDemo,
      TIME_RANGE_CODES,
      ALL_FILES_BATCH,
      activeContainerCode,
      activeTimeRange,
      activeFileType,
      pageFileLimit,
      availableFileTypes,
      hasActiveFileFilter,
      resetFileFilters,
      pageFileList,
      visiblePageFiles,
      handleChooseBriefDir,
      handleAddBriefDir,
      handleRemoveBriefDir,
      handleOpenBriefExternal,
      handleCopyBriefAgentGuide,
      handleResetDemo,
      handleBackupData,
      handleRebuildIndex,
      handleCreateUiSnapshot,
      handleRollbackSnapshot,
      handleResetFactory,
      handleUpdatePref,
      handleSaveDisplayName,
    },
    workbenchDialogs: {
      favorites,
      favoriteUrlDraft,
      favoriteTitleDraft,
      openFavoriteLink,
      submitFavoriteLink,
      modalRef,
      modalKind,
      taskTitleDraft,
      taskPriorityDraft,
      taskStartDraft,
      taskDueDraft,
      taskProjectDraft,
      taskTagsDraft,
      taskDescDraft,
      modalDatePickerOpen,
      questionDraft,
      locale,
      sampleDay,
      reflection,
      allModalProjectOptions,
      tr,
      selectedTask,
      selectedReview,
      todoSubLabel,
      closeModal,
      submitNewTodo,
      submitReflection,
      handleDecideReview,
      handleModalBackdropClick,
      onModalWheel,
      deleteBusy,
      deletedTodos,
      pendingDeleteTodo,
      confirmDeleteTodo,
      confirmPurgeTodo,
      confirmEmptyTrash,
      handleToggleTodo,
      quickKind,
      quickDraft,
      quickUrlDraft,
      quickTitleDraft,
      quickFilePaths,
      quickError,
      quickSaving,
      quickDropHover,
      setQuickKind,
      handlePickCaptureFiles,
      onQuickFileDrop,
      removeQuickFilePath,
      basenameOf,
      submitQuickNote,
      closeChoiceAction,
      closeChoiceRemember,
      closeChoiceSubmitting,
      cancelCloseChoice,
      submitCloseChoice,
    },
    navigationRail: {
      profileMenuOpen,
      profileMenuRef,
      profileBtnRef,
      activePrimaryView,
      setSidebarHidden,
      switchPrimaryView,
      openSettings,
      currentPage,
      locale,
      isMac,
      isDemo,
      profilePrimaryLabel,
      profileSecondaryLabel,
      profileAvatarChar,
      showAssistantNav,
      pendingOrConflictCount,
      inboxPendingCount,
      tr,
      activeTodoCount,
      openPage,
      handleRescan,
      handleChooseRealVault,
      handleSwitchToDemo,
      inboxDocs,
      handleUpdatePref,
    },
  };
}
