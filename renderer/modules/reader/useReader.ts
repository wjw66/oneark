import { computed, ref, nextTick, watch, onBeforeUnmount, type Ref } from 'vue';
import type { PageEntry } from '../../app/navigation';
import type { LocaleCode, WorkbenchDoc } from '../../../contracts';
import { useDocument } from '../files/useDocument';
import {
  highlightPlainTextToHtml,
  highlightSafeHtml,
  parseRichMarkdown,
  type MarkdownDocumentView,
} from '../../markdown';
import { keepReadingPosition, restorePoint, scrollBehavior, scrollToReadingTarget, useReadingProgress } from './readingLayout';
import { readingTone } from './readingTone';
import { findSection, imageSource, readerLink, resolveVaultTarget } from './readerLinks';
import { isInlineRenderableDoc } from '../files/useDocumentActions';
import { handleTechnicalClick } from './technicalBlocks';
import { renderMermaidInContainer } from '../../mermaid-render';

interface Options {
  currentPage: Readonly<Ref<PageEntry | null>>;
  docs: Readonly<Ref<WorkbenchDoc[]>>;
  briefs?: Readonly<Ref<Array<{ briefId: string; relPath: string; title: string }>>>;
  vaultPath?: Readonly<Ref<string | undefined>>;
  locale: Readonly<Ref<LocaleCode>>;
  pageFileLimit: Ref<number>;
  pageFileList: Readonly<Ref<WorkbenchDoc[]>>;
  ALL_FILES_BATCH: number;
  showNotice: (message: string, opts?: { tone?: 'error' | 'info' }) => void;
  tr: (key: string, vars?: Record<string, string | number>) => string;
  openDoc: (doc: WorkbenchDoc, options?: Pick<PageEntry, 'fragment'>) => Promise<void>;
  openDocExternally?: (relPath: string) => Promise<void>;
  openVaultFolder?: (folderPath: string) => void;
  openExternalUrl: (href: string, title?: string) => Promise<void>;
  openSystemExternalUrl?: (href: string) => Promise<void>;
}
export function useReader({
  currentPage,
  docs,
  briefs,
  vaultPath,
  locale,
  pageFileLimit,
  pageFileList,
  ALL_FILES_BATCH,
  showNotice,
  tr,
  openDoc,
  openDocExternally,
  openVaultFolder,
  openExternalUrl,
  openSystemExternalUrl,
}: Options) {
  const frozenReaderDoc = ref<WorkbenchDoc | null>(null);
  const externalChangeNotice = ref<{
    kind: 'modified' | 'renamed' | 'deleted';
    newRelPath?: string;
  } | null>(null);
  const previewReloadTick = ref(0);
  const readerBodyRef = ref<HTMLElement | null>(null);
  const workspaceElRef = ref<HTMLElement | null>(null);
  const readerTocOpen = ref(true);
  const showBackToTop = ref(false);

  // Immersive reader (document & brief) whole-header auto-hide + manual collapse state
  const focusChromeRef = ref<HTMLElement | null>(null);
  const briefFrameRef = ref<HTMLIFrameElement | null>(null);
  const focusChromeHidden = ref(false);
  const focusManualHidden = ref(false);
  const focusChromeScrolled = ref(false);
  const focusChromeHeight = ref(54);
  const focusReadingInset = () => (focusChromeHidden.value ? 28 : focusChromeHeight.value + 24);
  // Automatic hide only moves the header visually. Keep jumps clear of it when it comes back.
  const headingInset = () => focusManualHidden.value ? 28 : focusChromeHeight.value + 24;
  keepReadingPosition(workspaceElRef, focusReadingInset, readerTocOpen);

  const currentMeta = computed<WorkbenchDoc | null>(() => {
    if (currentPage.value?.kind !== 'document' || !currentPage.value.docId) return null;
    const live = docs.value.find((d) => d.assetId === currentPage.value?.docId) ?? null;
    if (frozenReaderDoc.value && frozenReaderDoc.value.assetId === currentPage.value.docId) {
      return {
        ...frozenReaderDoc.value,
        readStatus: live?.readStatus ?? frozenReaderDoc.value.readStatus,
      };
    }
    return live;
  });

  const currentDoc = useDocument(currentMeta, (message) => showNotice(message, { tone: 'error' }));
  const isHtmlDoc = computed(() => currentDoc.value?.fileTypeCode === 'html');
  const isPdfDoc = computed(() => currentDoc.value?.fileTypeCode === 'pdf');
  const isImageDoc = computed(() => currentDoc.value?.fileTypeCode === 'image');
  const isFullFrameReader = computed(() => isHtmlDoc.value || isPdfDoc.value);
  const isImmersiveReading = computed(
    () =>
      currentPage.value?.kind === 'document' ||
      currentPage.value?.kind === 'brief' ||
      currentPage.value?.kind === 'web',
  );
  const isImmersiveHtml = computed(
    () => currentPage.value?.kind === 'brief' || (currentPage.value?.kind === 'document' && isHtmlDoc.value),
  );

  const htmlPreviewUrl = computed(() => {
    if (!isHtmlDoc.value || !currentDoc.value || !window.oneark) return '';
    return `oneark-preview://doc/${encodeURIComponent(currentDoc.value.assetId)}?m=${currentDoc.value.mtimeMs}&r=${previewReloadTick.value}&inset=56`;
  });
  const mediaPreviewUrl = computed(() => {
    if ((!isImageDoc.value && !isPdfDoc.value) || !currentDoc.value || !window.oneark) return '';
    const leafName =
      currentDoc.value.relPath.split('/').pop() ||
      `${currentDoc.value.title}.${currentDoc.value.fileTypeCode}`;
    return `oneark-preview://media/${encodeURIComponent(currentDoc.value.assetId)}/${encodeURIComponent(leafName)}?m=${currentDoc.value.mtimeMs}&r=${previewReloadTick.value}`;
  });
  const isMarkdownDoc = computed(
    () => currentDoc.value?.fileTypeCode === 'md' || currentDoc.value?.fileTypeCode === 'note',
  );
  const readerHighlightTerms = computed<string[]>(() =>
    currentPage.value?.kind === 'document' ? (currentPage.value.highlightTerms ?? []) : [],
  );
  const readerLightboxSrc = ref<string | null>(null);
  const readerLightboxAlt = ref('');
  const readerLightboxSvg = ref<string | null>(null);
  const htmlReaderFrameRef = ref<HTMLIFrameElement | null>(null);

  let focusChromeResizeObs: ResizeObserver | null = null;
  let lastFocusScrollTop = 0;
  let focusScrollAnchor = 0;
  let focusScrollDir: 'up' | 'down' | null = null;

  function activeFocusIframe(): HTMLIFrameElement | null {
    if (currentPage.value?.kind === 'brief') return briefFrameRef.value;
    if (currentPage.value?.kind === 'document' && isHtmlDoc.value) return htmlReaderFrameRef.value;
    return null;
  }

  function postFocusIframeInset(px: number): void {
    try {
      activeFocusIframe()?.contentWindow?.postMessage(
        { type: 'oneark-set-inset', px: Math.max(0, Math.round(px)) },
        '*',
      );
    } catch {
      // Ignore cross-origin postMessage failure if iframe is not yet ready.
    }
  }

  function isFocusChromeInteractiveOpen(): boolean {
    const chrome = focusChromeRef.value;
    if (!chrome) return false;
    const active = document.activeElement as HTMLElement | null;
    if (active && chrome.contains(active) && (active.tagName === 'SELECT' || active.tagName === 'INPUT')) {
      return true;
    }
    try {
      if (chrome.querySelector(':popover-open')) return true;
    } catch {
      // Ignore environments without :popover-open selector support.
    }
    return false;
  }

  function resetFocusChrome(): void {
    focusChromeHidden.value = false;
    focusManualHidden.value = false;
    focusChromeScrolled.value = false;
    lastFocusScrollTop = 0;
    focusScrollAnchor = 0;
    focusScrollDir = null;
  }

  function measureFocusChrome(): void {
    if (!isImmersiveReading.value) return;
    const h = focusChromeRef.value?.getBoundingClientRect().height ?? 0;
    if (h > 30) {
      const rounded = Math.round(h);
      if (rounded !== focusChromeHeight.value) {
        focusChromeHeight.value = rounded;
        if (isImmersiveHtml.value && !focusManualHidden.value) {
          postFocusIframeInset(rounded);
        }
      }
    }
  }

  function collapseFocusChromeManually(): void {
    focusManualHidden.value = true;
    focusChromeHidden.value = true;
    if (isImmersiveHtml.value) {
      postFocusIframeInset(0);
    }
  }

  function revealFocusChrome(): void {
    focusChromeHidden.value = false;
    if (focusManualHidden.value) {
      focusManualHidden.value = false;
      if (isImmersiveHtml.value) {
        postFocusIframeInset(focusChromeHeight.value);
      }
    }
  }

  function onFocusIframeLoad(): void {
    measureFocusChrome();
    postFocusIframeInset(focusManualHidden.value ? 0 : focusChromeHeight.value);
  }

  function handleFocusScrollMetrics(scrollTop: number, maxScroll: number): void {
    const st = Math.max(0, scrollTop);
    focusChromeScrolled.value = st > 28;

    if (isFocusChromeInteractiveOpen()) {
      focusChromeHidden.value = false;
      lastFocusScrollTop = st;
      return;
    }

    if (focusManualHidden.value) {
      lastFocusScrollTop = st;
      return;
    }

    if (st <= 28) {
      focusChromeHidden.value = false;
      lastFocusScrollTop = st;
      focusScrollAnchor = st;
      focusScrollDir = null;
      return;
    }

    // Ignore bottom rubber-band bounce on macOS
    if (maxScroll > 0 && st >= maxScroll - 6) {
      lastFocusScrollTop = st;
      return;
    }

    const delta = st - lastFocusScrollTop;
    if (Math.abs(delta) < 1) return;

    const dir: 'up' | 'down' = delta > 0 ? 'down' : 'up';
    if (dir !== focusScrollDir) {
      focusScrollDir = dir;
      focusScrollAnchor = lastFocusScrollTop;
    }

    const moved = Math.abs(st - focusScrollAnchor);
    if (dir === 'down' && st > 56 && moved >= 22) {
      focusChromeHidden.value = true;
    } else if (dir === 'up' && moved >= 14) {
      revealFocusChrome();
    }

    lastFocusScrollTop = st;
  }

  function onReaderIframeMessage(event: MessageEvent): void {
    const frame = activeFocusIframe();
    if (!frame || event.source !== frame.contentWindow) return;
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
      newTab?: boolean;
    } | null;
    if (!data) return;

    if (data.type === 'oneark-iframe-header' && typeof data.hidden === 'boolean') {
      if (typeof data.scrolled === 'boolean') {
        focusChromeScrolled.value = data.scrolled;
      }
      if (focusManualHidden.value) return;
      if (isFocusChromeInteractiveOpen()) {
        focusChromeHidden.value = false;
        return;
      }
      if (data.hidden) {
        focusChromeHidden.value = true;
      } else {
        revealFocusChrome();
      }
      return;
    }

    if (data.type === 'oneark-iframe-scroll') {
      if (typeof data.scrollTop === 'number' && typeof data.maxScroll === 'number') {
        handleFocusScrollMetrics(data.scrollTop, data.maxScroll);
      }
      return;
    }

    if (data.type === 'oneark-iframe-image' && typeof data.src === 'string') {
      const src = data.src.trim();
      if (/^(https?:\/\/|data:image\/|oneark-preview:\/\/)/i.test(src)) {
        openReaderImageLightbox(src, typeof data.alt === 'string' ? data.alt : currentDoc.value?.title || '');
      }
      return;
    }

    if (data.type === 'oneark-iframe-link' && typeof data.href === 'string') {
      const rawHref = data.href.trim();
      if (!rawHref) return;
      if (/^https?:\/\//i.test(rawHref)) {
        void openExternalUrl(rawHref, typeof (data as { title?: string }).title === 'string' ? (data as { title?: string }).title : undefined);
        return;
      }
      if (/^mailto:/i.test(rawHref)) {
        void (openSystemExternalUrl ?? openExternalUrl)(rawHref);
        return;
      }
      let fromRelPath = '';
      if (currentPage.value?.kind === 'document' && currentDoc.value) {
        fromRelPath = currentDoc.value.relPath;
      } else if (currentPage.value?.kind === 'brief' && currentPage.value.briefId) {
        fromRelPath = briefs?.value.find((b) => b.briefId === currentPage.value?.briefId)?.relPath ?? '';
      }
      const resolved = resolveVaultTarget(docs.value, { relPath: fromRelPath }, rawHref, 'any', vaultPath?.value);
      void dispatchResolvedVaultLink(resolved);
    }
  }

  async function dispatchResolvedVaultLink(link: ReturnType<typeof resolveVaultTarget>): Promise<void> {
    if (link.outsideVault) {
      showNotice(tr('reader.outsideVaultBlocked', { target: link.raw }), { tone: 'error' });
      return;
    }
    if (link.doc) {
      if (currentPage.value?.kind === 'document' && link.doc.assetId === currentDoc.value?.assetId) {
        jumpToFragment(link.fragment ?? '');
        return;
      }
      if (!isInlineRenderableDoc(link.doc)) {
        if (openDocExternally) {
          await openDocExternally(link.doc.relPath);
          showNotice(tr('reader.openedExternally', { target: link.doc.relPath }));
        }
        return;
      }
      await openDoc(link.doc, { fragment: link.fragment });
      return;
    }
    if (link.folderPath && openVaultFolder) {
      openVaultFolder(link.folderPath);
      return;
    }
    showNotice(tr('reader.linkNotFound', { target: link.raw }), { tone: 'error' });
  }

  function openReaderImageLightbox(src: string, alt = ''): void {
    if (!src) return;
    readerLightboxSvg.value = null;
    readerLightboxSrc.value = src;
    readerLightboxAlt.value = alt;
  }

  function openReaderSvgLightbox(svgHtml: string, alt = ''): void {
    if (!svgHtml) return;
    readerLightboxSrc.value = null;
    readerLightboxSvg.value = svgHtml;
    readerLightboxAlt.value = alt;
  }

  function closeReaderLightbox(): void {
    readerLightboxSrc.value = null;
    readerLightboxSvg.value = null;
    readerLightboxAlt.value = '';
  }

  const parsedMarkdownDoc = computed<MarkdownDocumentView | null>(() => {
    if (!isMarkdownDoc.value || !currentDoc.value?.body) return null;
    const fromDoc = currentDoc.value;
    return parseRichMarkdown(fromDoc.body, locale.value, {
      resolveImageSrc: href => imageSource(docs.value, fromDoc, href),
      resolveLinkStatus: (href, kind) => {
        const resolved = resolveVaultTarget(
          docs.value,
          fromDoc,
          href,
          kind === 'wiki' ? 'wiki' : 'any',
          vaultPath?.value,
        );
        if (resolved.doc) return 'resolved';
        if (resolved.folderPath) return 'folder';
        return 'missing';
      },
    });
  });
  const readerHeadings = computed(() => parsedMarkdownDoc.value?.headings ?? []);
  const showReaderToc = computed(
    () =>
      currentPage.value?.kind === 'document' &&
      isMarkdownDoc.value &&
      readerTocOpen.value &&
      readerHeadings.value.length >= 2,
  );
  const renderedMarkdownState = computed(() => {
    if (!parsedMarkdownDoc.value?.html) return { html: '', count: 0 };
    return highlightSafeHtml(parsedMarkdownDoc.value.html, readerHighlightTerms.value);
  });
  const renderedPlainState = computed(() => {
    if (
      isMarkdownDoc.value ||
      isHtmlDoc.value ||
      isPdfDoc.value ||
      isImageDoc.value ||
      !currentDoc.value?.body
    ) {
      return { html: '', count: 0 };
    }
    return highlightPlainTextToHtml(currentDoc.value.body, readerHighlightTerms.value);
  });
  const renderedMarkdown = computed(() => renderedMarkdownState.value.html);
  const readerHitCount = computed(() =>
    isMarkdownDoc.value ? renderedMarkdownState.value.count : renderedPlainState.value.count,
  );

  const { progress: readerScrollProgress, active: activeHeadingId } =
    useReadingProgress(workspaceElRef, renderedMarkdown, headingInset);

  function onWorkspaceScroll(event: Event): void {
    const el = event.target as HTMLElement | null;
    if (!el) return;
    if (currentPage.value?.kind === 'document') {
      showBackToTop.value = el.scrollTop > 480;
      if (!isFullFrameReader.value) {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        handleFocusScrollMetrics(el.scrollTop, maxScroll);
      }
      return;
    }
    if (
      currentPage.value?.kind !== 'files' &&
      currentPage.value?.kind !== 'inbox' &&
      currentPage.value?.kind !== 'memory'
    ) {
      return;
    }
    if (pageFileLimit.value >= pageFileList.value.length) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 260) {
      pageFileLimit.value = Math.min(pageFileList.value.length, pageFileLimit.value + ALL_FILES_BATCH);
    }
  }

  function scrollToHeading(id: string): void {
    const el = workspaceElRef.value;
    const target = readerBodyRef.value?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (el && target) {
      activeHeadingId.value = id;
      scrollToReadingTarget(el, target, headingInset());
    }
  }

  function scrollReaderToTop(): void {
    workspaceElRef.value?.scrollTo({ top: 0, behavior: scrollBehavior() });
  }

  function jumpToFragment(fragment: string) {
    const el = workspaceElRef.value;
    const root = readerBodyRef.value;
    if (!el || !root) return;
    const section = findSection(root, fragment);
    if (!section) showNotice(tr('reader.sectionNotFound', { target: fragment }), { tone: 'error' });
    else if (section === root) scrollReaderToTop();
    else scrollToReadingTarget(el, section, headingInset());
  }

  async function onReaderProseClick(event: MouseEvent): Promise<void> {
    const target = event.target as HTMLElement | null;

    if (target?.closest('.md-code-block, .md-mermaid')) {
      await handleTechnicalClick(event, openReaderSvgLightbox, message => showNotice(message, { tone: 'error' }));
      return;
    }

    const imgEl = target?.closest<HTMLImageElement>('img');
    if (imgEl?.src && !imgEl.closest('a[href], [data-internal-link]')) {
      event.preventDefault();
      openReaderImageLightbox(imgEl.currentSrc || imgEl.src, imgEl.alt || currentDoc.value?.title || '');
      return;
    }

    const link = target && currentDoc.value && readerLink(target, docs.value, currentDoc.value, vaultPath?.value);
    if (link) {
      event.preventDefault();
      await dispatchResolvedVaultLink(link);
      return;
    }

    const anchorEl = target?.closest<HTMLAnchorElement>('a[href]');
    if (anchorEl) {
      const rawHref = anchorEl.getAttribute('href')?.trim() ?? '';
      if (/^https?:\/\//i.test(rawHref)) {
        event.preventDefault();
        await openExternalUrl(rawHref, anchorEl.textContent?.trim());
        return;
      }
      if (/^mailto:/i.test(rawHref)) {
        event.preventDefault();
        await (openSystemExternalUrl ?? openExternalUrl)(rawHref);
        return;
      }
    }
  }

  watch(readingTone, async () => {
    if (currentPage.value?.kind === 'document' && parsedMarkdownDoc.value?.hasMermaid) {
      await renderMermaidInContainer(readerBodyRef.value);
    }
  }, { flush: 'post' });

  watch(
    [renderedMarkdown, () => currentPage.value?.docId, () => previewReloadTick.value],
    async () => {
      showBackToTop.value = (workspaceElRef.value?.scrollTop ?? 0) > 480;
      if (currentPage.value?.kind === 'document' && parsedMarkdownDoc.value?.hasMermaid) {
        await nextTick();
        await renderMermaidInContainer(readerBodyRef.value);
      }
    },
    { flush: 'post' },
  );

  // The back stack may be restored before the asynchronous document body arrives.
  watch([currentPage, () => currentDoc.value?.body], async ([page, body]) => {
    if (!body || page?.kind !== 'document') return;
    // openPage resets the reused scroll container on the next tick.
    await nextTick();
    if (page !== currentPage.value || body !== currentDoc.value?.body) return;
    if (page.savedScrollTop !== undefined && workspaceElRef.value) {
      workspaceElRef.value.scrollTop = page.savedScrollTop;
      delete page.savedScrollTop;
    } else if (page.point && workspaceElRef.value) {
      restorePoint(workspaceElRef.value, page.point, focusReadingInset());
      delete page.point;
    } else if (page.fragment !== undefined) {
      jumpToFragment(page.fragment);
      delete page.fragment;
    } else if (readerHighlightTerms.value.length) {
      readerBodyRef.value?.querySelector('mark.reader-hit')?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
    }
  }, { flush: 'post' });

  watch(
    () => [currentPage.value?.kind, currentPage.value?.docId, currentPage.value?.briefId, currentPage.value?.tabId, previewReloadTick.value],
    () => {
      resetFocusChrome();
      if (isImmersiveReading.value) {
        void nextTick(() => {
          measureFocusChrome();
        });
      }
    },
  );

  watch(focusChromeRef, (el, prev) => {
    if (typeof ResizeObserver === 'undefined') return;
    if (!focusChromeResizeObs) {
      focusChromeResizeObs = new ResizeObserver(() => {
        requestAnimationFrame(measureFocusChrome);
      });
    }
    if (prev) focusChromeResizeObs.unobserve(prev);
    if (el) {
      focusChromeResizeObs.observe(el);
      measureFocusChrome();
    }
  });

  onBeforeUnmount(() => {
    if (focusChromeResizeObs) {
      focusChromeResizeObs.disconnect();
      focusChromeResizeObs = null;
    }
  });

  function clearReaderHighlight(): void {
    if (currentPage.value?.kind === 'document') {
      currentPage.value.highlightTerms = [];
    }
  }

  function reloadCurrentReaderDoc(): void {
    if (currentPage.value?.kind !== 'document' || !currentPage.value.docId) return;
    const fresh = docs.value.find((d) => d.assetId === currentPage.value?.docId);
    if (fresh) {
      frozenReaderDoc.value = { ...fresh };
    }
    previewReloadTick.value += 1;
    externalChangeNotice.value = null;
    showNotice(locale.value === 'en-US' ? 'Reloaded latest file content' : '已加载最新文件内容');
  }

  return {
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
  };
}
