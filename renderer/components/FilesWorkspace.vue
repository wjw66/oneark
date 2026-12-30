<script setup lang="ts">
import { useTrash } from '../modules/trash/useTrash';
import FavoriteButton from '../modules/favorites/FavoriteButton.vue';
import type { useFavorites } from '../modules/favorites/useFavorites';
import ReadingOutline from '../modules/reader/ReadingOutline.vue';
import ReadingTools from '../modules/reader/ReadingTools.vue';
import ReaderTabBar from '../modules/reader/ReaderTabBar.vue';
import WebTabPane from '../modules/reader/WebTabPane.vue';
import type { ReaderTab, useReaderTabs } from '../modules/reader/useReaderTabs';
import { isInlineRenderableDoc } from '../modules/files/useDocumentActions';
import { keepReadingPosition, layout, readingPoint, type ReadingPoint, readingStyle, scrollBehavior, scrollToReadingTarget, useReadingProgress } from '../modules/reader/readingLayout';
import MarkdownHeader from '../modules/reader/MarkdownHeader.vue';
import { readingTone } from '../modules/reader/readingTone';
import {useTree} from '../modules/files/useTree';
import {useDocument} from '../modules/files/useDocument';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  DirectoryContainer,
  FileTypeCode,
  LocaleCode,
  SearchDocHit,
  WorkbenchBrief,
  WorkbenchDoc,
} from '../../contracts';
import {
  compareDocsByCreatedTime,
  formatDocTime,
  labelDocContainer,
  labelFileType,
  labelReadStatus,
  t,
} from '../i18n';
import { ICON_PATHS } from '../icons';
import { highlightPlainTextToHtml, highlightSafeHtml, parseRichMarkdown } from '../markdown';
import { findSection, imageSource, readerLink, resolveVaultTarget, showMissingImage } from '../modules/reader/readerLinks';
import { handleTechnicalClick } from '../modules/reader/technicalBlocks';
import { renderMermaidInContainer } from '../mermaid-render';
import ImageLightbox from './ImageLightbox.vue';

type ReadFilter = 'all' | 'unread' | 'read';
type ContentGroup = 'all' | 'notes' | 'web' | 'pdf' | 'media';
type TimeWindow = 'all' | 'today' | '7d' | '30d';
type SortMode = 'mtime' | 'added' | 'name' | 'unread';

const props = defineProps<{
  favorites?: ReturnType<typeof useFavorites>;
  readerTabs?: ReturnType<typeof useReaderTabs>;
  suspendWebviews?: boolean;
  briefs?: WorkbenchBrief[];
  vaultPath?: string;
  docs: WorkbenchDoc[];
  containers: DirectoryContainer[];
  locale: LocaleCode;
  isDemo: boolean;
  rescanning: boolean;
  initialFolderPath?: string;
}>();

const emit = defineEmits<{
  rescan: [];
  'open-fullscreen': [doc: WorkbenchDoc, highlightTerms: string[], point?: ReadingPoint];
  'open-fullscreen-tab': [tab: ReaderTab];
  'mark-read-state': [assetId: string, read: boolean];
  'mark-batch-read': [docs: WorkbenchDoc[]];
  'open-external': [relPath: string];
  'reveal-file': [relPath: string];
  'open-external-url': [url: string, title?: string];
  'open-system-url': [url: string];
  notify: [text: string, tone?: 'info' | 'error'];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);

// Tree & selection state
const {selectedFolderPath, selectedDocId, expandedFolders, showArchived, treeCollapsed, treeSortMode, vaultDocs, expandAncestors, visibleRootNodes, allFolderPaths, flatTreeRows, totalVisibleFilesCount, activeFolderNode, breadcrumbs} = useTree(props);
// Filter, sort & scoped FTS5 search state
const readFilter = ref<ReadFilter>('all');
const contentGroup = ref<ContentGroup>('all');
const timeWindow = ref<TimeWindow>('all');
const sortMode = ref<SortMode>('added');
const searchQuery = ref('');
const searchScope = ref<'folder' | 'vault'>('folder');
const searchLoading = ref(false);
const searchHits = ref<SearchDocHit[]>([]);
const searchTerms = ref<string[]>([]);
const activeHighlightTerms = ref<string[]>([]);
const listLimit = ref(50);

const inlineReaderBodyRef = ref<HTMLElement | null>(null);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

// Obsidian-grade resizable directory tree & collapsible right-docked inline Outline
const TREE_WIDTH_KEY = 'oneark.files.treeWidth';
const DEFAULT_TREE_WIDTH = 248;
const MIN_TREE_WIDTH = 196;
const MAX_TREE_WIDTH = 460;

function restoreTreeWidth(): number {
  try {
    const raw = Number(localStorage.getItem(TREE_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_TREE_WIDTH && raw <= MAX_TREE_WIDTH) {
      return Math.round(raw);
    }
  } catch {
    // Ignore storage read errors.
  }
  return DEFAULT_TREE_WIDTH;
}

const treeWidthPx = ref<number>(restoreTreeWidth());
const treeResizing = ref(false);
let treeResizeStartX = 0;
let treeResizeStartW = DEFAULT_TREE_WIDTH;

function persistTreeWidth(px: number): void {
  try {
    localStorage.setItem(TREE_WIDTH_KEY, String(px));
  } catch {
    // Ignore storage write errors.
  }
}

function onTreeResizerMove(event: PointerEvent): void {
  if (!treeResizing.value) return;
  const next = Math.round(
    Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, treeResizeStartW + (event.clientX - treeResizeStartX))),
  );
  treeWidthPx.value = next;
}

function stopTreeResize(): void {
  if (!treeResizing.value) return;
  treeResizing.value = false;
  document.body.classList.remove('is-tree-resizing');
  window.removeEventListener('pointermove', onTreeResizerMove);
  window.removeEventListener('pointerup', stopTreeResize);
  window.removeEventListener('pointercancel', stopTreeResize);
  persistTreeWidth(treeWidthPx.value);
}

function onTreeResizerDown(event: PointerEvent): void {
  if (event.button !== 0 || treeCollapsed.value) return;
  event.preventDefault();
  treeResizing.value = true;
  treeResizeStartX = event.clientX;
  treeResizeStartW = treeWidthPx.value;
  document.body.classList.add('is-tree-resizing');
  window.addEventListener('pointermove', onTreeResizerMove);
  window.addEventListener('pointerup', stopTreeResize);
  window.addEventListener('pointercancel', stopTreeResize);
}

function resetTreeWidth(): void {
  treeWidthPx.value = DEFAULT_TREE_WIDTH;
  persistTreeWidth(DEFAULT_TREE_WIDTH);
}

const INLINE_TOC_KEY = 'oneark.files.tocOpen';
const inlineTocOpen = ref<boolean>(
  (() => {
    try {
      return localStorage.getItem(INLINE_TOC_KEY) === '1';
    } catch {
      return false;
    }
  })(),
);
const inlineOutlineExpanded = ref<string[]>([]);

function toggleInlineToc(): void {
  inlineTocOpen.value = !inlineTocOpen.value;
  try {
    localStorage.setItem(INLINE_TOC_KEY, inlineTocOpen.value ? '1' : '0');
  } catch {
    // Ignore storage write errors.
  }
}

function matchesContentGroup(typeCode: FileTypeCode, group: ContentGroup): boolean {
  if (group === 'all') return true;
  if (group === 'notes') return typeCode === 'md' || typeCode === 'txt' || typeCode === 'note';
  if (group === 'web') return typeCode === 'html';
  if (group === 'pdf') return typeCode === 'pdf';
  if (group === 'media') return typeCode === 'image' || typeCode === 'audio' || typeCode === 'video';
  return true;
}

function matchesTimeWindow(doc: WorkbenchDoc, win: TimeWindow): boolean {
  if (win === 'all') return true;
  if (!doc.mtimeMs) return false;
  const now = new Date();
  if (win === 'today') {
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return doc.mtimeMs >= startOfToday;
  }
  const days = win === '7d' ? 7 : 30;
  return Date.now() - doc.mtimeMs <= days * 86_400_000;
}

