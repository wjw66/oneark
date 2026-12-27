<script setup lang="ts">
import { ref, watch, nextTick } from 'vue';
import type { FileTypeCode, LocaleCode } from '../../../contracts';
import { t } from '../../i18n';
import type { ReaderTab } from './useReaderTabs';

const props = defineProps<{
  tabs: ReaderTab[];
  activeTabId: string | null;
  canStepBack: boolean;
  canStepForward: boolean;
  locale: LocaleCode;
  compact?: boolean;
}>();

const emit = defineEmits<{
  select: [tabId: string];
  close: [tabId: string];
  'close-others': [keepTabId: string];
  'close-all': [];
  back: [];
  forward: [];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);
const stripRef = ref<HTMLElement | null>(null);

const FILE_ICONS: Partial<Record<FileTypeCode, string>> = {
  md: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 16.5v-4.2l2 2.1 2-2.1v4.2 M15.5 12.3v4.2',
  note: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h4.5',
  html: 'M8 8l-4 4 4 4 M16 8l4 4-4 4 M13.5 5.5l-3 13',
  pdf: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h7',
  image: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z M8.5 9.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z M20 15l-4.5-4.5L7 19',
  txt: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M8.5 13h7 M8.5 16.5h4.5',
};

const GLOBE_PATH =
  'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z';
const BRIEF_PATH =
  'M12 4v2 M12 18v2 M4.93 4.93l1.41 1.41 M17.66 17.66l1.41 1.41 M2 12h2 M20 12h2 M6.34 17.66l-1.41 1.41 M19.07 4.93l-1.41 1.41 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z';

function tabIconPath(tab: ReaderTab): string {
  if (tab.kind === 'web') return GLOBE_PATH;
  if (tab.kind === 'brief') return BRIEF_PATH;
  return (tab.fileTypeCode && FILE_ICONS[tab.fileTypeCode]) || FILE_ICONS.md!;
}

function tabTooltip(tab: ReaderTab): string {
  if (tab.kind === 'web') return `${tab.title}\n${tab.url || tab.initialUrl || ''}`.trim();
  if (tab.relPath) return `${tab.title}\n${tab.relPath}`;
  return tab.title;
}

function onStripWheel(event: WheelEvent): void {
  const el = stripRef.value;
  if (!el) return;
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && el.scrollWidth > el.clientWidth) {
    event.preventDefault();
    el.scrollLeft += event.deltaY;
  }
}

watch(
  () => props.activeTabId,
  async (id) => {
    if (!id) return;
    await nextTick();
    const activeEl = stripRef.value?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`);
    activeEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  },
);
</script>

<template>
  <div v-if="tabs.length > 0" class="reader-tabbar" :class="{ compact }">
    <div class="reader-tab-nav">
      <button
        type="button"
        class="reader-nav-step"
        :disabled="!canStepBack"
        :aria-label="tr('reader.tabBack')"
        :title="`${tr('reader.tabBack')} (⌘[)`"
        @click="emit('back')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
      <button
        type="button"
        class="reader-nav-step"
        :disabled="!canStepForward"
        :aria-label="tr('reader.tabForward')"
        :title="`${tr('reader.tabForward')} (⌘])`"
        @click="emit('forward')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>

    <div ref="stripRef" class="reader-tab-strip" role="tablist" @wheel="onStripWheel">
      <div
        v-for="tab in tabs"
        :key="tab.tabId"
        :data-tab-id="tab.tabId"
        role="tab"
        tabindex="0"
        class="reader-tab-pill"
        :class="[
          `is-${tab.kind}`,
          { active: tab.tabId === activeTabId, loading: tab.kind === 'web' && tab.loading },
        ]"
        :aria-selected="tab.tabId === activeTabId"
        :title="tabTooltip(tab)"
        @click="emit('select', tab.tabId)"
        @keydown.enter.prevent="emit('select', tab.tabId)"
        @auxclick.middle.prevent="emit('close', tab.tabId)"
      >
        <i class="reader-tab-icon" aria-hidden="true">
          <span v-if="tab.kind === 'web' && tab.loading" class="reader-tab-spinner"></span>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <path :d="tabIconPath(tab)" />
          </svg>
        </i>
        <span class="reader-tab-title">{{ tab.title }}</span>
        <button
          type="button"
          class="reader-tab-close"
          :aria-label="`${tr('reader.closeTab')} ${tab.title}`"
          :title="tr('reader.closeTab')"
          @click.stop="emit('close', tab.tabId)"
        >×</button>
      </div>
    </div>

    <div v-if="tabs.length >= 2" class="reader-tab-tools">
      <button
        v-if="tabs.length >= 3 && activeTabId"
        type="button"
        class="reader-tab-bulk"
        @click="emit('close-others', activeTabId)"
      >
        {{ tr('reader.closeOtherTabs') }}
      </button>
      <button
        type="button"
        class="reader-tab-bulk"
        @click="emit('close-all')"
      >
        {{ tr('reader.closeAllTabs') }}
      </button>
    </div>
  </div>
</template>
