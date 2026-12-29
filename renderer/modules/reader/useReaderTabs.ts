import { computed, ref, watch, type Ref } from 'vue';
import type { FileTypeCode, WorkbenchBrief, WorkbenchDoc } from '../../../contracts';
import type { ReadingPoint } from './readingLayout';

export type ReaderTabKind = 'document' | 'brief' | 'web';

export interface ReaderTab {
  tabId: string;
  kind: ReaderTabKind;
  docId?: string;
  fileTypeCode?: FileTypeCode;
  relPath?: string;
  briefId?: string;
  url?: string;
  initialUrl?: string;
  title: string;
  loading?: boolean;
  loadError?: string | null;
  fragment?: string;
  highlightTerms?: string[];
  savedScrollTop?: number;
  point?: ReadingPoint;
  openerTabId?: string;
}

interface TabVisitSnapshot {
  tabId: string;
  kind: ReaderTabKind;
  docId?: string;
  fileTypeCode?: FileTypeCode;
  relPath?: string;
  briefId?: string;
  url?: string;
  initialUrl?: string;
  title: string;
  fragment?: string;
  savedScrollTop?: number;
}

function deriveWebTitle(rawUrl: string, hint?: string): string {
  const cleanHint = (hint ?? '').trim();
  if (cleanHint && !/^https?:\/\//i.test(cleanHint)) {
    return cleanHint.slice(0, 80);
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./i, '');
    const tail = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.split('/').filter(Boolean).pop() : '';
    if (tail) {
      let decoded = tail;
      try {
        decoded = decodeURIComponent(tail);
      } catch {
        // Keep raw tail.
      }
      return `${host} · ${decoded}`.slice(0, 80);
    }
    return host || rawUrl;
  } catch {
    return rawUrl.slice(0, 80);
  }
}

