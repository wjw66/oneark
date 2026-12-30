import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue';
import type { FileFilterCode, LocaleCode, WorkbenchDoc, WorkbenchReflection } from '../../contracts';
import type { ModalKind, PageEntry, PrimaryView, SettingsTab, WorkbenchNotice } from './navigation';

export interface ShellHooks {
  closeSearch: (restoreFocus?: boolean) => void;
  toggleSearch: () => Promise<void> | void;
  searchOpen: Ref<boolean>;
  searchBtnRef: Ref<HTMLButtonElement | null>;
  searchInputRef: Ref<HTMLInputElement | null>;
  lookupRef: Ref<HTMLElement | null>;
  workspaceElRef: Ref<HTMLElement | null>;
  frozenReaderDoc: Ref<WorkbenchDoc | null>;
  externalChangeNotice: Ref<{ kind: 'modified' | 'deleted' | 'renamed'; newRelPath?: string } | null>;
  activeFilter: Ref<FileFilterCode>;
  pageFileLimit: Ref<number>;
  allFilesBatch: number;
  markDocUnread: (assetId: string) => Promise<void>;
  refreshSnapshotLight: () => Promise<void>;
  loadPersonalMemory: () => Promise<void>;
  refreshFavorites: () => Promise<void>;
  loadDreamState: () => Promise<void>;
  hasUnsavedDraft: (kind: ModalKind) => boolean;
  onOpenBriefEntry?: (briefId: string) => void;
  canStepTabBack?: () => boolean;
  canStepTabForward?: () => boolean;
  stepTabBack?: () => boolean;
  stepTabForward?: () => boolean;
}