function matchesReadFilter(doc: WorkbenchDoc, rf: ReadFilter): boolean {
  if (rf === 'all') return true;
  if (rf === 'unread') return doc.readStatus === 'unread';
  return doc.readStatus === 'read';
}

function matchesFolderScope(doc: WorkbenchDoc, folderPath: string): boolean {
  if (!folderPath) return true;
  const norm = doc.relPath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (folderPath === '__root__') return !norm.includes('/');
  return norm.startsWith(`${folderPath}/`);
}

// Scoped folder file list (before read/type/time filtering, for unread badge count)
const folderScopedDocs = computed(() =>
  vaultDocs.value.filter((d) => {
    if (!showArchived.value && !selectedFolderPath.value && d.semanticRole === 'archive') {
      return false;
    }
    return matchesFolderScope(d, selectedFolderPath.value);
  }),
);

const folderUnreadCount = computed(
  () => folderScopedDocs.value.filter((d) => d.readStatus === 'unread').length,
);

const isSearching = computed(() => searchQuery.value.trim().length > 0);

// Run backend FTS5 search when query / scope / archive toggle changes
let queryEpoch = 0;
async function runScopedSearch(): Promise<void> {
  const epoch = ++queryEpoch;
  const q = searchQuery.value.trim();
  if (!q || !window.oneark) {
    searchHits.value = [];
    searchTerms.value = [];
    searchLoading.value = false;
    return;
  }
  searchLoading.value = true;
  try {
    const pathPrefix =
      searchScope.value === 'folder' && selectedFolderPath.value ? selectedFolderPath.value : '';
    const res = await window.oneark.workbench.search(q, {
      excludingInbox:true,
      includeArchived: showArchived.value || Boolean(activeFolderNode.value?.isArchive),
      pathPrefix,
    });
    if (epoch !== queryEpoch) return;
    if (res.isSuccess && res.data) {
      searchHits.value = res.data.docHits.filter((h) => !h.doc.isInbox);
      searchTerms.value = res.data.terms;
    }
  } finally {
    if (epoch===queryEpoch) searchLoading.value = false;
  }
}

watch(searchQuery, (q) => {
  if (q.trim() && (selectedDocId.value || inlineReaderVisible.value)) {
    inlineReaderVisible.value = false;
    selectedDocId.value = null;
  }
});

watch([searchQuery, searchScope, selectedFolderPath, showArchived], () => {
  queryEpoch++;
  if (searchTimer) clearTimeout(searchTimer);
  searchHits.value = [];
  searchTerms.value = [];
  searchLoading.value = Boolean(searchQuery.value.trim());
  if (!searchLoading.value) return;
  searchTimer = setTimeout(() => {
    void runScopedSearch();
  }, 160);
});

const liveIds = computed(() => new Set(props.docs.map(doc => doc.assetId)));
watch(liveIds, ids => {
  if (selectedDocId.value && !ids.has(selectedDocId.value)) applyTabToInlineView(props.readerTabs?.activeTab.value ?? null);
});

const filteredSearchHits = computed<SearchDocHit[]>(() =>
  searchHits.value.filter(
    (h) =>
      liveIds.value.has(h.doc.assetId) && matchesReadFilter(h.doc, readFilter.value) &&
      matchesContentGroup(h.doc.fileTypeCode, contentGroup.value) &&
      matchesTimeWindow(h.doc, timeWindow.value),
  ),
);

const filteredFolderDocs = computed<WorkbenchDoc[]>(() => {
  const list = folderScopedDocs.value.filter(
    (d) =>
      matchesReadFilter(d, readFilter.value) &&
      matchesContentGroup(d.fileTypeCode, contentGroup.value) &&
      matchesTimeWindow(d, timeWindow.value),
  );
  const sorted = [...list];
  if (sortMode.value === 'name') {
    sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  } else if (sortMode.value === 'mtime') {
    sorted.sort((a, b) => b.mtimeMs - a.mtimeMs || compareDocsByCreatedTime(a, b));
  } else if (sortMode.value === 'unread') {
    sorted.sort((a, b) => {
      const aU = a.readStatus === 'unread' ? 0 : 1;
      const bU = b.readStatus === 'unread' ? 0 : 1;
      if (aU !== bU) return aU - bU;
      return compareDocsByCreatedTime(a, b);
    });
  } else {
    sorted.sort(compareDocsByCreatedTime);
  }
  return sorted;
});

const visibleFolderDocs = computed(() => filteredFolderDocs.value.slice(0, listLimit.value));

const hasActiveFilters = computed(
  () =>
    readFilter.value !== 'all' ||
    contentGroup.value !== 'all' ||
    timeWindow.value !== 'all' ||
    sortMode.value !== 'added',
);

function resetFilters(): void {
  readFilter.value = 'all';
  contentGroup.value = 'all';
  timeWindow.value = 'all';
  sortMode.value = 'added';
}

function markCurrentScopeAllRead(): void {
  const unreadInFolder = folderScopedDocs.value.filter((d) => d.readStatus === 'unread');
  if (unreadInFolder.length > 0) {
    emit('mark-batch-read', unreadInFolder);
  }
}

function selectFolder(folderPath: string, toggleExpand = false): void {
  if (props.readerTabs && inlineReaderBodyRef.value && inlineReaderVisible.value) {
    props.readerTabs.saveActiveScroll(inlineReaderBodyRef.value.scrollTop);
  }
  inlineReaderVisible.value = false;
  selectedDocId.value = null;
  activeHighlightTerms.value = [];
  listLimit.value = 50;
  selectedFolderPath.value = folderPath;
  if (folderPath) {
    if (toggleExpand) {
      const next = new Set(expandedFolders.value);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      expandedFolders.value = next;
    } else {
      expandAncestors(folderPath);
    }
  }
}

function toggleFolderOnly(folderPath: string): void {
  const next = new Set(expandedFolders.value);
  if (next.has(folderPath)) next.delete(folderPath);
  else next.add(folderPath);
  expandedFolders.value = next;
}

function expandAllFolders(): void {
  expandedFolders.value = new Set(allFolderPaths.value);
}

function collapseAllFolders(): void {
  expandedFolders.value = new Set();
}

let readMarkTimer: ReturnType<typeof setTimeout> | null = null;
const inlineReaderVisible = ref(false);
const pendingFragment = ref<string>();
const pendingScrollTop = ref<number>();

const inlineTabs = computed(() => props.readerTabs?.tabs.value ?? []);
const inlineWebTabs = computed(() =>
  props.suspendWebviews ? [] : (props.readerTabs?.webTabs.value ?? []),
);
const inlineActiveTab = computed(() => props.readerTabs?.activeTab.value ?? null);
const inlineActiveTabId = computed(() => props.readerTabs?.activeTabId.value ?? null);
const inlineCanBack = computed(() => props.readerTabs?.canStepBack.value ?? false);
const inlineCanForward = computed(() => props.readerTabs?.canStepForward.value ?? false);
const isInlineWebActive = computed(
  () => inlineReaderVisible.value && inlineActiveTab.value?.kind === 'web',
);
const isInlineBriefActive = computed(
  () => inlineReaderVisible.value && inlineActiveTab.value?.kind === 'brief',
);
const activeInlineBrief = computed<WorkbenchBrief | null>(() => {
  if (!isInlineBriefActive.value || !inlineActiveTab.value?.briefId) return null;
  return props.briefs?.find((b) => b.briefId === inlineActiveTab.value?.briefId) ?? null;
});
const inlineBriefPreviewUrl = computed(() => {
  if (!activeInlineBrief.value || !window.oneark) return '';
  return `oneark-preview://brief/${encodeURIComponent(activeInlineBrief.value.briefId)}?m=${activeInlineBrief.value.mtimeMs ?? 0}&inset=112`;
});
const isInlineReading = computed(
  () =>
    inlineReaderVisible.value &&
    Boolean(activeDoc.value || isInlineWebActive.value || activeInlineBrief.value),
);

function syncTreeToDoc(doc: WorkbenchDoc): void {
  const norm = doc.relPath.replaceAll('\\', '/').replace(/^\/+/, '');
  const slashIdx = norm.lastIndexOf('/');
  const dirPath = slashIdx >= 0 ? norm.slice(0, slashIdx) : '__root__';
  selectedFolderPath.value = dirPath;
  expandAncestors(dirPath);
}