function normalizeHttpUrl(rawUrl: string): string | null {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

let tabCounter = 0;
function nextTabId(prefix: ReaderTabKind): string {
  tabCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${tabCounter}`;
}

export function useReaderTabs(options: {
  docs: Readonly<Ref<WorkbenchDoc[]>>;
  briefs: Readonly<Ref<WorkbenchBrief[]>>;
}) {
  const { docs, briefs } = options;

  const tabs = ref<ReaderTab[]>([]);
  const activeTabId = ref<string | null>(null);
  const visitHistory = ref<TabVisitSnapshot[]>([]);
  const visitCursor = ref(-1);

  const activeTab = computed<ReaderTab | null>(
    () => tabs.value.find((t) => t.tabId === activeTabId.value) ?? null,
  );
  const MAX_LIVE_WEB_TABS = 4;
  const liveWebOrder = ref<string[]>([]);

  watch(
    activeTab,
    (cur) => {
      if (cur?.kind !== 'web') return;
      const filtered = liveWebOrder.value.filter((id) => id !== cur.tabId);
      liveWebOrder.value = [cur.tabId, ...filtered].slice(0, MAX_LIVE_WEB_TABS);
    },
    { immediate: true, flush: 'sync' },
  );

  watch(
    tabs,
    (list) => {
      const validWebIds = new Set(list.filter((t) => t.kind === 'web').map((t) => t.tabId));
      if (liveWebOrder.value.some((id) => !validWebIds.has(id))) {
        liveWebOrder.value = liveWebOrder.value.filter((id) => validWebIds.has(id));
      }
    },
    { flush: 'sync' },
  );

  const webTabs = computed<ReaderTab[]>(() => {
    const liveSet = new Set(liveWebOrder.value);
    return tabs.value.filter((t) => t.kind === 'web' && liveSet.has(t.tabId));
  });

  const canStepBack = computed(() => visitCursor.value > 0);
  const canStepForward = computed(
    () => visitCursor.value >= 0 && visitCursor.value < visitHistory.value.length - 1,
  );

  function toSnapshot(tab: ReaderTab): TabVisitSnapshot {
    return {
      tabId: tab.tabId,
      kind: tab.kind,
      docId: tab.docId,
      fileTypeCode: tab.fileTypeCode,
      relPath: tab.relPath,
      briefId: tab.briefId,
      url: tab.url,
      initialUrl: tab.initialUrl,
      title: tab.title,
      fragment: tab.fragment,
      savedScrollTop: tab.savedScrollTop,
    };
  }

  function recordVisit(tab: ReaderTab): void {
    const current = visitHistory.value[visitCursor.value];
    if (
      current &&
      current.tabId === tab.tabId &&
      (current.fragment ?? '') === (tab.fragment ?? '')
    ) {
      current.title = tab.title;
      current.url = tab.url;
      return;
    }
    const truncated =
      visitCursor.value >= 0
        ? visitHistory.value.slice(0, visitCursor.value + 1)
        : [];
    truncated.push(toSnapshot(tab));
    if (truncated.length > 80) {
      truncated.splice(0, truncated.length - 80);
    }
    visitHistory.value = truncated;
    visitCursor.value = truncated.length - 1;
  }

  function saveActiveScroll(scrollTop: number | undefined): void {
    if (scrollTop === undefined || !Number.isFinite(scrollTop)) return;
    const cur = activeTab.value;
    if (cur) {
      cur.savedScrollTop = Math.max(0, Math.round(scrollTop));
    }
    const snap = visitHistory.value[visitCursor.value];
    if (snap && cur && snap.tabId === cur.tabId) {
      snap.savedScrollTop = cur.savedScrollTop;
    }
  }

  function insertTabAfterActive(newTab: ReaderTab): ReaderTab {
    const curIdx = tabs.value.findIndex((t) => t.tabId === activeTabId.value);
    if (curIdx >= 0) {
      const next = [...tabs.value];
      next.splice(curIdx + 1, 0, newTab);
      tabs.value = next;
    } else {
      tabs.value = [...tabs.value, newTab];
    }
    return newTab;
  }

  function openDocTab(
    doc: WorkbenchDoc,
    opts: {
      highlightTerms?: string[];
      fragment?: string;
      point?: ReadingPoint;
      activate?: boolean;
      currentScrollTop?: number;
    } = {},
  ): ReaderTab {
    if (opts.currentScrollTop !== undefined) {
      saveActiveScroll(opts.currentScrollTop);
    }
    const activate = opts.activate !== false;
    let tab = tabs.value.find((t) => t.kind === 'document' && t.docId === doc.assetId);
    if (tab) {
      tab.title = doc.title;
      tab.fileTypeCode = doc.fileTypeCode;
      tab.relPath = doc.relPath;
      if (opts.fragment !== undefined) tab.fragment = opts.fragment;
      if (opts.highlightTerms !== undefined) {
        tab.highlightTerms = opts.highlightTerms.length ? [...opts.highlightTerms] : undefined;
      }
      if (opts.point !== undefined) tab.point = opts.point;
    } else {
      tab = insertTabAfterActive({
        tabId: nextTabId('document'),
        kind: 'document',
        docId: doc.assetId,
        fileTypeCode: doc.fileTypeCode,
        relPath: doc.relPath,
        title: doc.title,
        fragment: opts.fragment,
        highlightTerms: opts.highlightTerms?.length ? [...opts.highlightTerms] : undefined,
        point: opts.point,
        openerTabId: activeTabId.value ?? undefined,
      });
    }
    if (activate) {
      activeTabId.value = tab.tabId;
      recordVisit(tab);
    }
    return tab;
  }

  function openBriefTab(
    brief: WorkbenchBrief,
    opts: { activate?: boolean; currentScrollTop?: number } = {},
  ): ReaderTab {
    if (opts.currentScrollTop !== undefined) {
      saveActiveScroll(opts.currentScrollTop);
    }
    const activate = opts.activate !== false;
    let tab = tabs.value.find((t) => t.kind === 'brief' && t.briefId === brief.briefId);
    if (tab) {
      tab.title = brief.title;
      tab.relPath = brief.relPath;
    } else {
      tab = insertTabAfterActive({
        tabId: nextTabId('brief'),
        kind: 'brief',
        briefId: brief.briefId,
        relPath: brief.relPath,
        title: brief.title,
        openerTabId: activeTabId.value ?? undefined,
      });
    }
    if (activate) {
      activeTabId.value = tab.tabId;
      recordVisit(tab);
    }
    return tab;
  }

  function openWebTab(
    rawUrl: string,
    opts: {
      title?: string;
      activate?: boolean;
      forceNewTab?: boolean;
      currentScrollTop?: number;
    } = {},
  ): ReaderTab | null {
    const norm = normalizeHttpUrl(rawUrl);
    if (!norm) return null;
    if (opts.currentScrollTop !== undefined) {
      saveActiveScroll(opts.currentScrollTop);
    }
    const activate = opts.activate !== false;
    let tab = !opts.forceNewTab
      ? tabs.value.find((t) => t.kind === 'web' && (t.url === norm || t.initialUrl === norm))
      : undefined;
    if (!tab) {
      tab = insertTabAfterActive({
        tabId: nextTabId('web'),
        kind: 'web',
        url: norm,
        initialUrl: norm,
        title: deriveWebTitle(norm, opts.title),
        loading: true,
        loadError: null,
        openerTabId: activeTabId.value ?? undefined,
      });
    } else if (opts.title && (!tab.title || tab.title === tab.url)) {
      tab.title = deriveWebTitle(norm, opts.title);
    }
    if (activate) {
      activeTabId.value = tab.tabId;
      recordVisit(tab);
    }
    return tab;
  }

  function selectTab(tabId: string, currentScrollTop?: number): ReaderTab | null {
    const target = tabs.value.find((t) => t.tabId === tabId) ?? null;
    if (!target) return null;
    if (activeTabId.value !== tabId && currentScrollTop !== undefined) {
      saveActiveScroll(currentScrollTop);
    }
    activeTabId.value = target.tabId;
    recordVisit(target);
    return target;
  }

  function updateWebTabMeta(
    tabId: string,
    patch: { title?: string; url?: string; loading?: boolean; loadError?: string | null },
  ): void {
    const tab = tabs.value.find((t) => t.tabId === tabId && t.kind === 'web');
    if (!tab) return;
    if (patch.url) tab.url = patch.url;
    if (patch.title && patch.title.trim()) {
      tab.title = patch.title.trim().slice(0, 96);
    }
    if (typeof patch.loading === 'boolean') tab.loading = patch.loading;
    if (patch.loadError !== undefined) tab.loadError = patch.loadError;

    const snap = visitHistory.value[visitCursor.value];
    if (snap && snap.tabId === tabId) {
      snap.title = tab.title;
      if (tab.url) snap.url = tab.url;
    }
  }

  function restoreTabFromSnapshot(snap: TabVisitSnapshot): ReaderTab | null {
    const existingById = tabs.value.find((t) => t.tabId === snap.tabId);
    if (existingById) return existingById;

    if (snap.kind === 'document' && snap.docId) {
      const existingDoc = tabs.value.find((t) => t.kind === 'document' && t.docId === snap.docId);
      if (existingDoc) return existingDoc;
      const liveDoc = docs.value.find((d) => d.assetId === snap.docId);
      if (!liveDoc) return null;
      return insertTabAfterActive({
        tabId: snap.tabId,
        kind: 'document',
        docId: liveDoc.assetId,
        fileTypeCode: liveDoc.fileTypeCode,
        relPath: liveDoc.relPath,
        title: liveDoc.title,
        fragment: snap.fragment,
        savedScrollTop: snap.savedScrollTop,
      });
    }
    if (snap.kind === 'brief' && snap.briefId) {
      const existingBrief = tabs.value.find((t) => t.kind === 'brief' && t.briefId === snap.briefId);
      if (existingBrief) return existingBrief;
      const liveBrief = briefs.value.find((b) => b.briefId === snap.briefId);
      if (!liveBrief) return null;
      return insertTabAfterActive({
        tabId: snap.tabId,
        kind: 'brief',
        briefId: liveBrief.briefId,
        relPath: liveBrief.relPath,
        title: liveBrief.title,
      });
    }
    if (snap.kind === 'web' && (snap.url || snap.initialUrl)) {
      const targetUrl = snap.url || snap.initialUrl!;
      const existingWeb = tabs.value.find((t) => t.kind === 'web' && t.url === targetUrl);
      if (existingWeb) return existingWeb;
      return insertTabAfterActive({
        tabId: snap.tabId,
        kind: 'web',
        url: targetUrl,
        initialUrl: targetUrl,
        title: snap.title || deriveWebTitle(targetUrl),
        loading: true,
        loadError: null,
      });
    }
    return null;
  }

  function stepBack(currentScrollTop?: number): ReaderTab | null {
    if (!canStepBack.value) return null;
    if (currentScrollTop !== undefined) saveActiveScroll(currentScrollTop);
    let idx = visitCursor.value - 1;
    while (idx >= 0) {
      const snap = visitHistory.value[idx];
      const restored = restoreTabFromSnapshot(snap);
      if (restored) {
        visitCursor.value = idx;
        if (snap.fragment !== undefined) restored.fragment = snap.fragment;
        if (snap.savedScrollTop !== undefined) restored.savedScrollTop = snap.savedScrollTop;
        activeTabId.value = restored.tabId;
        return restored;
      }
      idx -= 1;
    }
    return null;
  }

  function stepForward(currentScrollTop?: number): ReaderTab | null {
    if (!canStepForward.value) return null;
    if (currentScrollTop !== undefined) saveActiveScroll(currentScrollTop);
    let idx = visitCursor.value + 1;
    while (idx < visitHistory.value.length) {
      const snap = visitHistory.value[idx];
      const restored = restoreTabFromSnapshot(snap);
      if (restored) {
        visitCursor.value = idx;
        if (snap.fragment !== undefined) restored.fragment = snap.fragment;
        if (snap.savedScrollTop !== undefined) restored.savedScrollTop = snap.savedScrollTop;
        activeTabId.value = restored.tabId;
        return restored;
      }
      idx += 1;
    }
    return null;
  }

  function pruneHistoryByTabIds(removedIds: Set<string>): void {
    if (!removedIds.size || !visitHistory.value.length) return;
    const nextHist: TabVisitSnapshot[] = [];
    let nextCursor = -1;
    for (let i = 0; i < visitHistory.value.length; i += 1) {
      const item = visitHistory.value[i];
      if (removedIds.has(item.tabId)) continue;
      const prev = nextHist.at(-1);
      if (prev && prev.tabId === item.tabId && (prev.fragment ?? '') === (item.fragment ?? '')) {
        if (i <= visitCursor.value) nextCursor = nextHist.length - 1;
        continue;
      }
      nextHist.push(item);
      if (i <= visitCursor.value) {
        nextCursor = nextHist.length - 1;
      }
    }
    if (nextCursor < 0 && nextHist.length > 0) {
      nextCursor = 0;
    }
    visitHistory.value = nextHist;
    visitCursor.value = nextCursor;
  }

  function closeTab(tabId: string): ReaderTab | null {
    const idx = tabs.value.findIndex((t) => t.tabId === tabId);
    if (idx < 0) return activeTab.value;
    const closing = tabs.value[idx];
    const remaining = tabs.value.filter((t) => t.tabId !== tabId);
    tabs.value = remaining;

    if (!remaining.length) {
      activeTabId.value = null;
      visitHistory.value = [];
      visitCursor.value = -1;
      return null;
    }
    if (activeTabId.value !== tabId) {
      pruneHistoryByTabIds(new Set([tabId]));
      return activeTab.value;
    }

    // Prefer returning to openerTabId (the document/brief where the link was clicked).
    let nextTab: ReaderTab | undefined;
    if (closing.openerTabId) {
      nextTab = remaining.find((t) => t.tabId === closing.openerTabId);
    }
    if (!nextTab) {
      for (let i = visitCursor.value - 1; i >= 0; i -= 1) {
        const snapId = visitHistory.value[i].tabId;
        const hit = remaining.find((t) => t.tabId === snapId);
        if (hit) {
          nextTab = hit;
          break;
        }
      }
    }
    if (!nextTab) {
      nextTab = remaining[Math.max(0, idx - 1)] ?? remaining[0];
    }
    pruneHistoryByTabIds(new Set([tabId]));
    activeTabId.value = nextTab.tabId;
    recordVisit(nextTab);
    return nextTab;
  }

  function closeOtherTabs(keepTabId: string): ReaderTab | null {
    const keep = tabs.value.find((t) => t.tabId === keepTabId) ?? null;
    if (!keep) return activeTab.value;
    const removed = new Set(tabs.value.filter((t) => t.tabId !== keepTabId).map((t) => t.tabId));
    tabs.value = [keep];
    pruneHistoryByTabIds(removed);
    activeTabId.value = keep.tabId;
    recordVisit(keep);
    return keep;
  }

  function closeAllTabs(): void {
    tabs.value = [];
    liveWebOrder.value = [];
    activeTabId.value = null;
    visitHistory.value = [];
    visitCursor.value = -1;
  }

  function resetAllTabState(): void {
    tabs.value = [];
    liveWebOrder.value = [];
    activeTabId.value = null;
    visitHistory.value = [];
    visitCursor.value = -1;
  }

  function syncRenamedOrUpdatedDocs(): void {
    for (const tab of tabs.value) {
      if (tab.kind === 'document' && tab.docId) {
        const live = docs.value.find((d) => d.assetId === tab.docId);
        if (live) {
          tab.title = live.title;
          tab.relPath = live.relPath;
          tab.fileTypeCode = live.fileTypeCode;
        }
      } else if (tab.kind === 'brief' && tab.briefId) {
        const liveBrief = briefs.value.find((b) => b.briefId === tab.briefId);
        if (liveBrief) {
          tab.title = liveBrief.title;
          tab.relPath = liveBrief.relPath;
        }
      }
    }
  }

  return {
    tabs,
    webTabs,
    activeTabId,
    activeTab,
    canStepBack,
    canStepForward,
    openDocTab,
    openBriefTab,
    openWebTab,
    selectTab,
    updateWebTabMeta,
    saveActiveScroll,
    stepBack,
    stepForward,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    resetAllTabState,
    syncRenamedOrUpdatedDocs,
  };
}