export function useWorkbenchShell(options: {
  locale: ComputedRef<LocaleCode>;
  isDemo: ComputedRef<boolean>;
  docs: ComputedRef<WorkbenchDoc[]>;
  reflection: ComputedRef<WorkbenchReflection | null>;
  selectedTaskId: Ref<string | null>;
  selectedGoalId: Ref<string | undefined>;
  selectedReviewId: Ref<string | null>;
  questionDraft: Ref<string>;
}) {
  const {
    locale,
    isDemo,
    docs,
    reflection,
    selectedTaskId,
    selectedGoalId,
    selectedReviewId,
    questionDraft,
  } = options;

  let hooks: ShellHooks | null = null;
  function bindShellHooks(nextHooks: ShellHooks): void {
    hooks = nextHooks;
  }

  const notice = ref<WorkbenchNotice | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  function showNotice(
    text: string,
    opts: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void; duration?: number } = {},
  ): void {
    if (noticeTimer) clearTimeout(noticeTimer);
    notice.value = { text, ...opts };
    noticeTimer = setTimeout(
      () => {
        notice.value = null;
      },
      opts.duration ?? (opts.actionLabel ? 8000 : 2800),
    );
  }

  function disposeNotice(): void {
    if (noticeTimer) clearTimeout(noticeTimer);
  }

  const menuOpen = ref(false);
  const profileMenuOpen = ref(false);
  const profileMenuRef = ref<HTMLElement | null>(null);
  const profileBtnRef = ref<HTMLButtonElement | null>(null);

  const activePrimaryView = ref<PrimaryView>('today');
  const filesInitialFolder = ref<string>('');
  const inboxInitialTab = ref<'pending' | 'digested'>('pending');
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
  const pageStack = ref<PageEntry[]>([]);
  const currentPage = computed(() => pageStack.value.at(-1) ?? null);
  const settingsTab = ref<SettingsTab>('general');
  const showAllBriefRecs = ref(false);

  function switchPrimaryView(view: PrimaryView, focusId?: string): void {
    const prevView = activePrimaryView.value;
    hooks?.closeSearch();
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
    } else if (view === 'goals') {
      if (focusId) selectedGoalId.value = focusId;
      void hooks?.refreshSnapshotLight();
    } else if (view === 'files') {
      filesInitialFolder.value = focusId ?? '';
    } else if (view === 'inbox') {
      inboxInitialTab.value = focusId === 'digested' ? 'digested' : 'pending';
    } else if (view === 'memory') {
      void hooks?.loadPersonalMemory();
    } else if (view === 'favorites') {
      void hooks?.refreshFavorites();
    } else if (view === 'reviews') {
      if (focusId) selectedReviewId.value = focusId;
      void hooks?.loadDreamState();
    } else if (view === 'runs') {
      void hooks?.loadDreamState();
    }
  }

  let homeSavedScrollTop = 0;

  function isReaderPageKind(kind: PageEntry['kind'] | undefined): boolean {
    return kind === 'document' || kind === 'brief' || kind === 'web';
  }

  function openPage(entry: PageEntry): void {
    hooks?.closeSearch();
    menuOpen.value = false;
    if (entry.kind === 'brief' && entry.briefId) {
      hooks?.onOpenBriefEntry?.(entry.briefId);
    }
    const top = pageStack.value.at(-1);
    if (top && isReaderPageKind(top.kind) && isReaderPageKind(entry.kind)) {
      const preservedJustRead = entry.justReadDocId ?? top.justReadDocId;
      pageStack.value[pageStack.value.length - 1] = {
        ...entry,
        justReadDocId: preservedJustRead,
      };
      void nextTick(() => {
        if (hooks?.workspaceElRef.value) {
          hooks.workspaceElRef.value.scrollTop = 0;
        }
      });
      return;
    }
    if (pageStack.value.length === 0) {
      homeSavedScrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    } else if (top && hooks?.workspaceElRef.value) {
      top.savedScrollTop = hooks.workspaceElRef.value.scrollTop;
    }
    if ((entry.kind === 'files' || entry.kind === 'inbox' || entry.kind === 'memory') && hooks) {
      hooks.pageFileLimit.value = hooks.allFilesBatch;
    }
    pageStack.value.push(entry);
    void nextTick(() => {
      if (hooks?.workspaceElRef.value) {
        hooks.workspaceElRef.value.scrollTop = 0;
      }
    });
  }

  function openSettings(tab: SettingsTab = 'general'): void {
    settingsTab.value = tab === 'briefs' && isDemo.value ? 'general' : tab;
    openPage({ kind: 'settings' });
  }

  function popPage(): void {
    const popped = pageStack.value.pop();
    if (hooks) hooks.externalChangeNotice.value = null;
    const nextTop = pageStack.value.at(-1);
    if (hooks) {
      if (nextTop?.kind === 'document' && nextTop.docId) {
        const found = docs.value.find((d) => d.assetId === nextTop.docId);
        hooks.frozenReaderDoc.value = found ? { ...found } : null;
      } else {
        hooks.frozenReaderDoc.value = null;
      }
    }
    void nextTick(() => {
      if (nextTop && hooks?.workspaceElRef.value) {
        hooks.workspaceElRef.value.scrollTop = nextTop.savedScrollTop ?? 0;
      } else if (!nextTop) {
        window.scrollTo({ top: homeSavedScrollTop, behavior: 'instant' as ScrollBehavior });
      }
    });
    if (
      popped?.kind === 'document' &&
      popped.justReadDocId &&
      hooks?.activeFilter.value === 'unread_only' &&
      pageStack.value.length === 0
    ) {
      const id = popped.justReadDocId;
      showNotice(locale.value === 'en-US' ? 'Marked as read' : '已标为已读', {
        actionLabel: locale.value === 'en-US' ? 'Undo' : '撤销',
        onAction: () => void hooks?.markDocUnread(id),
      });
    }
  }

  const modalRef = ref<HTMLDialogElement | null>(null);
  const modalKind = ref<ModalKind>(null);
  const modalDatePickerOpen = ref<null | 'start' | 'due'>(null);

  function openModal(kind: ModalKind, targetId?: string): void {
    hooks?.closeSearch();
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
    if (!saved && hooks?.hasUnsavedDraft(prevKind)) {
      showNotice(
        locale.value === 'en-US'
          ? 'Draft kept in memory — reopen to continue'
          : '草稿暂留本页，再次打开可继续',
      );
    }
  }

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

  function onGlobalKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (
      ((event.metaKey && event.key === '[') || (event.altKey && event.key === 'ArrowLeft')) &&
      !modalKind.value
    ) {
      if (hooks?.canStepTabBack?.() && hooks.stepTabBack?.()) {
        event.preventDefault();
        return;
      }
      if (pageStack.value.length > 0) {
        event.preventDefault();
        popPage();
        return;
      }
    }
    if (
      ((event.metaKey && event.key === ']') || (event.altKey && event.key === 'ArrowRight')) &&
      !modalKind.value
    ) {
      if (hooks?.canStepTabForward?.() && hooks.stepTabForward?.()) {
        event.preventDefault();
        return;
      }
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
      if (hooks?.searchOpen.value) hooks.searchInputRef.value?.focus();
      else void hooks?.toggleSearch();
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
      } else if (hooks?.searchOpen.value) {
        event.preventDefault();
        hooks.closeSearch(true);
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
      hooks?.searchOpen.value &&
      !modalKind.value &&
      !hooks.lookupRef.value?.contains(event.target as Node) &&
      !hooks.searchBtnRef.value?.contains(event.target as Node)
    ) {
      hooks.closeSearch();
    }
  }

  function onGlobalDragGuard(event: DragEvent): void {
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault();
    }
  }

  return {
    bindShellHooks,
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
  };
}