function applyTabToInlineView(tab: ReaderTab | null): void {
  if (!tab) {
    inlineReaderVisible.value = false;
    selectedDocId.value = null;
    activeHighlightTerms.value = [];
    return;
  }
  inlineReaderVisible.value = true;
  if (tab.kind === 'document' && tab.docId) {
    const doc = props.docs.find((d) => d.assetId === tab.docId) ?? null;
    pendingFragment.value = tab.fragment;
    pendingScrollTop.value = tab.savedScrollTop;
    selectedDocId.value = tab.docId;
    activeHighlightTerms.value = tab.highlightTerms ? [...tab.highlightTerms] : [];
    if (doc) syncTreeToDoc(doc);
  } else {
    selectedDocId.value = null;
    activeHighlightTerms.value = [];
  }
}

function selectDoc(doc: WorkbenchDoc, terms: string[] = [], fragment?: string): void {
  if (!isInlineRenderableDoc(doc)) {
    emit('open-external', doc.relPath);
    emit('notify', tr('reader.openedExternally', { target: doc.relPath }));
    return;
  }
  const currentScrollTop = inlineReaderBodyRef.value?.scrollTop;
  if (props.readerTabs) {
    const tab = props.readerTabs.openDocTab(doc, {
      highlightTerms: terms,
      fragment,
      currentScrollTop,
    });
    if (fragment !== undefined) delete tab.savedScrollTop;
  }
  inlineReaderVisible.value = true;
  pendingFragment.value = fragment;
  pendingScrollTop.value = undefined;
  selectedDocId.value = doc.assetId;
  activeHighlightTerms.value = [...terms];
  syncTreeToDoc(doc);
  if (readMarkTimer) clearTimeout(readMarkTimer);
  if (doc.readStatus === 'unread') {
    const id = doc.assetId;
    // Defer reactive read-state write past the first render/iframe-load frame so opening complex HTML stays snappy
    readMarkTimer = setTimeout(() => {
      if (selectedDocId.value === id) emit('mark-read-state', id, true);
    }, 180);
  }
}

function openInlineWebUrl(rawUrl: string, title?: string): void {
  const trimmed = rawUrl.trim();
  if (!trimmed) return;
  if (/^mailto:/i.test(trimmed)) {
    emit('open-system-url', trimmed);
    return;
  }
  if (props.readerTabs && /^https?:\/\//i.test(trimmed)) {
    const currentScrollTop = inlineReaderBodyRef.value?.scrollTop;
    const tab = props.readerTabs.openWebTab(trimmed, { title, currentScrollTop });
    if (tab) {
      applyTabToInlineView(tab);
      return;
    }
  }
  emit('open-external-url', trimmed, title);
}

function selectInlineTab(tabId: string): void {
  if (!props.readerTabs) return;
  const next = props.readerTabs.selectTab(tabId, inlineReaderBodyRef.value?.scrollTop);
  applyTabToInlineView(next);
}

function closeInlineTab(tabId: string): void {
  if (!props.readerTabs) return;
  const next = props.readerTabs.closeTab(tabId);
  applyTabToInlineView(next);
}

function closeOtherInlineTabs(keepTabId: string): void {
  if (!props.readerTabs) return;
  const next = props.readerTabs.closeOtherTabs(keepTabId);
  applyTabToInlineView(next);
}

function closeAllInlineTabs(): void {
  props.readerTabs?.closeAllTabs();
  applyTabToInlineView(null);
}

function stepInlineTabBack(): void {
  if (!props.readerTabs) return;
  const next = props.readerTabs.stepBack(inlineReaderBodyRef.value?.scrollTop);
  if (next) applyTabToInlineView(next);
}

function stepInlineTabForward(): void {
  if (!props.readerTabs) return;
  const next = props.readerTabs.stepForward(inlineReaderBodyRef.value?.scrollTop);
  if (next) applyTabToInlineView(next);
}

function resumeInlineTabs(): void {
  const cur = props.readerTabs?.activeTab.value ?? inlineTabs.value.at(-1) ?? null;
  if (cur) applyTabToInlineView(cur);
}

function backToFolder(): void {
  if (props.readerTabs && inlineReaderBodyRef.value) {
    props.readerTabs.saveActiveScroll(inlineReaderBodyRef.value.scrollTop);
  }
  inlineReaderVisible.value = false;
  selectedDocId.value = null;
  activeHighlightTerms.value = [];
}

async function copyRelPath(relPath: string): Promise<void> {
  if (!relPath) return;
  try {
    await navigator.clipboard.writeText(relPath);
    emit(
      'notify',
      props.locale === 'en-US' ? `Copied path: ${relPath}` : `已复制路径：${relPath}`,
    );
  } catch {
    emit('notify', props.locale === 'en-US' ? 'Copy failed' : '复制失败', 'error');
  }
}

// Inline live document reader
const activeMeta = computed<WorkbenchDoc | null>(() => {
  if (!selectedDocId.value) return null;
  return props.docs.find((d) => d.assetId === selectedDocId.value) ?? null;
});

const activeDoc = useDocument(activeMeta, message=>emit('notify',message,'error'));
const isMarkdownDoc = computed(
  () => activeDoc.value?.fileTypeCode === 'md' || activeDoc.value?.fileTypeCode === 'note',
);
const isHtmlDoc = computed(() => activeDoc.value?.fileTypeCode === 'html');
const isPdfDoc = computed(() => activeDoc.value?.fileTypeCode === 'pdf');
const isImageDoc = computed(() => activeDoc.value?.fileTypeCode === 'image');

const htmlPreviewUrl = computed(() => {
  if (!isHtmlDoc.value || !activeDoc.value) return '';
  return `oneark-preview://doc/${encodeURIComponent(activeDoc.value.assetId)}?m=${activeDoc.value.mtimeMs}&inset=112`;
});

const mediaPreviewUrl = computed(() => {
  if ((!isPdfDoc.value && !isImageDoc.value) || !activeDoc.value) return '';
  const leaf = activeDoc.value.relPath.split('/').pop() || `${activeDoc.value.title}.${activeDoc.value.fileTypeCode}`;
  return `oneark-preview://media/${encodeURIComponent(activeDoc.value.assetId)}/${encodeURIComponent(leaf)}?m=${activeDoc.value.mtimeMs}`;
});

const lightboxSrc = ref<string | null>(null);
const lightboxAlt = ref('');
const lightboxSvg = ref<string | null>(null);

function openImageLightbox(src: string, alt = ''): void {
  if (!src) return;
  lightboxSvg.value = null;
  lightboxSrc.value = src;
  lightboxAlt.value = alt;
}

function openSvgLightbox(svgHtml: string, alt = ''): void {
  if (!svgHtml) return;
  lightboxSrc.value = null;
  lightboxSvg.value = svgHtml;
  lightboxAlt.value = alt;
}

function closeImageLightbox(): void {
  lightboxSrc.value = null;
  lightboxSvg.value = null;
  lightboxAlt.value = '';
}

const parsedMarkdown = computed(() => {
  if (!isMarkdownDoc.value || !activeDoc.value?.body) return null;
  const fromDoc = activeDoc.value;
  return parseRichMarkdown(fromDoc.body, props.locale, {
    resolveImageSrc: href => imageSource(props.docs, fromDoc, href),
    resolveLinkStatus: (href, kind) => {
      const resolved = resolveVaultTarget(
        props.docs,
        fromDoc,
        href,
        kind === 'wiki' ? 'wiki' : 'any',
        props.vaultPath,
      );
      if (resolved.doc) return 'resolved';
      if (resolved.folderPath) return 'folder';
      return 'missing';
    },
  });
});

const renderedMarkdownHtml = computed(() => {
  const html = parsedMarkdown.value?.html ?? '';
  if (!html) return '';
  if (!activeHighlightTerms.value.length) return html;
  return highlightSafeHtml(html, activeHighlightTerms.value).html;
});

