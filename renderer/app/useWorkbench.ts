import { useReader } from '../modules/reader/useReader';
import { useSearch } from '../modules/search/useSearch';
import { useTasks } from '../modules/tasks/useTasks';
import { useCapture } from '../modules/capture/useCapture';
import { useFileFilters } from '../modules/files/useFileFilters';
import { matchesFavoriteDoc, useFavorites } from '../modules/favorites/useFavorites';
import type { Favorite } from '../../contracts/favorites';
import { useBriefs } from '../modules/briefs/useBriefs';
import { useMemory } from '../modules/memory/useMemory';
import { useReviews } from '../modules/reviews/useReviews';
import { useSettings } from '../modules/settings/useSettings';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type {
  AppStatePayload,
  DirectoryContainer,
  FileFilterCode,
  FileTypeCode,
  LocaleCode,
  NotificationStatusPayload,
  ReminderFiredPayload,
  SemanticRoleCode,
  SkipReasonCode,
  TodoPriority,
  ToneCode,
  UiSnapshotInfo,
  VaultChangeEvent,
  WorkbenchBrief,
  WorkbenchDoc,
  WorkbenchReview,
  WorkbenchSnapshot,
  WorkbenchTodo,
} from '../../contracts';
import { formatTimeGreeting, labelDocContainer, labelFileType, labelReadStatus, t } from '../i18n';
import { getDailyQuote } from '../quotes';
import { goalProgress } from '../modules/goals/progress';

import type { PageEntry, ModalKind } from '../app/navigation';

