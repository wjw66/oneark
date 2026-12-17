import { type Ref, computed, ref, watch } from 'vue';
import type {
  DirectoryContainer,
  FileFilterCode,
  FileTypeCode,
  LocaleCode,
  WorkbenchDoc,
} from '../../../contracts';

import type { PageEntry } from '../../app/navigation';

const DEFAULT_FILE_FILTER: FileFilterCode = 'recent_added';

interface Options {
  docs: Readonly<Ref<WorkbenchDoc[]>>;
  containers: Readonly<Ref<DirectoryContainer[]>>;
  currentPage: Readonly<Ref<PageEntry | null>>;
  locale: Readonly<Ref<LocaleCode>>;
  sampleDay: Readonly<Ref<string>>;
}

export function useFileFilters({ docs, containers, currentPage, locale, sampleDay }: Options) {
  type TimeRangeCode = 'all' | '1d' | '7d' | '30d';
  const TIME_RANGE_CODES: TimeRangeCode[] = ['all', '1d', '7d', '30d'];
  const HOME_INITIAL_LIMIT = 6;
  const HOME_STEP = 10;
  const HOME_MAX_LIMIT = 24;
  const ALL_FILES_BATCH = 40;

  const activeContainerCode = ref<string>('');
  const activeFilter = ref<FileFilterCode>(DEFAULT_FILE_FILTER);
  const activeTimeRange = ref<TimeRangeCode>('all');
  const activeFileType = ref<'all' | FileTypeCode>('all');
  const homeFileLimit = ref(HOME_INITIAL_LIMIT);
  const pageFileLimit = ref(ALL_FILES_BATCH);

  // 整页堆栈

  const inboxDocs = computed(() =>
    docs.value.filter((d) => d.isInbox || d.containerCode === 'inbox' || d.semanticRole === 'inbox'),
  );

  const activeContainerObj = computed<DirectoryContainer | null>(
    () => containers.value.find((c) => c.containerCode === activeContainerCode.value) ?? null,
  );

  const availableFileTypes = computed<FileTypeCode[]>(() => {
    const order: FileTypeCode[] = ['md', 'html', 'pdf', 'image', 'txt', 'office', 'audio', 'video', 'note'];
    const present = new Set<FileTypeCode>(docs.value.map((d) => d.fileTypeCode));
    return order.filter((t) => present.has(t));
  });

  function matchesTimeAndType(doc: WorkbenchDoc): boolean {
    if (activeFileType.value !== 'all' && doc.fileTypeCode !== activeFileType.value) {
      return false;
    }
    if (activeTimeRange.value !== 'all') {
      const days = activeTimeRange.value === '1d' ? 1 : activeTimeRange.value === '7d' ? 7 : 30;
      const cutoff = Date.now() - days * 86_400_000;
      const ts = doc.mtimeMs || Date.parse(doc.firstSeenAt) || 0;
      if (ts < cutoff) return false;
    }
    return true;
  }

  const hasActiveFileFilter = computed(
    () =>
      Boolean(activeContainerCode.value) ||
      activeFilter.value !== DEFAULT_FILE_FILTER ||
      activeTimeRange.value !== 'all' ||
      activeFileType.value !== 'all',
  );

  const filteredDocsAll = computed(() => {
    const list = docs.value.filter((d) => {
      if (activeContainerCode.value && d.containerCode !== activeContainerCode.value) return false;
      return matchesTimeAndType(d);
    });

    if (activeFilter.value === 'unread_only') {
      return list
        .filter((d) => d.readStatus === 'unread')
        .sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt) || b.mtimeMs - a.mtimeMs);
    }

    if (activeFilter.value === 'recent_added') {
      return [...list].sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt) || b.mtimeMs - a.mtimeMs);
    }

    // unread_first: newly discovered unread first, then baseline unknown / read by mtime
    return [...list].sort((a, b) => {
      const rank = (d: WorkbenchDoc) => (d.readStatus === 'unread' ? 0 : d.readStatus === 'unknown' ? 1 : 2);
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      if (a.readStatus === 'unread') {
        const seenDiff = b.firstSeenAt.localeCompare(a.firstSeenAt);
        if (seenDiff !== 0) return seenDiff;
      }
      return b.mtimeMs - a.mtimeMs;
    });
  });

  const unreadCountInScope = computed(
    () =>
      docs.value.filter(
        (d) =>
          (!activeContainerCode.value || d.containerCode === activeContainerCode.value) &&
          matchesTimeAndType(d) &&
          d.readStatus === 'unread',
      ).length,
  );

  const visibleHomeDocs = computed(() => filteredDocsAll.value.slice(0, homeFileLimit.value));

  function resetFileFilters(): void {
    activeContainerCode.value = '';
    activeFilter.value = DEFAULT_FILE_FILTER;
    activeTimeRange.value = 'all';
    activeFileType.value = 'all';
    homeFileLimit.value = HOME_INITIAL_LIMIT;
    pageFileLimit.value = ALL_FILES_BATCH;
  }

  watch([activeContainerCode, activeFilter, activeTimeRange, activeFileType], () => {
    homeFileLimit.value = HOME_INITIAL_LIMIT;
    pageFileLimit.value = ALL_FILES_BATCH;
  });

  // 首页待办区：显示全部活跃未完成待办（排除已取消）及今日已完成项

  const pageFileList = computed(() => {
    if (currentPage.value?.kind === 'inbox') return inboxDocs.value;
    if (currentPage.value?.kind === 'memory') {
      return docs.value.filter((d) => d.semanticRole === 'personal');
    }
    return filteredDocsAll.value;
  });

  const visiblePageFiles = computed(() => pageFileList.value.slice(0, pageFileLimit.value));
  return {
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
  };
}