const renderedPlainHtml = computed(() => {
  if (!activeDoc.value || isMarkdownDoc.value || isHtmlDoc.value || isPdfDoc.value || isImageDoc.value) {
    return '';
  }
  return highlightPlainTextToHtml(activeDoc.value.body || '', activeHighlightTerms.value).html;
});

watch(
  [renderedMarkdownHtml, () => activeDoc.value?.assetId, readingTone],
  async () => {
    if (parsedMarkdown.value?.hasMermaid) {
      await nextTick();
      await renderMermaidInContainer(inlineReaderBodyRef.value);
    }
  },
  { flush: 'post' },
);

function dispatchInlineVaultLink(link: ReturnType<typeof resolveVaultTarget>): void {
  if (link.outsideVault) {
    emit('notify', tr('reader.outsideVaultBlocked', { target: link.raw }), 'error');
    return;
  }
  if (link.doc) {
    if (link.doc.assetId === activeDoc.value?.assetId) {
      jumpToFragment(link.fragment ?? '');
    } else {
      selectDoc(link.doc, [], link.fragment);
    }
    return;
  }
  if (link.folderPath) {
    selectFolder(link.folderPath);
    return;
  }
  emit('notify', tr('reader.linkNotFound', { target: link.raw }), 'error');
}

async function onInlineProseClick(event: MouseEvent): Promise<void> {
  const target = event.target as HTMLElement | null;

  if (target?.closest('.md-code-block, .md-mermaid')) {
    await handleTechnicalClick(event, openSvgLightbox, message => emit('notify', message, 'error'));
    return;
  }

  const imgEl = target?.closest<HTMLImageElement>('img');
  if (imgEl?.src && !imgEl.closest('a[href], [data-internal-link]')) {
    event.preventDefault();
    openImageLightbox(imgEl.currentSrc || imgEl.src, imgEl.alt || activeDoc.value?.title || '');
    return;
  }

  const link = target && activeDoc.value && readerLink(target, props.docs, activeDoc.value, props.vaultPath);
  if (link) {
    event.preventDefault();
    dispatchInlineVaultLink(link);
    return;
  }

  const anchor = target?.closest<HTMLAnchorElement>('a[href]');
  if (anchor) {
    const href = anchor.getAttribute('href')?.trim() ?? '';
    if (/^https?:\/\//i.test(href)) {
      event.preventDefault();
      openInlineWebUrl(href, anchor.textContent?.trim());
      return;
    }
    if (/^mailto:/i.test(href)) {
      event.preventDefault();
      emit('open-system-url', href);
      return;
    }
  }
}

function highlightParts(text: string, terms: string[]): Array<{ text: string; hit: boolean }> {
  if (!terms.length || !text) return [{ text, hit: false }];
  const escaped = terms
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) return [{ text, hit: false }];
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  return text
    .split(re)
    .map((seg, index) => ({ text: seg, hit: index % 2 === 1 }))
    .filter(part => part.text);
}

const readerHeaderHidden = ref(false);
const manualChromeHidden = ref(false);
const chromeScrolled = ref(false);
const searchInputFocused = ref(false);
const htmlIframeRef = ref<HTMLIFrameElement | null>(null);
const browserScrollRef = ref<HTMLElement | null>(null);
const chromeWrapRef = ref<HTMLElement | null>(null);
const showHeaderButton = ref<HTMLButtonElement | null>(null);
const hideHeaderButton = ref<HTMLButtonElement | null>(null);
const chromeHeight = ref(108);
const iframeLoading = ref(false);
const readingInset = () => readerHeaderHidden.value ? 28 : chromeHeight.value + 24;
const headingInset = () => manualChromeHidden.value ? 28 : chromeHeight.value + 24;
const { progress: inlineProgress, active: inlineHeading } = useReadingProgress(inlineReaderBodyRef, renderedMarkdownHtml, headingInset);
keepReadingPosition(inlineReaderBodyRef, readingInset, inlineTocOpen);
const inlineHeadings = computed(() => parsedMarkdown.value?.headings ?? []);
const showInlineToc = computed(
  () => Boolean(activeDoc.value && isMarkdownDoc.value && inlineTocOpen.value && inlineHeadings.value.length >= 2),
);
watch(
  () => activeDoc.value?.assetId,
  () => {
    inlineOutlineExpanded.value = [];
  },
);

function openFullReader() {
  if (activeDoc.value) {
    const point = isMarkdownDoc.value ? readingPoint(inlineReaderBodyRef.value, readingInset()) : undefined;
    emit('open-fullscreen', activeDoc.value, activeHighlightTerms.value, point);
    return;
  }
  if (inlineActiveTab.value) {
    emit('open-fullscreen-tab', inlineActiveTab.value);
  }
}

function jumpToFragment(fragment: string) {
  const el = inlineReaderBodyRef.value;
  if (!el) return;
  const target = findSection(el, fragment);
  if (!target) emit('notify', tr('reader.sectionNotFound', { target: fragment }), 'error');
  else if (target === el) el.scrollTo({ top: 0, behavior: scrollBehavior() });
  else scrollToReadingTarget(el, target, headingInset());
}

function jumpInline(id: string) {
  const el = inlineReaderBodyRef.value;
  const heading = el?.querySelector<HTMLElement>('#' + CSS.escape(id));
  if (el && heading) scrollToReadingTarget(el, heading, headingInset());
}

let chromeResizeObs: ResizeObserver | null = null;
let lastReaderScrollTop = 0;
let readerScrollAnchor = 0;
let readerScrollDir: 'up' | 'down' | null = null;

function postIframeInset(px: number): void {
  try {
    htmlIframeRef.value?.contentWindow?.postMessage(
      { type: 'oneark-set-inset', px: Math.max(0, Math.round(px)) },
      '*',
    );
  } catch {
    // Ignore cross-origin postMessage failure if iframe not yet ready.
  }
}

function resetReaderHeader(): void {
  readerHeaderHidden.value = false;
  manualChromeHidden.value = false;
  chromeScrolled.value = false;
  lastReaderScrollTop = 0;
  readerScrollAnchor = 0;
  readerScrollDir = null;
}

function measureChrome(): void {
  const h = chromeWrapRef.value?.getBoundingClientRect().height ?? 0;
  if (h > 30) {
    const rounded = Math.round(h);
    if (rounded !== chromeHeight.value) {
      chromeHeight.value = rounded;
      if (isHtmlDoc.value && !iframeLoading.value && !manualChromeHidden.value) {
        postIframeInset(rounded);
      }
    }
  }
}

async function collapseChromeManually(): Promise<void> {
  manualChromeHidden.value = true;
  readerHeaderHidden.value = true;
  if (isHtmlDoc.value) {
    postIframeInset(0);
  }
  await nextTick();
  showHeaderButton.value?.focus({ preventScroll: true });
}

function revealChrome(): void {
  const returnFocus = showHeaderButton.value && document.activeElement === showHeaderButton.value;
  readerHeaderHidden.value = false;
  if (manualChromeHidden.value) {
    manualChromeHidden.value = false;
    if (isHtmlDoc.value) {
      postIframeInset(chromeHeight.value);
    }
  }
  if (returnFocus) void nextTick(() => hideHeaderButton.value?.focus({ preventScroll: true }));
}

function onHtmlIframeLoad(): void {
  iframeLoading.value = false;
  measureChrome();
  postIframeInset(manualChromeHidden.value ? 0 : chromeHeight.value);
}

function handleReaderScrollMetrics(scrollTop: number, maxScroll: number): void {
  const st = Math.max(0, scrollTop);
  chromeScrolled.value = st > 28;

  if (searchInputFocused.value) {
    readerHeaderHidden.value = false;
    lastReaderScrollTop = st;
    return;
  }

  if (manualChromeHidden.value) {
    lastReaderScrollTop = st;
    return;
  }

  if (st <= 28) {
    readerHeaderHidden.value = false;
    lastReaderScrollTop = st;
    readerScrollAnchor = st;
    readerScrollDir = null;
    return;
  }

  // Ignore bottom rubber-band bounce on macOS
  if (maxScroll > 0 && st >= maxScroll - 6) {
    lastReaderScrollTop = st;
    return;
  }

  const delta = st - lastReaderScrollTop;
  if (Math.abs(delta) < 1) return;

  const dir: 'up' | 'down' = delta > 0 ? 'down' : 'up';
  if (dir !== readerScrollDir) {
    readerScrollDir = dir;
    readerScrollAnchor = lastReaderScrollTop;
  }

  const moved = Math.abs(st - readerScrollAnchor);
  if (dir === 'down' && st > 56 && moved >= 22) {
    readerHeaderHidden.value = true;
  } else if (dir === 'up' && moved >= 14) {
    revealChrome();
  }

  lastReaderScrollTop = st;
}