export function useWorkbench() {
  const FILTER_CODES: FileFilterCode[] = ['recent_added', 'unread_first', 'unread_only'];
  const SKIP_REASON_CODES: SkipReasonCode[] = [
    'ignored_dir',
    'hidden_file',
    'unsupported_type',
    'symlink_escape',
    'symlink_loop',
    'unreadable',
  ];
  const ROLE_OPTIONS: SemanticRoleCode[] = ['areas', 'projects', 'personal', 'archive', 'inbox', 'custom'];

  const appState = ref<AppStatePayload | null>(null);
  const snapshot = ref<WorkbenchSnapshot | null>(null);
  const snapshots = ref<UiSnapshotInfo[]>([]);
  const loading = ref(true);
  const busy = ref(false);
  const rescanning = ref(false);
  const menuOpen = ref(false);
  const profileMenuOpen = ref(false);
  const profileMenuRef = ref<HTMLElement | null>(null);
  const profileBtnRef = ref<HTMLButtonElement | null>(null);
  const quoteOffset = ref(0);

  type PrimaryView = 'today' | 'tasks' | 'files' | 'inbox' | 'memory' | 'runs' | 'reviews' | 'favorites';

  const activePrimaryView = ref<PrimaryView>('today');
  const filesInitialFolder = ref<string>('');
  const sidebarHidden = ref<boolean>(
    (() => {
      try {
        return localStorage.getItem('oneark.sidebarHidden') === '1';
      } catch {
        return false;
      }
    })(),
  );

  function setSidebarHidden(hidden: boolean): void {
    sidebarHidden.value = hidden;
    try {
      localStorage.setItem('oneark.sidebarHidden', hidden ? '1' : '0');
    } catch {
      // Ignore storage error.
    }
  }

  function toggleSidebarVisibility(): void {
    setSidebarHidden(!sidebarHidden.value);
  }

  let sidebarWasHiddenBeforeFiles: boolean | null = null;
  const inboxInitialTab = ref<'pending' | 'digested'>('pending');

  function switchPrimaryView(view: PrimaryView, focusId?: string): void {
    const prevView = activePrimaryView.value;
    closeSearch();
    menuOpen.value = false;
    profileMenuOpen.value = false;
    pageStack.value = [];
    activePrimaryView.value = view;

    // 进入「文件空间」默认折叠主侧栏释放双栏视野；离开时平滑恢复用户此前侧栏状态
    if (view === 'files' && prevView !== 'files') {
      sidebarWasHiddenBeforeFiles = sidebarHidden.value;
      sidebarHidden.value = true;
    } else if (view !== 'files' && prevView === 'files' && sidebarWasHiddenBeforeFiles !== null) {
      sidebarHidden.value = sidebarWasHiddenBeforeFiles;
      sidebarWasHiddenBeforeFiles = null;
    }

    if (view === 'tasks' && focusId) {
      selectedTaskId.value = focusId;
    } else if (view === 'files') {
      filesInitialFolder.value = focusId ?? '';
    } else if (view === 'inbox') {
      inboxInitialTab.value = focusId === 'digested' ? 'digested' : 'pending';
    } else if (view === 'memory') {
      void loadPersonalMemory();
    } else if (view === 'favorites') {
      void favorites.refresh();
    } else if (view === 'reviews') {
      if (focusId) selectedReviewId.value = focusId;
      void loadDreamState();
    } else if (view === 'runs') {
      void loadDreamState();
    }
  }

  const notificationStatus = ref<NotificationStatusPayload | null>(null);
  const activeReminders = ref<ReminderFiredPayload[]>([]);

  // 文件区筛选状态（全部使用稳定 code）
  const pageStack = ref<PageEntry[]>([]);

  type SettingsTab = 'general' | 'briefs' | 'vault' | 'data';
  const settingsTab = ref<SettingsTab>('general');
  const showAllBriefRecs = ref(false);

  function openSettings(tab: SettingsTab = 'general'): void {
    settingsTab.value = tab === 'briefs' && isDemo.value ? 'general' : tab;
    openPage({ kind: 'settings' });
  }
  const currentPage = computed(() => pageStack.value.at(-1) ?? null);

  // 居中弹窗（透明 backdrop，零闪烁）
  const modalRef = ref<HTMLDialogElement | null>(null);
  const modalKind = ref<ModalKind>(null);
  const selectedTaskId = ref<string | null>(null);
  const selectedReviewId = ref<string | null>(null);

  // 三类独立草稿（快记支持文本 / 链接 / 文件 + requestId 幂等防重 + 失败保留草稿）
  const taskTitleDraft = ref('');
  const taskPriorityDraft = ref<TodoPriority>('P2');
  const taskStartDraft = ref('');
  const taskDueDraft = ref('');
  const taskProjectDraft = ref('');
  const taskTagsDraft = ref('');
  const taskDescDraft = ref('');
  const modalDatePickerOpen = ref<null | 'start' | 'due'>(null);
  const questionDraft = ref('');

  // 就地搜索浮层
  // 轻量提示条
  const notice = ref<{
    text: string;
    tone?: 'info' | 'error';
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  const cleanups: Array<() => void> = [];

  const locale = computed<LocaleCode>(() => appState.value?.config.locale ?? 'zh-CN');
  const isMac = computed(() => appState.value?.platform === 'darwin');
  const workspace = computed(() => appState.value?.workspace ?? null);
  const workspaceError = computed(() => appState.value?.workspaceError ?? null);
  const isReadOnlyVault = computed(() => Boolean(workspace.value?.readOnly));
  const isDemo = computed(() => (snapshot.value?.mode ?? workspace.value?.mode) === 'demo');
  const favorites = useFavorites(workspace, locale, showNotice);
  const favoriteUrlDraft = ref('');
  const favoriteTitleDraft = ref('');
  const favoriteFolderDraft = ref<string | null>(null);

  function openFavoriteLink(folderId: string | null = null): void {
    favoriteFolderDraft.value = folderId;
    openModal('favoriteLink');
  }

  async function submitFavoriteLink(): Promise<void> {
    if (await favorites.saveLink(favoriteUrlDraft.value, favoriteTitleDraft.value, favoriteFolderDraft.value)) {
      favoriteUrlDraft.value = '';
      favoriteTitleDraft.value = '';
      if (modalKind.value === 'favoriteLink') closeModal(true);
    }
  }
  const sampleDay = computed(() => snapshot.value?.sampleDay ?? '2026-12-13');

  // 产品化时段问候与双源称呼（正式库优先读取业务库 Agent/用户写入的 user_display_name，其次读取全局偏好，默认留空不显示个人姓名）
  const greetingClock = ref(new Date());
  let greetingTimer: ReturnType<typeof setInterval> | null = null;
  const effectiveDisplayName = computed(() => {
    const vaultName = !isDemo.value ? (snapshot.value?.displayName ?? '').trim() : '';
    if (vaultName) return vaultName;
    return (appState.value?.config.displayName ?? '').trim();
  });
  const displayNameDraft = ref('');
  watch(
    effectiveDisplayName,
    (val) => {
      displayNameDraft.value = val;
    },
    { immediate: true },
  );
  const greetingText = computed(() =>
    formatTimeGreeting(locale.value, effectiveDisplayName.value, greetingClock.value),
  );
  const profilePrimaryLabel = computed(
    () => effectiveDisplayName.value || (isDemo.value ? tr('profile.demo') : tr('profile.real')),
  );
  const profileSecondaryLabel = computed(() =>
    effectiveDisplayName.value
      ? isDemo.value
        ? tr('profile.demo')
        : tr('profile.real')
      : tr('profile.unnamedHint'),
  );
  const profileAvatarChar = computed(() => {
    const name = effectiveDisplayName.value;
    if (!name) return '';
    return Array.from(name)[0] ?? '';
  });

  const containers = computed<DirectoryContainer[]>(() => snapshot.value?.containers ?? []);
  const docs = computed(() => snapshot.value?.docs ?? []);
  const todos = computed(() => snapshot.value?.todos ?? []);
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
  const briefs = computed(() => snapshot.value?.briefs ?? []);
  const reflection = computed(() => snapshot.value?.reflection ?? null);
  const goalOverview = computed(() => snapshot.value?.goalOverview);
  const focusedGoals = computed(() => {
    const overview = goalOverview.value;
    if (!overview) return [];
    const progress = goalProgress(overview, todos.value);
    return overview.focusedGoalIds.flatMap((id) => {
      const goal = overview.goals.find((row) => row.goalId === id);
      return goal ? [{ ...goal, ...progress.get(id)! }] : [];
    });
  });
  const scanSummary = computed(() => snapshot.value?.scanSummary ?? workspace.value?.lastScan ?? null);
  const projectSuggestions = computed<string[]>(() => snapshot.value?.projectSuggestions ?? []);
  const allModalProjectOptions = computed<string[]>(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const t of todos.value) {
      if (t.projectName && !seen.has(t.projectName.toLowerCase())) {
        seen.add(t.projectName.toLowerCase());
        out.push(t.projectName);
      }
    }
    for (const name of projectSuggestions.value) {
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        out.push(name);
      }
    }
    return out;
  });

  const tr = (key: string, params?: Record<string, string | number>) => t(locale.value, key, params);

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
  } = useSearch({
    currentPage,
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
    handleAttachTodoAsSubtask,
    handleToggleTodo,
  } = useTasks({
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
  } = useCapture({
    locale,
    tr,
    showNotice,
    closeModal,
    loadAll,
    openDocById,
    switchPrimaryView,
  });

  const { personalMemory, memoryLoading, loadPersonalMemory, handleSaveMemoryBlock } = useMemory({
    loadAll,
    showNotice,
    locale,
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
  } = useReviews({
    locale,
    selectedReviewId,
    showNotice,
    refreshWorkbench: loadAll,
    refreshMemory: loadPersonalMemory,
  });

  const reviews = computed(() => allReviews.value.filter((r) => r.status === 'pending'));
  const artifacts = computed(() => activitySnapshot.value?.artifacts ?? snapshot.value?.artifacts ?? []);
  const memoryReviews = computed(() =>
    allReviews.value.filter((r) => r.categoryCode === 'memory' || r.operation === 'update_memory'),
  );

  async function handleConvertCaptureToTodo(doc: WorkbenchDoc): Promise<void> {
    const content = doc.body || doc.capturePreview || '';
    const descParts = [
      content !== doc.title ? content.slice(0, 400) : '',
      doc.captureUrl ? `链接：${doc.captureUrl}` : '',
      `来自随手记：${doc.relPath}`,
    ].filter(Boolean);
    await handleCreateTodoDirect({
      title: doc.title.slice(0, 80),
      priority: 'P2',
      description: descParts.join('\n\n'),
    });
  }

  // M2-01：侧栏「AI 工作成果」与「变更审查」已接通真实底座，正式库常驻可见；首页卡片仍在有真实产出/待审/待扫交接包时才展示，保持首屏克制
  const showHomeArtifactsCard = computed(
    () => isDemo.value || artifacts.value.length > 0 || inboxPendingCount.value > 0,
  );
  const showHomeReviewsCard = computed(
    () => isDemo.value || reviews.value.length > 0 || pendingOrConflictCount.value > 0,
  );
  const showAssistantNav = computed(() => true);

  const briefSourceDirs = computed(() => snapshot.value?.briefSourceDirs ?? []);
  const recommendedBriefDirs = computed(() => snapshot.value?.recommendedBriefDirs ?? []);

  const todayBriefs = computed<WorkbenchBrief[]>(() => briefs.value.filter((b) => b.isToday));
  // 严格遵循 AC07：绝不拿昨日或更早的晨报冒充今日
  const todayBrief = computed<WorkbenchBrief | null>(() => todayBriefs.value[0] ?? null);
  const latestPastBrief = computed<WorkbenchBrief | null>(() => briefs.value.find((b) => !b.isToday) ?? null);
  const briefPreviewUrl = computed(() => {
    if (!currentBrief.value) return '';
    return `oneark-preview://brief/${encodeURIComponent(currentBrief.value.briefId)}?m=${currentBrief.value.mtimeMs ?? 0}&r=${previewReloadTick.value}&inset=100`;
  });

  const shortTodayDate = computed(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(now.getMonth() + 1)}.${pad(now.getDate())}`;
  });

  const dailyQuote = computed(() => getDailyQuote(locale.value, quoteOffset.value));

  const headerDateLabel = computed(() => {
    if (isDemo.value) {
      return locale.value === 'en-US' ? 'Dec 13 · Sunday' : '12 月 13 日　星期日';
    }
    const now = new Date();
    if (locale.value === 'en-US') {
      return now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', weekday: 'long' });
    }
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${now.getMonth() + 1} 月 ${now.getDate()} 日　${weekdays[now.getDay()]}`;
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
  } = useFileFilters({
    docs,
    containers,
    currentPage,
    locale,
    sampleDay,
  });

  const activeTodoCount = computed(() => todos.value.filter((todo) => todo.status === 'active').length);

  const todayTodos = computed(() => {
    const list = todos.value.filter(
      (todo) =>
        todo.status === 'active' ||
        (todo.status === 'done' && (!todo.dueDate || todo.dueDate <= sampleDay.value)),
    );
    return [...list].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const dueRank = (t: WorkbenchTodo) => {
        if (t.dueDate && t.dueDate < sampleDay.value) return 0; // overdue
        if (t.dueDate && t.dueDate === sampleDay.value) return 1; // today
        if (!t.dueDate) return 2; // undated
        return 3; // upcoming
      };
      const rDiff = dueRank(a) - dueRank(b);
      if (rDiff !== 0) return rDiff;
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) {
        return a.dueDate.localeCompare(b.dueDate);
      }
      return 0;
    });
  });

  const todayDoneCount = computed(() => todayTodos.value.filter((todo) => todo.done).length);
  const todayLeftCount = computed(() => todayTodos.value.length - todayDoneCount.value);
  const progressScale = computed(() =>
    todayTodos.value.length ? todayDoneCount.value / todayTodos.value.length : 0,
  );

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
  } = useReader({
    currentPage,
    docs,
    locale,
    pageFileLimit,
    pageFileList,
    ALL_FILES_BATCH,
    showNotice,
    tr,
    openDoc,
    openExternalUrl,
  });
  const currentBrief = computed<WorkbenchBrief | null>(() => {
    if (currentPage.value?.kind !== 'brief') return null;
    return briefs.value.find((b) => b.briefId === currentPage.value?.briefId) ?? todayBrief.value;
  });

  const selectedTask = computed<WorkbenchTodo | null>(
    () => todos.value.find((todo) => todo.taskId === selectedTaskId.value) ?? null,
  );

  const selectedReview = computed<WorkbenchReview | null>(
    () => reviews.value.find((r) => r.reviewId === selectedReviewId.value) ?? null,
  );

  function showNotice(
    text: string,
    options: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void } = {},
  ): void {
    if (noticeTimer) clearTimeout(noticeTimer);
    notice.value = { text, ...options };
    noticeTimer = setTimeout(
      () => {
        notice.value = null;
      },
      options.actionLabel ? 8000 : 2800,
    );
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function docToneClass(typeCode: FileTypeCode): string {
    if (typeCode === 'md' || typeCode === 'txt') return '';
    if (typeCode === 'pdf' || typeCode === 'office') return 'clay';
    if (typeCode === 'html' || typeCode === 'image') return 'blue';
    return 'violet';
  }

  function artifactToneClass(tone: ToneCode): string {
    if (tone === 'amber') return 'clay';
    if (tone === 'slate') return 'blue';
    if (tone === 'violet') return 'violet';
    return '';
  }

  function docMeta(doc: WorkbenchDoc): string {
    const area = labelDocContainer(locale.value, doc);
    const ftype = labelFileType(locale.value, doc.fileTypeCode);
    const parts = [area, ftype];
    if (doc.readStatus === 'unread') {
      parts.push(labelReadStatus(locale.value, 'unread'));
    }
    return parts.join(' · ');
  }

  function reviewIcon(cat: WorkbenchReview['categoryCode']): { icon: string; tone: string } {
    if (cat === 'memory') return { icon: 'book', tone: 'violet' };
    if (cat === 'knowledge') return { icon: 'file', tone: 'blue' };
    if (cat === 'task') return { icon: 'tasks', tone: 'clay' };
    if (cat === 'capture') return { icon: 'box', tone: 'blue' };
    return { icon: 'flag', tone: 'clay' };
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

  function openFavorite(item: Favorite): void {
    if (item.kind === 'url') {
      void openExternalUrl(item.url);
      return;
    }
    const doc = docs.value.find(candidate => candidate.assetId === item.assetId)
      ?? docs.value.find(candidate => matchesFavoriteDoc(item, candidate));
    if (doc) void openDoc(doc);
    else showNotice(locale.value === 'en-US' ? 'File is unavailable in this workspace.' : '当前知识库找不到这份文件', { tone: 'error' });
  }

  const queueingFavorite = ref(false);
  async function queueFavoriteCapture(item: Favorite, purpose: string): Promise<void> {
    const bridge = window.oneark?.workbench;
    const workspaceId = workspace.value?.workspaceId;
    if (!bridge || !workspaceId || queueingFavorite.value || isReadOnlyVault.value) return;
    const en = locale.value === 'en-US';
    queueingFavorite.value = true;
    try {
      const doc = item.kind === 'document' ? docs.value.find(candidate => candidate.assetId === item.assetId)
        ?? docs.value.find(candidate => matchesFavoriteDoc(item, candidate)) : undefined;
      if (item.kind === 'document' && !doc) throw Error(en ? 'The source document is unavailable.' : '收藏的原文已找不到。');
      const text = [
        doc ? '# ' + item.title : '',
        doc ? (en ? 'Source file: ' : '来源文件：') + doc.relPath : '',
        purpose ? (en ? 'Folder purpose: ' : '分类用途：') + purpose : '',
        item.note ? (en ? 'Use this source to: ' : '资料用途：') + item.note : '',
      ].filter(Boolean).join('\n\n');
      const input = item.kind === 'url'
        ? { kind: 'link' as const, url: item.url, title: item.title, text }
        : { kind: 'text' as const, title: item.title, text };
      const seed = new TextEncoder().encode(JSON.stringify([item.id, input]));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', seed));
      if (workspaceId !== workspace.value?.workspaceId) return;
      const requestId = 'favorite_' + [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
      const result = await bridge.createQuickCapture({ ...input, requestId });
      if (workspaceId !== workspace.value?.workspaceId) return;
      if (!result.isSuccess || !result.data) throw Error(result.errorMsg || (en ? 'Could not queue source.' : '加入待归纳失败。'));
      await loadAll();
      showNotice(result.data.deduplicated
        ? (en ? 'This source has already been submitted.' : '这份资料已提交过归纳。')
        : (en ? 'Added to Quick Notes for review.' : '已加入随手记的待归纳队列。'));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : (en ? 'Could not queue source.' : '加入待归纳失败。'), { tone: 'error' });
    } finally {
      queueingFavorite.value = false;
    }
  }

  function isLate(todo: WorkbenchTodo): boolean {
    return !todo.done && Boolean(todo.dueDate) && todo.dueDate < sampleDay.value;
  }

  function todoSubLabel(todo: WorkbenchTodo): string {
    if (todo.status === 'cancelled') return tr('todos.cancelled');
    if (todo.done) return tr('todos.done');
    const parts: string[] = [];
    const base = todo.subtitle || (todo.dueDate ? todo.dueDate : '');
    if (base) {
      parts.push((isLate(todo) ? tr('todos.overduePrefix') : '') + base);
    }
    if (todo.reminderAt) {
      const ms = Date.parse(todo.reminderAt);
      if (Number.isFinite(ms)) {
        const d = new Date(ms);
        const pad = (n: number) => String(n).padStart(2, '0');
        parts.push(
          `🔔 ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
        );
      }
    }
    if (todo.subtasks?.length) {
      const doneCount = todo.subtasks.filter((s) => s.done).length;
      parts.push(`${doneCount}/${todo.subtasks.length}`);
    }
    if (todo.tags?.length) {
      parts.push(
        todo.tags
          .slice(0, 2)
          .map((tg) => `#${tg}`)
          .join(' '),
      );
    }
    return parts.length ? parts.join(' · ') : tr('todos.pending');
  }

  function highlightTermsParts(text: string, terms: string[]): Array<{ text: string; hit: boolean }> {
    const cleaned = terms
      .map((t) => t.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!cleaned.length || !text) return [{ text, hit: false }];
    const re = new RegExp(`(${cleaned.join('|')})`, 'gi');
    const out: Array<{ text: string; hit: boolean }> = [];
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (match.index > lastIdx) {
        out.push({ text: text.slice(lastIdx, match.index), hit: false });
      }
      out.push({ text: match[0], hit: true });
      lastIdx = match.index + match[0].length;
      if (match[0].length === 0) re.lastIndex += 1;
    }
    if (lastIdx < text.length) {
      out.push({ text: text.slice(lastIdx), hit: false });
    }
    return out.length ? out : [{ text, hit: false }];
  }

  let loadEpoch = 0;
  async function loadAll(): Promise<void> {
    const epoch = ++loadEpoch;
    if (!window.oneark) {
      loading.value = false;
      return;
    }
    const [stateRes, snapRes, listSnapsRes, notifRes] = await Promise.all([
      window.oneark.app.getState(),
      window.oneark.workbench.getSnapshot(),
      window.oneark.ui.listSnapshots(),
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
        activeContainerCode.value &&
        !snapRes.data.containers.some((c) => c.containerCode === activeContainerCode.value)
      ) {
        activeContainerCode.value = '';
      }
    }
    if (listSnapsRes.isSuccess && listSnapsRes.data) {
      snapshots.value = listSnapsRes.data;
    }
    if (notifRes.isSuccess && notifRes.data) {
      notificationStatus.value = notifRes.data;
    }
    if (activePrimaryView.value === 'memory') {
      void loadPersonalMemory();
    }
    void loadDreamState();
    loading.value = false;
  }

  async function refreshGoals(expectedWorkspaceId: string): Promise<void> {
    if (!window.oneark || expectedWorkspaceId !== workspace.value?.workspaceId) return;
    const res = await window.oneark.workbench.goalOverview();
    if (expectedWorkspaceId !== workspace.value?.workspaceId || !snapshot.value) return;
    if (res.isSuccess && res.data) {
      snapshot.value = { ...snapshot.value, goalOverview: res.data };
    } else {
      showNotice(res.errorMsg || tr('goals.loadError'), { tone: 'error' });
    }
  }

  function selectGoal(goalId: string): void {
    if (currentPage.value?.kind === 'goal') currentPage.value.goalId = goalId;
  }

  let homeSavedScrollTop = 0;

  function openPage(entry: PageEntry): void {
    closeSearch();
    menuOpen.value = false;
    if (pageStack.value.length === 0) {
      homeSavedScrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    } else {
      const top = pageStack.value.at(-1);
      if (top && workspaceElRef.value) {
        top.savedScrollTop = workspaceElRef.value.scrollTop;
      }
    }
    if (entry.kind === 'files' || entry.kind === 'inbox' || entry.kind === 'memory') {
      pageFileLimit.value = ALL_FILES_BATCH;
    }
    pageStack.value.push(entry);
    void nextTick(() => {
      if (workspaceElRef.value) workspaceElRef.value.scrollTop = 0;
    });
  }

  function popPage(): void {
    const popped = pageStack.value.pop();
    externalChangeNotice.value = null;
    const nextTop = pageStack.value.at(-1);
    if (nextTop?.kind === 'document' && nextTop.docId) {
      const found = docs.value.find((d) => d.assetId === nextTop.docId);
      frozenReaderDoc.value = found ? { ...found } : null;
    } else {
      frozenReaderDoc.value = null;
    }
    void nextTick(() => {
      if (nextTop && workspaceElRef.value) {
        workspaceElRef.value.scrollTop = nextTop.savedScrollTop ?? 0;
      } else if (!nextTop) {
        window.scrollTo({ top: homeSavedScrollTop, behavior: 'instant' as ScrollBehavior });
      }
    });
    if (
      popped?.kind === 'document' &&
      popped.justReadDocId &&
      activeFilter.value === 'unread_only' &&
      pageStack.value.length === 0
    ) {
      const id = popped.justReadDocId;
      showNotice(locale.value === 'en-US' ? 'Marked as read' : '已标为已读', {
        actionLabel: locale.value === 'en-US' ? 'Undo' : '撤销',
        onAction: () => void markDocUnread(id),
      });
    }
  }

  async function openDoc(doc: WorkbenchDoc, options: Pick<PageEntry, 'highlightTerms' | 'point' | 'fragment'> = {}): Promise<void> {
    const wasUnread = doc.readStatus === 'unread';
    frozenReaderDoc.value = { ...doc };
    externalChangeNotice.value = null;
    openPage({
      kind: 'document',
      docId: doc.assetId,
      justReadDocId: wasUnread ? doc.assetId : undefined,
      point: options.point,
      fragment: options.fragment,
      highlightTerms: options.highlightTerms?.length ? [...options.highlightTerms] : undefined,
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

  async function revealDocInFinder(relPath: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workspace.revealFile(relPath);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to reveal file', { tone: 'error' });
    }
  }

  async function setDocReadState(assetId: string, read: boolean): Promise<void> {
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

  async function handleOpenNotificationSettings(): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.app.openNotificationSettings();
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Unable to open system settings', { tone: 'error' });
    }
  }

  function openModal(kind: ModalKind, targetId?: string): void {
    closeSearch();
    modalKind.value = kind;
    if (kind === 'taskDetail') selectedTaskId.value = targetId ?? null;
    if (kind === 'reviewDetail') selectedReviewId.value = targetId ?? null;
    if (kind === 'question' && !questionDraft.value && reflection.value?.answerText) {
      questionDraft.value = reflection.value.answerText;
    }
    void nextTick(() => {
      const dialog = modalRef.value;
      if (dialog && !dialog.open) {
        dialog.showModal();
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches && dialog.animate) {
          dialog.animate([{ opacity: 0.35 }, { opacity: 1 }], {
            duration: 140,
            easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)',
          });
        }
      }
      const autoFocus = dialog?.querySelector<HTMLElement>('input, textarea');
      autoFocus?.focus();
    });
  }

  function closeModal(saved = false): void {
    const prevKind = modalKind.value;
    modalDatePickerOpen.value = null;
    if (modalRef.value?.open) {
      modalRef.value.close();
    }
    modalKind.value = null;
    if (!saved) {
      const hasQuickDraft =
        quickDraft.value.trim().length > 0 ||
        quickUrlDraft.value.trim().length > 0 ||
        quickTitleDraft.value.trim().length > 0 ||
        quickFilePaths.value.length > 0;
      const hasDraft =
        (prevKind === 'quick' && hasQuickDraft) ||
        (prevKind === 'newTask' &&
          (taskTitleDraft.value.trim().length > 0 ||
            taskStartDraft.value.length > 0 ||
            taskDueDraft.value.length > 0 ||
            taskProjectDraft.value.trim().length > 0 ||
            taskTagsDraft.value.trim().length > 0 ||
            taskDescDraft.value.trim().length > 0)) ||
        (prevKind === 'question' && questionDraft.value.trim() !== (reflection.value?.answerText ?? ''));
      if (hasDraft) {
        showNotice(
          locale.value === 'en-US'
            ? 'Draft kept in memory — reopen to continue'
            : '草稿暂留本页，再次打开可继续',
        );
      }
    }
  }

  async function openExternalUrl(url: string): Promise<void> {
    if (!window.oneark || !url) return;
    const res = await window.oneark.workspace.openExternalUrl(url);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to open URL', { tone: 'error' });
    }
  }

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

  let newTaskRequest = newCaptureRequestId();
  async function submitNewTodo(): Promise<void> {
    const title = taskTitleDraft.value.trim();
    if (!title || !window.oneark) {
      showNotice(locale.value === 'en-US' ? 'Title is required.' : '请输入待办标题。', { tone: 'error' });
      return;
    }
    const start = taskStartDraft.value;
    const due = taskDueDraft.value;
    const projectName = taskProjectDraft.value.trim();
    const tags = taskTagsDraft.value
      .split(/[,，\s]+/)
      .map((s) => s.replace(/^#+/, '').trim())
      .filter(Boolean);
    const res = await window.oneark.workbench.createTodo(
      {
        title,
        priority: taskPriorityDraft.value,
        startDate: start,
        dueDate: due,
        projectName,
        description: taskDescDraft.value.trim(),
        tags,
      },
      newTaskRequest,
    );
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to create task', { tone: 'error' });
      return;
    }
    const createdId = res.data.taskId;
    newTaskRequest = newCaptureRequestId();
    taskTitleDraft.value = '';
    taskPriorityDraft.value = 'P2';
    taskStartDraft.value = '';
    taskDueDraft.value = '';
    taskProjectDraft.value = '';
    taskTagsDraft.value = '';
    taskDescDraft.value = '';
    closeModal(true);
    await loadAll();
    if (activePrimaryView.value === 'tasks') {
      selectedTaskId.value = createdId;
    }
    if (due && due > sampleDay.value && activePrimaryView.value !== 'tasks') {
      showNotice(locale.value === 'en-US' ? `Scheduled for ${due}` : `已添加至 ${due}`, {
        actionLabel: locale.value === 'en-US' ? 'All Tasks' : '查看全部待办',
        onAction: () => switchPrimaryView('tasks', createdId),
      });
    } else {
      showNotice(locale.value === 'en-US' ? 'Task added' : '已添加待办');
    }
  }

  async function submitReflection(): Promise<void> {
    const text = questionDraft.value.trim();
    if (!text || !window.oneark) {
      showNotice(locale.value === 'en-US' ? 'Please enter your reflection.' : '请输入你的理解。', {
        tone: 'error',
      });
      return;
    }
    const res = await window.oneark.workbench.saveReflection(text);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to save reflection', { tone: 'error' });
      return;
    }
    closeModal(true);
    await loadAll();
    showNotice(locale.value === 'en-US' ? 'Reflection saved' : '已保存回顾理解');
  }

  async function handleDecideReview(decision: 'accepted' | 'rejected'): Promise<void> {
    if (!selectedReviewId.value || !window.oneark) return;
    const res = await window.oneark.workbench.decideReview(selectedReviewId.value, decision);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to submit decision', { tone: 'error' });
      return;
    }
    closeModal(true);
    await loadAll();
    showNotice(
      decision === 'accepted'
        ? locale.value === 'en-US'
          ? 'Proposal approved'
          : '已采纳提案'
        : locale.value === 'en-US'
          ? 'Proposal rejected'
          : '已拒绝提案',
    );
  }

  // 就地搜索逻辑（后端 SQLite index.db）
  function resetTransientWorkspaceUiState(): void {
    closeSearch();
    pageStack.value = [];
    resetFileFilters();
    favoriteUrlDraft.value = '';
    favoriteTitleDraft.value = '';
    favoriteFolderDraft.value = null;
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

  const {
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
    busy,
    snapshot,
    appState,
    displayNameDraft,
    effectiveDisplayName,
    resetTransientWorkspaceUiState,
    formatBytes,
  });

  function handleModalBackdropClick(event: MouseEvent): void {
    const dialog = modalRef.value;
    if (!dialog || event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      closeModal();
    }
  }

  function onGlobalKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (
      ((event.metaKey && event.key === '[') || (event.altKey && event.key === 'ArrowLeft')) &&
      !modalKind.value &&
      pageStack.value.length > 0
    ) {
      event.preventDefault();
      popPage();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === '\\' && !modalKind.value && !currentPage.value) {
      event.preventDefault();
      toggleSidebarVisibility();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === ',' && !modalKind.value) {
      event.preventDefault();
      profileMenuOpen.value = false;
      if (currentPage.value?.kind !== 'settings') {
        openSettings('general');
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !modalKind.value) {
      if (currentPage.value?.kind === 'document') return;
      event.preventDefault();
      if (searchOpen.value) searchInputRef.value?.focus();
      else void toggleSearch();
      return;
    }
    if (event.key === 'Escape') {
      const readerPanel = document.querySelector<HTMLElement>('.reading-panel:popover-open');
      if (readerPanel) {
        event.preventDefault();
        readerPanel.hidePopover();
        return;
      }
      if (modalKind.value) {
        event.preventDefault();
        closeModal();
      } else if (profileMenuOpen.value) {
        event.preventDefault();
        profileMenuOpen.value = false;
      } else if (searchOpen.value) {
        event.preventDefault();
        closeSearch(true);
      } else if (menuOpen.value) {
        menuOpen.value = false;
      } else if (pageStack.value.length > 0) {
        event.preventDefault();
        popPage();
      }
    }
  }

  function onGlobalPointerDown(event: PointerEvent): void {
    if (
      profileMenuOpen.value &&
      !profileMenuRef.value?.contains(event.target as Node) &&
      !profileBtnRef.value?.contains(event.target as Node)
    ) {
      profileMenuOpen.value = false;
    }
    if (
      searchOpen.value &&
      !modalKind.value &&
      !lookupRef.value?.contains(event.target as Node) &&
      !searchBtnRef.value?.contains(event.target as Node)
    ) {
      closeSearch();
    }
  }

  function onModalWheel(event: WheelEvent): void {
    if (!modalKind.value || !modalRef.value) return;
    const target = event.target as HTMLElement | null;
    if (
      !modalRef.value.contains(target) ||
      (modalRef.value.scrollHeight <= modalRef.value.clientHeight && !target?.closest('textarea'))
    ) {
      event.preventDefault();
    }
  }

  function onGlobalDragGuard(event: DragEvent): void {
    // Prevent accidental OS file drops outside quick-capture dropzone from navigating the window.
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault();
    }
  }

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
    }
    window.addEventListener('keydown', onGlobalKeydown);
    window.addEventListener('pointerdown', onGlobalPointerDown);
    window.addEventListener('resize', positionLookup);
    window.addEventListener('dragover', onGlobalDragGuard);
    window.addEventListener('drop', onGlobalDragGuard);
    window.addEventListener('message', onReaderIframeMessage);
    greetingTimer = setInterval(() => {
      greetingClock.value = new Date();
    }, 60_000);
  });

  onUnmounted(() => {
    if (noticeTimer) clearTimeout(noticeTimer);
    if (greetingTimer) clearInterval(greetingTimer);
    for (const fn of cleanups) fn();
    window.removeEventListener('keydown', onGlobalKeydown);
    window.removeEventListener('pointerdown', onGlobalPointerDown);
    window.removeEventListener('resize', positionLookup);
    window.removeEventListener('dragover', onGlobalDragGuard);
    window.removeEventListener('drop', onGlobalDragGuard);
    window.removeEventListener('message', onReaderIframeMessage);
  });

  return {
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
    tr,
    readerLightboxSrc,
    readerLightboxAlt,
    readerLightboxSvg,
    closeReaderLightbox,
    showNotice,
    docToneClass,
    docMeta,
    loadAll,
    openDoc,
    openDocById,
    openDocExternally,
    revealDocInFinder,
    setDocReadState,
    handleRescan,
    handleTestNotification,
    handleOpenNotificationSettings,
    openModal,
    openExternalUrl,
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
      favorites,
      workspace,
      SKIP_REASON_CODES,
      ROLE_OPTIONS,
      appState,
      snapshots,
      busy,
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
