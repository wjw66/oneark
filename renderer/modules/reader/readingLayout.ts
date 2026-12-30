import { computed, nextTick, shallowRef, watch, type Ref } from 'vue';

const key = 'oneark.reader.layout';
export const WIDTH_MODES = ['comfort', 'wide', 'full'] as const;
export type ReaderWidthMode = (typeof WIDTH_MODES)[number];

export interface Layout {
  size: number;
  leading: number;
  serif: boolean;
  wide: boolean;
  widthMode: ReaderWidthMode;
}

const defaults: Layout = {
  size: 17,
  leading: 1.85,
  serif: false,
  wide: true,
  widthMode: 'wide',
};

function normalize(value: Partial<Layout> & { widthMode?: unknown }): Layout {
  let widthMode: ReaderWidthMode = defaults.widthMode;
  if (value.widthMode === 'comfort' || value.widthMode === 'wide' || value.widthMode === 'full') {
    widthMode = value.widthMode;
  } else if (value.wide === true) {
    widthMode = 'wide';
  }
  return {
    size: Number.isInteger(value.size) ? Math.max(14, Math.min(28, value.size!)) : defaults.size,
    leading: [1.65, 1.85, 2.1].find((n) => n === value.leading) ?? defaults.leading,
    serif: value.serif === true,
    wide: widthMode !== 'comfort',
    widthMode,
  };
}

function restore(): Layout {
  try {
    return normalize(JSON.parse(localStorage.getItem(key) || '{}'));
  } catch {
    return defaults;
  }
}

export const layout = shallowRef<Layout>(restore());

export function setLayout(change?: Partial<Layout>) {
  if (!change) {
    layout.value = { ...defaults };
  } else {
    const merged: Partial<Layout> = { ...layout.value, ...change };
    if (change.widthMode === undefined && typeof change.wide === 'boolean') {
      merged.widthMode = change.wide ? 'wide' : 'comfort';
    }
    layout.value = normalize(merged);
  }
  try {
    localStorage.setItem(key, JSON.stringify(layout.value));
  } catch {
    // Private windows can still adjust the layout in memory.
  }
}

export function cycleWidthMode(): ReaderWidthMode {
  const cur = layout.value.widthMode;
  const next: ReaderWidthMode = cur === 'wide' ? 'full' : cur === 'full' ? 'comfort' : 'wide';
  setLayout({ widthMode: next });
  return next;
}

export const readingStyle = computed(() => ({
  '--reader-font-size': layout.value.size + 'px',
  '--reader-leading': String(layout.value.leading),
  '--reader-face': layout.value.serif
    ? 'Georgia, "Songti SC", "Noto Serif CJK SC", SimSun, serif'
    : 'var(--sans)',
}));

// Find the last item at or above the reading line without measuring the whole article.
export function indexAtLine(items: ArrayLike<Element>, line: number) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid].getBoundingClientRect().top <= line) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

// A block and a fraction survive changes in wrapping and column width.
export interface ReadingPoint {
  index: number;
  fraction: number;
  gap: number;
}

export function readingPoint(el: HTMLElement | null, inset: number): ReadingPoint | undefined {
  if (!el || el.scrollTop < 1) return;
  const blocks = el.querySelector('.md-prose')?.children;
  if (!blocks?.length) return;
  const line = el.getBoundingClientRect().top + inset;
  const index = indexAtLine(blocks, line);
  if (index < 0) return;
  const rect = blocks[index].getBoundingClientRect();
  const fraction = Math.min(1, (line - rect.top) / Math.max(1, rect.height));
  return { index, fraction, gap: Math.max(0, line - rect.bottom) };
}

export function restorePoint(el: HTMLElement, point: ReadingPoint, inset: number) {
  const block = el.querySelector('.md-prose')?.children[point.index];
  if (!block) return;
  const rect = block.getBoundingClientRect();
  const line = el.getBoundingClientRect().top + inset;
  el.scrollTop += rect.top + point.fraction * rect.height + point.gap - line;
}

export function keepReadingPosition(container: Ref<HTMLElement | null>, inset: () => number, toc?: Ref<boolean>) {
  watch(toc ? [layout, toc] : [layout], async () => {
    const el = container.value;
    const point = readingPoint(el, inset());
    if (!el || !point) return;
    await nextTick();
    if (el === container.value) restorePoint(el, point, inset());
  });
}

export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

export function scrollToReadingTarget(container: HTMLElement, target: HTMLElement, inset: number) {
  const top = container.scrollTop + target.getBoundingClientRect().top - container.getBoundingClientRect().top - inset;
  container.scrollTo({ top, behavior: scrollBehavior() });
}

export function useReadingProgress(container: Ref<HTMLElement | null>, content: Ref<string>, headingInset: () => number) {
  const progress = shallowRef(0);
  const active = shallowRef('');
  let headings: ArrayLike<HTMLElement> = [];
  let frame = 0;

  function update() {
    frame = 0;
    const el = container.value;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    progress.value = max > 0 ? Math.max(0, Math.min(1, el.scrollTop / max)) : 0;
    if (!headings.length) return;
    const bottom = max > 0 && el.scrollTop >= max - 1;
    // Allow for subpixel rounding when a jump places a heading exactly at the reading line.
    const line = el.getBoundingClientRect().top + headingInset() + 2;
    const index = bottom ? headings.length - 1 : indexAtLine(headings, line);
    active.value = headings[Math.max(0, index)].id;
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  watch(headingInset, schedule);
  watch([container, content], ([el, html], _, cleanup) => {
    progress.value = 0;
    active.value = '';
    headings = [];
    if (!el) return;
    if (html) headings = el.querySelectorAll<HTMLElement>('.md-prose :is(h1,h2,h3,h4,h5,h6)[id]');
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(el);
    const article = el.querySelector('.reader-paper, .files-prose-card');
    if (article) observer?.observe(article);
    el.addEventListener('scroll', schedule, { passive: true });
    schedule();
    cleanup(() => {
      observer?.disconnect();
      el.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
      frame = 0;
    });
  }, { flush: 'post' });
  return { progress, active };
}