function onReaderScroll(event: Event): void {
  const el = event.target as HTMLElement | null;
  if (!el) return;
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  handleReaderScrollMetrics(el.scrollTop, maxScroll);
}

function onWindowMessage(event: MessageEvent): void {
  if (!isInlineReading.value || (!isHtmlDoc.value && !isInlineBriefActive.value)) return;
  if (!htmlIframeRef.value || event.source !== htmlIframeRef.value.contentWindow) return;
  const data = event.data as {
    type?: string;
    hidden?: boolean;
    scrolled?: boolean;
    scrollTop?: number;
    maxScroll?: number;
    src?: string;
    alt?: string;
    href?: string;
    title?: string;
  } | null;
  if (!data) return;
  if (data.type === 'oneark-iframe-header' && typeof data.hidden === 'boolean') {
    if (typeof data.scrolled === 'boolean') {
      chromeScrolled.value = data.scrolled;
    }
    if (manualChromeHidden.value) return;
    if (searchInputFocused.value) {
      readerHeaderHidden.value = false;
      return;
    }
    if (data.hidden) {
      readerHeaderHidden.value = true;
    } else {
      revealChrome();
    }
    return;
  }
  if (data.type === 'oneark-iframe-scroll') {
    if (typeof data.scrollTop === 'number' && typeof data.maxScroll === 'number') {
      handleReaderScrollMetrics(data.scrollTop, data.maxScroll);
    }
    return;
  }
  if (data.type === 'oneark-iframe-image' && typeof data.src === 'string') {
    const src = data.src.trim();
    if (/^(https?:\/\/|data:image\/|oneark-preview:\/\/)/i.test(src)) {
      openImageLightbox(src, typeof data.alt === 'string' ? data.alt : activeDoc.value?.title || activeInlineBrief.value?.title || '');
    }
    return;
  }
  if (data.type === 'oneark-iframe-link' && typeof data.href === 'string') {
    const rawHref = data.href.trim();
    if (!rawHref) return;
    if (/^https?:\/\//i.test(rawHref)) {
      openInlineWebUrl(rawHref, typeof data.title === 'string' ? data.title : undefined);
      return;
    }
    if (/^mailto:/i.test(rawHref)) {
      emit('open-system-url', rawHref);
      return;
    }
    const fromRelPath = activeDoc.value?.relPath ?? activeInlineBrief.value?.relPath ?? '';
    const resolved = resolveVaultTarget(props.docs, { relPath: fromRelPath }, rawHref, 'any', props.vaultPath);
    dispatchInlineVaultLink(resolved);
  }
}

watch(
  () => [selectedDocId.value, inlineActiveTabId.value, htmlPreviewUrl.value, selectedFolderPath.value],
  ([nextDocId], [prevDocId]) => {
    resetReaderHeader();
    iframeLoading.value = Boolean(
      (isHtmlDoc.value && htmlPreviewUrl.value) ||
      (isInlineBriefActive.value && inlineBriefPreviewUrl.value),
    );
    void nextTick(() => {
      measureChrome();
      if (inlineReaderBodyRef.value && nextDocId !== prevDocId && pendingScrollTop.value === undefined) {
        inlineReaderBodyRef.value.scrollTop = 0;
      }
      if (browserScrollRef.value && !isInlineReading.value) {
        browserScrollRef.value.scrollTop = 0;
      }
    });
  },
);

watch([selectedDocId, () => activeDoc.value?.body, activeHighlightTerms], async ([id, body]) => {
  if (!body || !id) return;
  await nextTick();
  const el = inlineReaderBodyRef.value;
  if (!el || id !== selectedDocId.value || body !== activeDoc.value?.body) return;
  if (pendingScrollTop.value !== undefined) {
    el.scrollTop = pendingScrollTop.value;
    pendingScrollTop.value = undefined;
  } else if (pendingFragment.value !== undefined) {
    jumpToFragment(pendingFragment.value);
    pendingFragment.value = undefined;
  } else if (activeHighlightTerms.value.length) {
    el.querySelector('mark.reader-hit')?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
  }
}, { flush: 'post' });

onMounted(() => {
  window.addEventListener('message', onWindowMessage);
  if (typeof ResizeObserver !== 'undefined') {
    chromeResizeObs = new ResizeObserver(() => {
      requestAnimationFrame(measureChrome);
    });
    if (chromeWrapRef.value) {
      chromeResizeObs.observe(chromeWrapRef.value);
      measureChrome();
    }
  }
});

watch(chromeWrapRef, (el, prev) => {
  if (prev && chromeResizeObs) chromeResizeObs.unobserve(prev);
  if (el && chromeResizeObs) {
    chromeResizeObs.observe(el);
    measureChrome();
  }
});

onBeforeUnmount(() => {
  queryEpoch++;
  stopTreeResize();
  if (searchTimer) clearTimeout(searchTimer);
  if (readMarkTimer) clearTimeout(readMarkTimer);
  if (chromeResizeObs) chromeResizeObs.disconnect();
  window.removeEventListener('message', onWindowMessage);
});

const FILE_TYPE_ICONS: Record<FileTypeCode, string> = {
  md: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 16.5v-4.2l2 2.1 2-2.1v4.2 M15.5 12.3v4.2',
  note: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h4.5',
  html: 'M8 8l-4 4 4 4 M16 8l4 4-4 4 M13.5 5.5l-3 13',
  pdf: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h7',
  image: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z M8.5 9.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z M20 15l-4.5-4.5L7 19',
  audio: 'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z M10 9l5 3-5 3z',
  video: 'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z M10 9l5 3-5 3z',
  office: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M4 9h16 M4 14h16 M10 9v11',
  txt: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h4.5',
};

function docIconPath(typeCode: FileTypeCode): string {
  return FILE_TYPE_ICONS[typeCode] ?? ICON_PATHS.file;
}

function docExtLabel(doc: WorkbenchDoc): string {
  const leaf = doc.relPath.replaceAll('\\', '/').split('/').pop() ?? '';
  const dotIdx = leaf.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < leaf.length - 1) {
    const ext = leaf.slice(dotIdx + 1).toLowerCase();
    if (ext.length <= 5) return `.${ext}`;
  }
  return `.${doc.fileTypeCode}`;
}

function docToneClass(typeCode: FileTypeCode): string {
  if (typeCode === 'md' || typeCode === 'txt') return '';
  if (typeCode === 'pdf' || typeCode === 'office') return 'clay';
  if (typeCode === 'html' || typeCode === 'image') return 'blue';
  return 'violet';
}

function folderSubPath(doc: WorkbenchDoc): string {
  const norm = doc.relPath.replaceAll('\\', '/');
  const idx = norm.lastIndexOf('/');
  return idx > 0 ? norm.slice(0, idx) : tr('role.root');
}
const trash = useTrash();
</script>

