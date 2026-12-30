<script setup lang="ts">
import type { DocEditorMode, LocaleCode } from '../../../contracts';
import type { DocSaveStatus } from '../../modules/editor/useDocEditor';

const props = defineProps<{
  mode: DocEditorMode;
  isMarkdown: boolean;
  saveStatus: DocSaveStatus;
  hasRestorableBaseline?: boolean;
  locale: LocaleCode;
}>();

const emit = defineEmits<{
  'change-mode': [mode: DocEditorMode];
  'save-now': [];
  'restore-baseline': [];
}>();

function statusText(): string {
  const en = props.locale === 'en-US';
  switch (props.saveStatus) {
    case 'saving':
      return en ? 'Saving…' : '保存中…';
    case 'unsaved':
      return en ? 'Unsaved' : '未保存';
    case 'conflict':
      return en ? 'External change' : '发现外部变更';
    case 'error':
      return en ? 'Save failed' : '保存失败';
    default:
      return en ? 'Saved' : '已保存';
  }
}
</script>

<template>
  <div class="doc-mode-bar">
    <div
      class="doc-mode-pills"
      role="tablist"
      :aria-label="locale === 'en-US' ? 'Document view and edit mode' : '文档阅读与编辑模式'"
    >
      <button
        type="button"
        role="tab"
        :aria-selected="mode === 'read'"
        :class="{ active: mode === 'read' }"
        @click="emit('change-mode', 'read')"
      >
        {{ locale === 'en-US' ? 'Read' : '阅读' }}
      </button>
      <template v-if="isMarkdown">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'live'"
          :class="{ active: mode === 'live' }"
          :title="locale === 'en-US' ? 'Obsidian-style Live Preview' : '类 Obsidian 实时预览编辑'"
          @click="emit('change-mode', 'live')"
        >
          {{ locale === 'en-US' ? 'Live' : '实时预览' }}
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'split'"
          :class="{ active: mode === 'split' }"
          :title="locale === 'en-US' ? 'Side-by-side Split Preview' : '左编辑右渲染分屏对照'"
          @click="emit('change-mode', 'split')"
        >
          {{ locale === 'en-US' ? 'Split' : '分屏' }}
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'source'"
          :class="{ active: mode === 'source' }"
          :title="locale === 'en-US' ? 'Raw Markdown Source' : '纯 Markdown 源码模式'"
          @click="emit('change-mode', 'source')"
        >
          {{ locale === 'en-US' ? 'Source' : '源码' }}
        </button>
      </template>
      <template v-else>
        <button
          type="button"
          role="tab"
          :aria-selected="mode !== 'read'"
          :class="{ active: mode !== 'read' }"
          @click="emit('change-mode', 'source')"
        >
          {{ locale === 'en-US' ? 'Edit' : '编辑' }}
        </button>
      </template>
    </div>

    <button
      v-if="mode !== 'read' || saveStatus !== 'saved'"
      type="button"
      class="doc-save-pill"
      :class="`is-${saveStatus}`"
      :title="locale === 'en-US' ? 'Click to save now (⌘S / Ctrl+S)' : '点击立即保存（⌘S / Ctrl+S）'"
      @click="emit('save-now')"
    >
      <span class="doc-save-dot" aria-hidden="true"></span>
      <span>{{ statusText() }}</span>
    </button>

    <button
      v-if="mode !== 'read' && hasRestorableBaseline"
      type="button"
      class="btn doc-restore-btn"
      :title="locale === 'en-US' ? 'Restore pre-edit baseline from .ark/revisions' : '从历史快照恢复至本次编辑前的初始内容'"
      @click="emit('restore-baseline')"
    >
      {{ locale === 'en-US' ? 'Undo Session' : '恢复初始版' }}
    </button>
  </div>
</template>
