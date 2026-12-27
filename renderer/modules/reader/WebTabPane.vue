<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { LocaleCode } from '../../../contracts';
import type { useFavorites } from '../favorites/useFavorites';
import { t } from '../../i18n';
import type { ReaderTab } from './useReaderTabs';

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  reload?: () => void;
  stop?: () => void;
  getURL?: () => string;
  getTitle?: () => string;
}

const props = defineProps<{
  tab: ReaderTab;
  active: boolean;
  locale: LocaleCode;
  favorites?: ReturnType<typeof useFavorites>;
  topInsetPx?: number;
}>();

const emit = defineEmits<{
  'update-meta': [
    tabId: string,
    patch: { title?: string; url?: string; loading?: boolean; loadError?: string | null },
  ];
  'open-system-browser': [url: string];
  notify: [text: string, tone?: 'info' | 'error'];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);

const hostRef = ref<HTMLElement | null>(null);
const liveUrl = ref(props.tab.url || props.tab.initialUrl || '');
const liveTitle = ref(props.tab.title || '');
const isLoading = ref(true);
const loadError = ref<string | null>(null);
const canWebBack = ref(false);
const canWebForward = ref(false);
const webviewSupported = ref(false);

let webviewEl: ElectronWebviewElement | null = null;
const cleanups: Array<() => void> = [];

