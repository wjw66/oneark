import { type Ref, computed, nextTick, ref, watch } from 'vue';
import type { WorkbenchSearchResult } from '../../../contracts';

import type { PageEntry } from '../../app/navigation';

interface Options {
  currentPage: Readonly<Ref<PageEntry | null>>;
  showNotice: (
    text: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
}

export function useSearch({ currentPage, showNotice }: Options) {
  const searchOpen = ref(false);
  const searchQuery = ref('');
  const searchIncludeArchived = ref(true);
  const searchResults = ref<WorkbenchSearchResult>({ docs: [], docHits: [], todos: [], terms: [] });
  const searchBtnRef = ref<HTMLButtonElement | null>(null);
  const searchInputRef = ref<HTMLInputElement | null>(null);
  const lookupRef = ref<HTMLElement | null>(null);
  const lookupStyle = ref<Record<string, string>>({});

  // 阅读页外部修改保护快照与刷新提示条

  const activeSearchHits = computed(() => searchResults.value.docHits.filter((h) => !h.isArchived));
  const archivedSearchHits = computed(() => searchResults.value.docHits.filter((h) => h.isArchived));

  function positionLookup(): void {
    if (!searchOpen.value) return;
    const width = document.documentElement.clientWidth;
    const anchor = searchBtnRef.value?.getBoundingClientRect();
    const anchored = !currentPage.value && anchor && anchor.bottom > 0;
    const top = anchored ? anchor.bottom + 10 : 18;
    const panelWidth = Math.min(500, width - 24);
    const right = anchored ? width - anchor.right : (width - panelWidth) / 2;
    lookupStyle.value = {
      right: `${Math.max(12, Math.min(right, width - panelWidth - 12))}px`,
      top: `${top}px`,
      maxHeight: `${Math.min(480, window.innerHeight - top - 14)}px`,
    };
  }

  let queryEpoch = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  function clearSearchTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  async function runSearch(): Promise<void> {
    clearSearchTimer();
    if (!window.oneark) return;
    const epoch = ++queryEpoch;
    const res = await window.oneark.workbench.search(searchQuery.value, {
      includeArchived: searchIncludeArchived.value,
    });
    if (epoch === queryEpoch && res.isSuccess && res.data) {
      searchResults.value = res.data;
    }
  }

  async function toggleSearch(): Promise<void> {
    if (searchOpen.value) {
      closeSearch(true);
      return;
    }
    searchOpen.value = true;
    await nextTick();
    positionLookup();
    searchInputRef.value?.focus({ preventScroll: true });
    await runSearch();
  }

  function closeSearch(restoreFocus = false): void {
    if (!searchOpen.value) return;
    clearSearchTimer();
    queryEpoch++;
    searchOpen.value = false;
    if (restoreFocus) {
      searchBtnRef.value?.focus({ preventScroll: true });
    }
  }

  watch([searchQuery, searchIncludeArchived], () => {
    if (!searchOpen.value) return;
    clearSearchTimer();
    if (!searchQuery.value.trim()) {
      void runSearch();
      return;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void runSearch();
    }, 100);
  });

  function handleSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const rows = [...(lookupRef.value?.querySelectorAll<HTMLElement>('#hits .file, #hits .entry') ?? [])];
    if (event.key === 'Enter' && event.target === searchInputRef.value) {
      event.preventDefault();
      rows[0]?.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const currentIdx = rows.indexOf(event.target as HTMLElement);
      const next = currentIdx + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) searchInputRef.value?.focus();
      else rows[next]?.focus();
    }
  }
  return {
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
  };
}
