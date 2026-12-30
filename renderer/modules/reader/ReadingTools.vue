<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue';
import ReadingOutline from './ReadingOutline.vue';
import type { LocaleCode } from '../../../contracts';
import type { MarkdownHeading } from '../../markdown';
import { t } from '../../i18n';
import {
  WIDTH_MODES,
  type ReaderWidthMode,
  cycleWidthMode,
  layout,
  setLayout,
} from './readingLayout';
import {
  customSkins,
  deleteCustomReaderSkin,
  importCustomReaderSkin,
  loadReaderSkins,
  openReaderSkinsFolder,
  readingTone,
  setReadingTone,
  tones,
} from './readingTone';

const props = defineProps<{
  locale: LocaleCode;
  headings: MarkdownHeading[];
  inline?: boolean;
  active?: string;
  pinned?: boolean;
}>();
const emit = defineEmits<{ jump: [id: string]; toggle: [] }>();
const expanded = defineModel<string[]>('expanded', { default: () => [] });
const english = computed(() => props.locale === 'en-US');
const labels = computed(() => english.value
  ? { title: 'Reading settings', reset: 'Reset layout', size: 'Size', face: 'Font', leading: 'Spacing',
      width: 'Width', theme: 'Theme', skins: 'CSS Skins', importSkin: 'Import .css', openDir: 'Skins Folder',
      faces: ['Sans', 'Serif'],
      widthMap: { comfort: 'Focus', wide: 'Wide', full: 'Full' } as Record<ReaderWidthMode, string>,
      cycleHint: 'Click to switch reading width (Focus / Wide / Full)',
      spacing: ['Tight', 'Regular', 'Loose'], mist: 'Mist', pine: 'Pine', ink: 'Night' }
  : { title: '阅读设置', reset: '重置排版', size: '字号', face: '字体', leading: '行距',
      width: '版心', theme: '配色', skins: '皮肤包', importSkin: '导入 .css', openDir: '皮肤目录',
      faces: ['黑体', '宋体'],
      widthMap: { comfort: '适中', wide: '宽幅', full: '铺满' } as Record<ReaderWidthMode, string>,
      cycleHint: '点击一键切换版心宽度（宽幅 / 铺满 / 适中）',
      spacing: ['紧凑', '舒适', '宽松'], mist: '雾白', pine: '松绿', ink: '夜读' });
const skinError = ref('');
const validSkins = computed(() => customSkins.value.filter((s) => s.valid));
onMounted(() => {
  void loadReaderSkins();
});
async function onImportSkin(): Promise<void> {
  skinError.value = '';
  const res = await importCustomReaderSkin();
  if (!res.ok && res.message) skinError.value = res.message;
}
function resetAllReading(): void {
  setLayout();
  if (readingTone.value.startsWith('custom:')) {
    setReadingTone('pine');
  }
  skinError.value = '';
}
const settingsId = useId();
const outlineId = useId();
const outline = ref<HTMLElement | null>(null);
const outlineOpen = ref(false);
function positionPanel(event: Event) {
  const panel = event.currentTarget as HTMLElement;
  const button = panel.parentElement?.querySelector('[popovertarget="' + panel.id + '"]');
  if (!button) return;
  const rect = button.getBoundingClientRect();
  panel.style.setProperty('--panel-y', rect.bottom + 16 + 'px');
  panel.style.setProperty('--panel-right', window.innerWidth - rect.right + 'px');
}
function jump(id: string) {
  outline.value?.hidePopover();
  emit('jump', id);
}
</script>