<template>
  <div
    class="files-hub"
    :class="{ 'tree-collapsed': treeCollapsed, 'is-resizing': treeResizing }"
    :style="{ '--files-tree-w': `${treeWidthPx}px` }"
  >
    <!-- 左栏：多级目录树（类 Obsidian，暖纸克制风） -->
    <aside class="files-tree-pane" aria-label="Vault directory tree">
      <div class="files-tree-head">
        <div class="flex" style="gap: 6px; min-width: 0">
          <slot name="sidebar-toggle" />
          <b class="files-tree-title">{{ tr('files.treeTitle') }}</b>
        </div>
        <div class="files-tree-tools">
          <button
            type="button"
            class="tree-sort-pill"
            :title="tr('files.toggleTreeSort')"
            @click="treeSortMode = treeSortMode === 'name' ? 'count' : 'name'"
          >
            {{ treeSortMode === 'name' ? tr('files.treeSortName') : tr('files.treeSortCount') }}
          </button>
          <button
            type="button"
            class="tiny-icon-btn"
            :title="tr('files.expandAll')"
            @click="expandAllFolders"
          >⊞</button>
          <button
            type="button"
            class="tiny-icon-btn"
            :title="tr('files.collapseAll')"
            @click="collapseAllFolders"
          >⊟</button>
          <button
            v-if="!isDemo"
            type="button"
            class="tiny-icon-btn"
            :disabled="rescanning"
            :title="tr('btn.rescan')"
            @click="emit('rescan')"
          >↻</button>
        </div>
      </div>

      <div class="files-tree-scroll">
        <!-- 全部文件根节点 -->
        <button
          type="button"
          class="tree-row tree-folder"
          :class="{ active: selectedFolderPath === '' && !selectedDocId }"
          @click="selectFolder('')"
        >
          <i class="tree-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.folder" /></svg>
          </i>
          <span class="tree-label">{{ tr('files.all') }}</span>
          <em class="tree-count">{{ totalVisibleFilesCount }}</em>
        </button>

        <!-- 递归目录与文件树 -->
        <template v-for="row in flatTreeRows" :key="row.key">
          <div
            v-if="row.kind === 'folder' && row.folder"
            class="tree-row tree-folder"
            :class="[
              `tone-${row.folder.toneCode}`,
              {
                active: selectedFolderPath === row.folder.path && !selectedDocId,
                archived: row.folder.isArchive,
              },
            ]"
            :style="{ paddingLeft: `${10 + row.depth * 14}px` }"
          >
            <button
              type="button"
              class="tree-chevron"
              :class="{ open: expandedFolders.has(row.folder.path) }"
              :aria-label="expandedFolders.has(row.folder.path) ? 'Collapse' : 'Expand'"
              @click.stop="toggleFolderOnly(row.folder.path)"
            >▸</button>
            <button
              type="button"
              class="tree-main-btn"
              :title="row.folder.path"
              @click="selectFolder(row.folder.path, true)"
            >
              <i class="tree-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.folder" /></svg>
              </i>
              <span class="tree-label">{{ row.folder.name }}</span>
              <span v-if="row.folder.unreadFiles > 0" class="tree-unread-dot" aria-hidden="true"></span>
              <em class="tree-count">{{ row.folder.totalFiles }}</em>
            </button>
          </div>

          <button
            v-else-if="row.kind === 'file' && row.doc"
            type="button"
            class="tree-row tree-file"
            :class="[
              `type-${row.doc.fileTypeCode}`,
              {
                active: selectedDocId === row.doc.assetId,
                unread: row.doc.readStatus === 'unread',
              },
            ]"
            :style="{ paddingLeft: `${26 + row.depth * 14}px` }"
            :title="row.doc.relPath"
            @contextmenu.prevent.stop="trash.menu($event, row.doc)"
            @click="selectDoc(row.doc)"
          >
            <i class="tree-file-icon" :class="`type-${row.doc.fileTypeCode}`" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path :d="docIconPath(row.doc.fileTypeCode)" /></svg>
            </i>
            <span class="tree-label">{{ row.doc.title }}</span>
            <span v-if="row.doc.readStatus === 'unread'" class="tree-unread-dot" aria-hidden="true"></span>
            <em class="tree-ext" :class="`type-${row.doc.fileTypeCode}`">{{ docExtLabel(row.doc) }}</em>
          </button>
        </template>
      </div>
    </aside>

    <!-- 类 Obsidian 目录树拖拽分隔条（支持左右拖拽调宽、双击恢复默认宽度） -->
    <div
      v-if="!treeCollapsed"
      class="files-tree-resizer"
      role="separator"
      aria-orientation="vertical"
      :title="locale === 'en-US' ? 'Drag to resize sidebar · Double-click to reset' : '左右拖拽调整目录栏宽度 · 双击恢复默认'"
      @pointerdown="onTreeResizerDown"
      @dblclick="resetTreeWidth"
    ></div>

    <!-- 右栏：工作内容区（统一全头部纯 GPU 自动隐藏 + 手动一键收起，零 iframe 重排） -->
    <section
      class="files-main-pane"
      :data-reading-tone="isMarkdownDoc ? readingTone : undefined"
      :class="{
        'chrome-hidden': readerHeaderHidden,
        'manual-chrome-hidden': manualChromeHidden,
        'chrome-scrolled': chromeScrolled,
        'is-reading': isInlineReading,
      }"
      :style="{ '--chrome-h': `${chromeHeight}px` }"
    >
      <div v-if="isMarkdownDoc" class="files-reading-progress" aria-hidden="true"
        :style="{ transform: 'scaleX(' + inlineProgress + ')' }"></div>
      <!-- 顶部隐形唤出热区（隐藏态鼠标移入或点击立即滑回完整头部） -->
      <button
        v-if="readerHeaderHidden"
        ref="showHeaderButton"
        type="button"
        class="files-chrome-reveal-zone"
        :aria-label="locale === 'en-US' ? 'Show header' : '显示顶栏'"
        :title="locale === 'en-US' ? 'Hover or click to reveal header' : '移入或点击唤出顶栏'"
        @mouseenter="revealChrome"
        @click="revealChrome"
      >
        <span class="files-chrome-reveal-pill" aria-hidden="true"></span>
      </button>

      <!-- 统一浮动头部：面包屑/搜索 +（阅读态：文档操作条 | 浏览态：筛选条） -->
      <div
        ref="chromeWrapRef"
        class="files-main-chrome"
        :inert="readerHeaderHidden"
        :class="{
          'is-hidden': readerHeaderHidden,
          'is-reader': isInlineReading,
          'is-scrolled': chromeScrolled,
        }"
      >
        <ReaderTabBar
          v-if="isInlineReading && inlineTabs.length > 0"
          compact
          :tabs="inlineTabs"
          :active-tab-id="inlineActiveTabId"
          :can-step-back="inlineCanBack"
          :can-step-forward="inlineCanForward"
          :locale="locale"
          @select="selectInlineTab"
          @close="closeInlineTab"
          @close-others="closeOtherInlineTabs"
          @close-all="closeAllInlineTabs"
          @back="stepInlineTabBack"
          @forward="stepInlineTabForward"
        />
        <!-- 顶栏：目录树切换 + 面包屑 + 页内 FTS5 搜索 + 手动收起头部 -->
        <div class="files-topbar">
          <div class="files-crumb-wrap">
            <button
              type="button"
              class="tiny-icon-btn"
              :title="treeCollapsed ? tr('files.showTree') : tr('files.hideTree')"
              @click="treeCollapsed = !treeCollapsed"
            >◧</button>
            <div class="files-breadcrumbs" role="navigation" aria-label="Folder breadcrumb">
              <template v-for="(c, idx) in breadcrumbs" :key="c.path">
                <span v-if="idx > 0" class="crumb-sep">/</span>
                <button
                  type="button"
                  class="crumb-btn"
                  :class="{ current: idx === breadcrumbs.length - 1 && !activeDoc }"
                  @click="selectFolder(c.path)"
                >{{ c.label }}</button>
              </template>
            </div>
          </div>

          <div class="files-topbar-right">
            <div class="files-search-box">
              <i aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.search" /></svg>
              </i>
              <input
                id="filesSpaceSearch"
                v-model="searchQuery"
                type="text"
                :placeholder="tr('files.searchPlaceholder')"
                @focus="searchInputFocused = true; revealChrome()"
                @blur="searchInputFocused = false"
              />
              <button
                v-if="selectedFolderPath"
                type="button"
                class="scope-pill"
                :title="tr('files.toggleSearchScope')"
                @click="searchScope = searchScope === 'folder' ? 'vault' : 'folder'"
              >
                {{ searchScope === 'folder' ? tr('files.scopeFolder') : tr('files.scopeVault') }}
              </button>
              <button
                v-if="searchQuery"
                type="button"
                class="search-clear-btn"
                aria-label="Clear search"
                @click="searchQuery = ''"
              >×</button>
            </div>

            <button
              ref="hideHeaderButton"
              type="button"
              class="tiny-icon-btn chrome-hide-btn"
              :aria-label="locale === 'en-US' ? 'Hide header' : '收起顶栏'"
              :title="locale === 'en-US' ? 'Hide header to maximize reading area' : '收起整个头部，扩大阅读区'"
              @click="collapseChromeManually"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 15l-6-6-6 6" />
              </svg>
            </button>
          </div>
        </div>

        <!-- 阅读态附加头部：文档元信息与操作按钮 -->
        <div v-if="isInlineReading" class="files-reader-bar">
          <button type="button" class="btn" @click="backToFolder">
            ← {{ tr('files.backToFolder') }}
          </button>
          <div class="files-reader-meta">
            <b>{{ activeDoc?.title || activeInlineBrief?.title || inlineActiveTab?.title || '' }}</b>
            <small>{{ activeDoc?.relPath || activeInlineBrief?.relPath || inlineActiveTab?.url || '' }}</small>
          </div>
          <div class="files-reader-actions">
            <ReadingTools
              v-if="activeDoc && isMarkdownDoc"
              :key="activeDoc.assetId"
              inline
              :locale="locale"
              :headings="inlineHeadings"
              :active="inlineHeading"
              v-model:expanded="inlineOutlineExpanded"
              :pinned="inlineTocOpen"
              @toggle="toggleInlineToc"
              @jump="jumpInline"
            />
            <button v-if="activeDoc" class="btn doc-more" :aria-label="locale === 'en-US' ? 'More' : '更多操作'" @click="trash.menu($event, activeDoc)">•••</button>
            <FavoriteButton v-if="activeDoc && props.favorites" :doc="activeDoc" :model="props.favorites" :locale="locale" />
            <button v-if="activeDoc" type="button" class="btn" @click="copyRelPath(activeDoc.relPath)">
              {{ tr('files.copyPath') }}
            </button>
            <button
              v-if="activeDoc"
              type="button"
              class="btn"
              @click="emit('mark-read-state', activeDoc.assetId, activeDoc.readStatus !== 'read')"
            >
              {{ activeDoc.readStatus === 'read' ? tr('btn.markUnread') : tr('btn.markRead') }}
            </button>
            <button
              v-if="activeDoc && !isDemo"
              type="button"
              class="btn"
              @click="emit('open-external', activeDoc.relPath)"
            >
              {{ tr('btn.openExternal') }}
            </button>
            <button
              v-if="activeDoc && !isDemo"
              type="button"
              class="btn"
              @click="emit('reveal-file', activeDoc.relPath)"
            >
              {{ tr('btn.revealFinder') }}
            </button>
            <button
              type="button"
              class="btn primary"
              @click="openFullReader"
            >
              {{ tr('files.fullReader') }}
            </button>
          </div>
        </div>

        <!-- 浏览态附加头部：筛选与排序条 -->
        <div v-else class="files-filter-bar">
          <div class="flex" style="gap: 8px; flex-wrap: wrap">
          <div class="seg-pills" role="tablist">
            <button
              type="button"
              :class="{ active: readFilter === 'all' }"
              @click="readFilter = 'all'"
            >{{ tr('todos.all') }}</button>
            <button
              type="button"
              :class="{ active: readFilter === 'unread' }"
              @click="readFilter = 'unread'"
            >
              {{ tr('read.unread') }}
              <em v-if="folderUnreadCount > 0">{{ folderUnreadCount }}</em>
            </button>
            <button
              type="button"
              :class="{ active: readFilter === 'read' }"
              @click="readFilter = 'read'"
            >{{ tr('read.read') }}</button>
          </div>
          <button
            v-if="folderUnreadCount > 0"
            type="button"
            class="mark-all-read-btn"
            @click="markCurrentScopeAllRead"
          >
            ✓ {{ tr('files.markAllRead') }}
          </button>
          <button
            v-if="inlineTabs.length > 0"
            type="button"
            class="resume-tabs-pill"
            @click="resumeInlineTabs"
          >
            {{ tr('reader.resumeTabs', { n: inlineTabs.length }) }} →
          </button>
          </div>

          <div class="files-filter-selects">
            <select v-model="contentGroup" class="filter-select" :class="{ active: contentGroup !== 'all' }">
              <option value="all">{{ tr('files.kindAll') }}</option>
              <option value="notes">{{ tr('files.kindNotes') }}</option>
              <option value="web">{{ tr('files.kindWeb') }}</option>
              <option value="pdf">{{ tr('files.kindPdf') }}</option>
              <option value="media">{{ tr('files.kindMedia') }}</option>
            </select>

            <select v-model="timeWindow" class="filter-select" :class="{ active: timeWindow !== 'all' }">
              <option value="all">{{ tr('timeFilter.all') }}</option>
              <option value="today">{{ tr('files.timeToday') }}</option>
              <option value="7d">{{ tr('timeFilter.7d') }}</option>
              <option value="30d">{{ tr('timeFilter.30d') }}</option>
            </select>

            <select v-model="sortMode" class="filter-select" :class="{ active: sortMode !== 'added' }">
              <option value="added">{{ tr('files.sortAdded') }}</option>
              <option value="mtime">{{ tr('files.sortMtime') }}</option>
              <option value="name">{{ tr('files.sortName') }}</option>
              <option value="unread">{{ tr('files.sortUnread') }}</option>
            </select>

            <label class="archive-toggle-pill" :class="{ active: showArchived }">
              <input v-model="showArchived" type="checkbox" />
              <span>{{ tr('search.includeArchived') }}</span>
            </label>

            <button v-if="hasActiveFilters" type="button" class="link" @click="resetFilters">
              {{ tr('btn.reset') }}
            </button>
          </div>
        </div>
      </div>

      <!-- 模式 B：原地多标签阅读器（100% 占满右侧高度，支持多文档与内置网页标签即时切换） -->
      <div v-if="isInlineReading || inlineWebTabs.length > 0" v-show="isInlineReading" class="files-inline-reader">
        <template v-if="inlineWebTabs.length > 0">
          <WebTabPane
            v-for="wTab in inlineWebTabs"
            :key="wTab.tabId"
            :tab="wTab"
            :active="isInlineWebActive && inlineActiveTabId === wTab.tabId"
            :locale="locale"
            :favorites="props.favorites"
            @update-meta="(id, patch) => props.readerTabs?.updateWebTabMeta(id, patch)"
            @open-system-browser="(url) => emit('open-system-url', url)"
            @notify="(msg, tone) => emit('notify', msg, tone)"
          />
        </template>

        <div v-if="isInlineBriefActive && inlineBriefPreviewUrl" class="files-frame-container">
          <div v-if="iframeLoading" class="files-iframe-loading" aria-hidden="true"></div>
          <iframe
            ref="htmlIframeRef"
            class="files-inline-frame"
            :class="{ 'is-loading': iframeLoading }"
            :src="inlineBriefPreviewUrl"
            sandbox="allow-scripts"
            :title="activeInlineBrief?.title"
            @load="onHtmlIframeLoad"
          ></iframe>
        </div>

        <div v-else-if="activeDoc && isHtmlDoc && htmlPreviewUrl" class="files-frame-container">
          <div v-if="iframeLoading" class="files-iframe-loading" aria-hidden="true"></div>
          <iframe
            ref="htmlIframeRef"
            class="files-inline-frame"
            :class="{ 'is-loading': iframeLoading }"
            :src="htmlPreviewUrl"
            sandbox="allow-scripts"
            :title="activeDoc.title"
            @load="onHtmlIframeLoad"
          ></iframe>
        </div>

        <div v-else-if="activeDoc && isPdfDoc && mediaPreviewUrl" class="files-frame-container is-pdf">
          <iframe
            class="files-inline-frame"
            :src="mediaPreviewUrl"
            :title="activeDoc.title"
          ></iframe>
        </div>

        <div v-else-if="activeDoc && isImageDoc && mediaPreviewUrl" class="files-image-container" @scroll.passive="onReaderScroll">
          <img
            :src="mediaPreviewUrl"
            :alt="activeDoc.title"
            class="zoomable-standalone-img"
            :title="locale === 'en-US' ? 'Click to zoom' : '点击放大查看'"
            @click="openImageLightbox(mediaPreviewUrl, activeDoc.title)"
          />
        </div>

        <div
          v-else-if="activeDoc && !isInlineWebActive"
          class="files-reading-split"
          :class="{ 'has-toc': showInlineToc }"
        >
          <div ref="inlineReaderBodyRef" class="files-prose-scroll" @scroll.passive="onReaderScroll">
            <article
              class="files-prose-card"
              :class="{
                comfort: layout.widthMode === 'comfort',
                wide: layout.widthMode === 'wide',
                full: layout.widthMode === 'full',
              }"
              :style="isMarkdownDoc ? readingStyle : undefined"
            >
              <MarkdownHeader v-if="isMarkdownDoc" :doc="activeDoc" :parsed="parsedMarkdown" :locale="locale" />
              <template v-else>
                <h1 class="files-doc-h1">{{ activeDoc.title }}</h1>
                <div class="files-doc-sub">
                  <span>{{ labelDocContainer(locale, activeDoc) }}</span>
                  <span>·</span>
                  <span>{{ labelFileType(locale, activeDoc.fileTypeCode) }}</span>
                </div>
              </template>
              <div
                v-if="isMarkdownDoc && renderedMarkdownHtml"
                class="md-prose"
                @click="onInlineProseClick"
                @error.capture="showMissingImage"
                v-html="renderedMarkdownHtml"
              ></div>
              <pre
                v-else-if="renderedPlainHtml"
                class="files-plain-body"
                @click="onInlineProseClick"
                v-html="renderedPlainHtml"
              ></pre>
              <p v-else-if="activeDoc.bodyPending" class="empty">
                {{ locale === 'en-US' ? 'Loading content…' : '正在加载文档内容…' }}
              </p>
              <p v-else-if="isMarkdownDoc" class="empty">
                {{ locale === 'en-US' ? 'No body text available' : '暂无可显示的正文' }}
              </p>
              <p v-else class="empty">{{ tr('files.emptyList') }}</p>
            </article>
          </div>

          <aside v-if="showInlineToc" class="files-inline-toc" :aria-label="tr('reader.tocTitle')">
            <ReadingOutline
              v-model:expanded="inlineOutlineExpanded"
              :headings="inlineHeadings"
              :locale="locale"
              :active="inlineHeading"
              @jump="jumpInline"
            />
          </aside>
        </div>
      </div>

      <!-- 模式 A：目录文件浏览器 & 页内全文搜索结果 -->
      <div v-if="!isInlineReading" ref="browserScrollRef" class="files-browser-scroll" @scroll.passive="onReaderScroll">
        <!-- 子目录快捷卡片（浏览目录且非搜索、非手动全收起时显示；向下滚动自然滚走） -->
        <div
          v-if="!manualChromeHidden && !isSearching && (activeFolderNode ? activeFolderNode.children.length : visibleRootNodes.length)"
          class="files-subfolders-strip"
        >
          <button
            v-for="sub in (activeFolderNode ? activeFolderNode.children : visibleRootNodes)"
            :key="sub.path"
            type="button"
            class="subfolder-chip"
            :class="`tone-${sub.toneCode}`"
            @click="selectFolder(sub.path)"
          >
            <i aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.folder" /></svg>
            </i>
            <span>{{ sub.name }}</span>
            <em>{{ sub.totalFiles }}</em>
          </button>
        </div>

        <!-- 页内全文搜索结果 -->
        <div v-if="isSearching" class="card files-list-card">
          <div class="files-list-summary">
            <span>
              {{
                searchLoading
                  ? tr('btn.rescanning')
                  : tr('files.searchResultSummary', {
                      n: filteredSearchHits.length,
                      scope: searchScope === 'folder' && selectedFolderPath ? selectedFolderPath : tr('files.scopeVault'),
                    })
              }}
            </span>
          </div>

          <template v-if="filteredSearchHits.length">
            <div v-for="hit in filteredSearchHits" :key="hit.doc.assetId" @contextmenu.prevent.stop="trash.menu($event, hit.doc)" class="file-row">
              <button
                type="button"
                class="file"
                :class="{ unread: hit.doc.readStatus === 'unread' }"
                @click="selectDoc(hit.doc, searchTerms)"
              >
                <i aria-hidden="true" class="round" :class="docToneClass(hit.doc.fileTypeCode)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="docIconPath(hit.doc.fileTypeCode)" /></svg>
                </i>
                <span>
                  <b>
                    <template v-for="(p, i) in highlightParts(hit.doc.title, searchTerms)" :key="i">
                      <mark v-if="p.hit">{{ p.text }}</mark>
                      <template v-else>{{ p.text }}</template>
                    </template>
                    <span v-if="hit.isArchived" class="badge-archive">{{ tr('search.archivedBadge') }}</span>
                  </b>
                  <small>{{ folderSubPath(hit.doc) }} · {{ labelFileType(locale, hit.doc.fileTypeCode) }}</small>
                  <small v-if="hit.snippet" class="search-hit-snippet">
                    <template v-for="(p, i) in highlightParts(hit.snippet, searchTerms)" :key="i">
                      <mark v-if="p.hit">{{ p.text }}</mark>
                      <template v-else>{{ p.text }}</template>
                    </template>
                  </small>
                </span>
              </button>
              <button type="button" class="link file-unread" @click.stop="copyRelPath(hit.doc.relPath)">
                {{ tr('files.copyPath') }}
              </button>
              <time>{{ formatDocTime(locale, hit.doc) }}</time>
            </div>
          </template>
          <p v-else-if="!searchLoading" class="empty">{{ tr('search.empty') }}</p>
        </div>

        <!-- 常规目录文件列表 -->
        <div v-else class="card files-list-card">
          <div class="files-list-summary">
            <span>
              {{ tr('files.pagedProgress', { shown: visibleFolderDocs.length, total: filteredFolderDocs.length }) }}
            </span>
            <button
              v-if="selectedFolderPath && selectedFolderPath !== '__root__'"
              type="button"
              class="link"
              @click="copyRelPath(selectedFolderPath)"
            >
              {{ tr('files.copyFolderPath') }}
            </button>
          </div>

          <template v-if="visibleFolderDocs.length">
            <div v-for="doc in visibleFolderDocs" :key="doc.assetId" @contextmenu.prevent.stop="trash.menu($event, doc)" class="file-row">
              <button
                type="button"
                class="file"
                :class="{ unread: doc.readStatus === 'unread' }"
                @click="selectDoc(doc)"
              >
                <i aria-hidden="true" class="round" :class="docToneClass(doc.fileTypeCode)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="docIconPath(doc.fileTypeCode)" /></svg>
                </i>
                <span>
                  <b>{{ doc.title }}</b>
                  <small>
                    {{ folderSubPath(doc) }} · {{ labelFileType(locale, doc.fileTypeCode) }}
                    <template v-if="doc.readStatus === 'unread'"> · {{ labelReadStatus(locale, 'unread') }}</template>
                  </small>
                </span>
              </button>
              <button type="button" class="link file-unread" @click.stop="copyRelPath(doc.relPath)">
                {{ tr('files.copyPath') }}
              </button>
              <button
                type="button"
                class="link file-unread"
                @click.stop="emit('mark-read-state', doc.assetId, doc.readStatus !== 'read')"
              >
                {{ doc.readStatus === 'read' ? tr('btn.markUnread') : tr('btn.markRead') }}
              </button>
              <time>{{ formatDocTime(locale, doc) }}</time>
            </div>

            <div v-if="listLimit < filteredFolderDocs.length" class="paged-foot">
              <button
                type="button"
                class="btn"
                @click="listLimit = Math.min(filteredFolderDocs.length, listLimit + 50)"
              >
                {{ tr('files.loadMoreBatch', { n: Math.min(50, filteredFolderDocs.length - listLimit) }) }}
              </button>
            </div>
          </template>
          <p v-else class="empty">{{ tr('files.emptyFiltered') }}</p>
        </div>
      </div>
    </section>

    <ImageLightbox
      :src="lightboxSrc"
      :alt="lightboxAlt"
      :svg-html="lightboxSvg"
      :locale="locale"
      @close="closeImageLightbox"
    />
  </div>
</template>