const isHttps = computed(() => /^https:\/\//i.test(liveUrl.value));

const isUrlFavorited = computed(() => {
  if (!props.favorites?.state.value || !liveUrl.value) return false;
  return props.favorites.state.value.items.some(
    (item) => item.kind === 'url' && !item.archivedAt && item.url === liveUrl.value,
  );
});

function syncNavCapabilities(): void {
  if (!webviewEl) return;
  try {
    canWebBack.value = typeof webviewEl.canGoBack === 'function' ? webviewEl.canGoBack() : false;
    canWebForward.value = typeof webviewEl.canGoForward === 'function' ? webviewEl.canGoForward() : false;
  } catch {
    // Guest webContents may not be dom-ready yet.
  }
}

function goWebBack(): void {
  try {
    if (webviewEl && typeof webviewEl.canGoBack === 'function' && webviewEl.canGoBack()) {
      webviewEl.goBack?.();
    }
  } catch {
    // Ignore transient guest state errors.
  }
}

function goWebForward(): void {
  try {
    if (webviewEl && typeof webviewEl.canGoForward === 'function' && webviewEl.canGoForward()) {
      webviewEl.goForward?.();
    }
  } catch {
    // Ignore transient guest state errors.
  }
}

function reloadOrStop(): void {
  loadError.value = null;
  if (!webviewEl) return;
  try {
    if (isLoading.value && typeof webviewEl.stop === 'function') {
      webviewEl.stop();
      isLoading.value = false;
      emit('update-meta', props.tab.tabId, { loading: false });
    } else if (typeof webviewEl.reload === 'function') {
      isLoading.value = true;
      emit('update-meta', props.tab.tabId, { loading: true, loadError: null });
      webviewEl.reload();
    }
  } catch {
    // Fallback: reset src attribute if guest crashed or never attached.
    webviewEl.setAttribute('src', liveUrl.value);
  }
}

async function copyLiveUrl(): Promise<void> {
  if (!liveUrl.value) return;
  try {
    await navigator.clipboard.writeText(liveUrl.value);
    emit('notify', tr('reader.webUrlCopied'));
  } catch {
    emit('notify', props.locale === 'en-US' ? 'Copy failed' : '复制失败', 'error');
  }
}

async function favoriteCurrentUrl(): Promise<void> {
  if (!props.favorites || !liveUrl.value) return;
  const saved = await props.favorites.saveLink(liveUrl.value, liveTitle.value || props.tab.title, null);
  if (saved && !isUrlFavorited.value) {
    emit('notify', props.locale === 'en-US' ? 'Saved to Favorites' : '已收藏当前网页');
  }
}

function listen<K extends string>(el: HTMLElement, type: K, fn: (evt: Event & Record<string, unknown>) => void): void {
  const handler = fn as EventListener;
  el.addEventListener(type, handler);
  cleanups.push(() => el.removeEventListener(type, handler));
}

onMounted(() => {
  const host = hostRef.value;
  const initial = props.tab.initialUrl || props.tab.url || '';
  if (!host || !initial || typeof document.createElement !== 'function') {
    isLoading.value = false;
    emit('update-meta', props.tab.tabId, { loading: false });
    return;
  }

  // Imperatively mount <webview> so Vue's template compiler never warns in custom test harnesses
  // and reactive state updates never re-assign src / force unintended reloads.
  const el = document.createElement('webview') as ElectronWebviewElement;
  el.className = 'web-tab-guest';
  if (typeof el.setAttribute === 'function') {
    el.setAttribute('partition', 'persist:oneark-web');
    el.setAttribute('allowpopups', 'true');
    el.setAttribute('src', initial);
  } else {
    (el as unknown as { props?: Record<string, string> }).props = {
      partition: 'persist:oneark-web',
      src: initial,
    };
  }

  webviewSupported.value = Boolean(window.oneark);

  listen(el, 'did-start-loading', () => {
    isLoading.value = true;
    loadError.value = null;
    emit('update-meta', props.tab.tabId, { loading: true, loadError: null });
  });

  listen(el, 'did-stop-loading', () => {
    isLoading.value = false;
    syncNavCapabilities();
    let title: string | undefined;
    let url: string | undefined;
    try {
      title = typeof el.getTitle === 'function' ? el.getTitle() : undefined;
      url = typeof el.getURL === 'function' ? el.getURL() : undefined;
    } catch {
      // Ignore if guest not ready.
    }
    if (url && /^https?:\/\//i.test(url)) liveUrl.value = url;
    if (title && title.trim()) liveTitle.value = title.trim();
    emit('update-meta', props.tab.tabId, {
      loading: false,
      title: liveTitle.value || undefined,
      url: liveUrl.value || undefined,
    });
  });

  listen(el, 'dom-ready', () => {
    syncNavCapabilities();
  });

  listen(el, 'page-title-updated', (evt) => {
    const tVal = typeof evt.title === 'string' ? evt.title.trim() : '';
    if (tVal) {
      liveTitle.value = tVal;
      emit('update-meta', props.tab.tabId, { title: tVal });
    }
  });

  listen(el, 'did-navigate', (evt) => {
    const nextUrl = typeof evt.url === 'string' ? evt.url.trim() : '';
    if (/^https?:\/\//i.test(nextUrl)) {
      liveUrl.value = nextUrl;
      loadError.value = null;
      emit('update-meta', props.tab.tabId, { url: nextUrl, loadError: null });
    }
    syncNavCapabilities();
  });

  listen(el, 'did-navigate-in-page', (evt) => {
    if (evt.isMainFrame === false) return;
    const nextUrl = typeof evt.url === 'string' ? evt.url.trim() : '';
    if (/^https?:\/\//i.test(nextUrl)) {
      liveUrl.value = nextUrl;
      emit('update-meta', props.tab.tabId, { url: nextUrl });
    }
    syncNavCapabilities();
  });

  listen(el, 'did-fail-load', (evt) => {
    if (evt.isMainFrame === false) return;
    const code = Number(evt.errorCode ?? 0);
    // -3 is ERR_ABORTED (normal redirect / fast navigation cancellation).
    if (code === -3 || code === 0) return;
    const desc = typeof evt.errorDescription === 'string' ? evt.errorDescription : `ERR_${code}`;
    isLoading.value = false;
    loadError.value = desc;
    emit('update-meta', props.tab.tabId, { loading: false, loadError: desc });
  });

  if (typeof host.appendChild === 'function') {
    host.appendChild(el);
  }
  webviewEl = el;
});

onBeforeUnmount(() => {
  for (const fn of cleanups.splice(0)) fn();
  if (webviewEl && webviewEl.parentNode) {
    webviewEl.parentNode.removeChild(webviewEl);
  }
  webviewEl = null;
});
</script>

<template>
  <div
    v-show="active"
    class="web-tab-pane"
    :style="topInsetPx ? { paddingTop: `${topInsetPx}px` } : undefined"
  >
    <div class="web-tab-toolbar">
      <div class="web-tab-nav-group">
        <button
          type="button"
          class="tiny-icon-btn"
          :disabled="!canWebBack"
          :title="locale === 'en-US' ? 'Web page back' : '网页内后退'"
          :aria-label="locale === 'en-US' ? 'Web page back' : '网页内后退'"
          @click="goWebBack"
        >←</button>
        <button
          type="button"
          class="tiny-icon-btn"
          :disabled="!canWebForward"
          :title="locale === 'en-US' ? 'Web page forward' : '网页内前进'"
          :aria-label="locale === 'en-US' ? 'Web page forward' : '网页内前进'"
          @click="goWebForward"
        >→</button>
        <button
          type="button"
          class="tiny-icon-btn"
          :title="tr('reader.webReload')"
          :aria-label="tr('reader.webReload')"
          @click="reloadOrStop"
        >{{ isLoading ? '×' : '↻' }}</button>
      </div>

      <button
        type="button"
        class="web-tab-address"
        :title="`${tr('reader.webCopyUrl')}: ${liveUrl}`"
        @click="copyLiveUrl"
      >
        <span class="web-tab-scheme-badge" :class="{ secure: isHttps }">
          {{ isHttps ? 'HTTPS' : 'HTTP' }}
        </span>
        <span class="web-tab-url-text">{{ liveUrl }}</span>
      </button>

      <div class="web-tab-actions">
        <button
          v-if="favorites"
          type="button"
          class="btn"
          :class="{ 'is-saved': isUrlFavorited }"
          @click="favoriteCurrentUrl"
        >
          {{ isUrlFavorited ? (locale === 'en-US' ? '★ Saved' : '★ 已收藏') : (locale === 'en-US' ? '☆ Save' : '☆ 收藏') }}
        </button>
        <button
          type="button"
          class="btn"
          @click="emit('open-system-browser', liveUrl)"
        >
          {{ tr('reader.webOpenExternal') }}
        </button>
      </div>
    </div>

    <div class="web-tab-stage">
      <div v-if="isLoading" class="web-tab-loading-bar" aria-hidden="true"></div>

      <div v-if="loadError" class="web-tab-error-card" role="alert">
        <b>{{ tr('reader.webLoadError') }}</b>
        <small>{{ liveUrl }} ({{ loadError }})</small>
        <div class="flex" style="gap: 8px; margin-top: 8px">
          <button type="button" class="btn primary" @click="reloadOrStop">
            {{ tr('reader.webReload') }}
          </button>
          <button type="button" class="btn" @click="emit('open-system-browser', liveUrl)">
            {{ tr('reader.webOpenExternal') }}
          </button>
        </div>
      </div>

      <div ref="hostRef" class="web-tab-webview-host"></div>
    </div>
  </div>
</template>