<template>
  <div class="reader-tools">
    <button
      type="button"
      class="reader-tool-btn reading-width-btn"
      :class="{ active: layout.widthMode === 'full' }"
      :title="labels.cycleHint"
      :aria-label="`${labels.width}: ${labels.widthMap[layout.widthMode]}`"
      @click="cycleWidthMode()"
    >↔ {{ labels.widthMap[layout.widthMode] }}</button>
    <button type="button" class="reader-tool-btn reading-aa" :popovertarget="settingsId"
      :title="labels.title" :aria-label="labels.title">Aa</button>
    <template v-if="headings.length">
      <button v-if="headings.length >= 2" type="button" class="reader-tool-btn reading-pin"
        :class="{ active: pinned }" :aria-pressed="pinned" @click="emit('toggle')">{{ t(locale,'reader.tocToggle') }}</button>
      <button type="button" class="reader-tool-btn" :class="{ 'reading-compact': headings.length >= 2 }"
        :popovertarget="outlineId">{{ t(locale,'reader.tocToggle') }}</button>
      <div :id="outlineId" ref="outline" popover="auto" @beforetoggle="positionPanel"
        @toggle="outlineOpen = $event.newState === 'open'" class="reading-panel reading-outline"
        :aria-label="t(locale,'reader.tocTitle')" role="navigation">
        <ReadingOutline v-if="outlineOpen" v-model:expanded="expanded"
          :headings="headings" :locale="locale" :active="active" @jump="jump" />
      </div>
    </template>
    <div :id="settingsId" popover="auto" @beforetoggle="positionPanel" class="reading-panel reading-options" role="group" :aria-label="labels.title">
      <div class="reading-caption">
        <strong>{{ labels.title }}</strong>
        <button type="button" @click="resetAllReading">{{ labels.reset }}</button>
      </div>
      <div class="reading-row">
        <span>{{ labels.size }}</span>
        <div class="reading-choices">
          <button type="button" :aria-label="t(locale, 'reader.fontSmaller')" :disabled="layout.size <= 14"
            @click="setLayout({ size: layout.size - 1 })">A−</button>
          <output>{{ layout.size }} px</output>
          <button type="button" :aria-label="t(locale, 'reader.fontLarger')" :disabled="layout.size >= 28"
            @click="setLayout({ size: layout.size + 1 })">A+</button>
        </div>
      </div>
      <div class="reading-row">
        <span>{{ labels.face }}</span>
        <div class="reading-choices">
          <button v-for="(name, i) in labels.faces" :key="name"
            type="button" :aria-pressed="layout.serif === Boolean(i)"
            @click="setLayout({ serif: Boolean(i) })">{{ name }}</button>
        </div>
      </div>
      <div class="reading-row">
        <span>{{ labels.width }}</span>
        <div class="reading-choices">
          <button v-for="mode in WIDTH_MODES" :key="mode"
            type="button" :aria-pressed="layout.widthMode === mode"
            @click="setLayout({ widthMode: mode })">{{ labels.widthMap[mode] }}</button>
        </div>
      </div>
      <div class="reading-row">
        <span>{{ labels.leading }}</span>
        <div class="reading-choices">
          <button v-for="(value, i) in [1.65, 1.85, 2.1]" :key="value" type="button"
            :aria-pressed="layout.leading === value" @click="setLayout({ leading: value })">{{ labels.spacing[i] }}</button>
        </div>
      </div>
      <div class="reading-row">
        <span>{{ labels.theme }}</span>
        <div class="reading-choices">
          <button v-for="tone in tones" :key="tone" type="button" :aria-pressed="readingTone === tone"
            @click="setReadingTone(tone)">{{ labels[tone] }}</button>
        </div>
      </div>
      <div class="reading-skins-block">
        <div class="reading-row">
          <span>{{ labels.skins }}</span>
          <div class="reading-skin-actions">
            <button type="button" class="reading-skin-btn" @click="onImportSkin">{{ labels.importSkin }}</button>
            <button type="button" class="reading-skin-btn" @click="openReaderSkinsFolder">{{ labels.openDir }}</button>
          </div>
        </div>
        <div v-if="validSkins.length" class="reading-skin-pills">
          <div
            v-for="skin in validSkins"
            :key="skin.id"
            class="reading-skin-chip"
            :class="{ active: readingTone === `custom:${skin.id}` }"
          >
            <button
              type="button"
              :aria-pressed="readingTone === `custom:${skin.id}`"
              @click="setReadingTone(`custom:${skin.id}`)"
            >{{ skin.name }}</button>
            <button
              type="button"
              class="reading-skin-del"
              :aria-label="`Delete ${skin.name}`"
              @click.stop="deleteCustomReaderSkin(skin.id)"
            >×</button>
          </div>
        </div>
        <small v-if="skinError" class="reading-skin-err">{{ skinError }}</small>
      </div>
    </div>
  </div>
</template>
