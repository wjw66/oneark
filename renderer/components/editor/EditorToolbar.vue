<script setup lang="ts">
import type { LocaleCode } from '../../../contracts';
import type { EditorFormatCommand } from '../../modules/editor/markdownCommands';

defineProps<{
  locale: LocaleCode;
  isMarkdown: boolean;
}>();

const emit = defineEmits<{
  format: [cmd: EditorFormatCommand];
  save: [];
}>();
</script>

<template>
  <div
    class="editor-fmt-toolbar"
    role="toolbar"
    :aria-label="locale === 'en-US' ? 'Formatting toolbar' : 'Markdown 写作格式栏'"
  >
    <template v-if="isMarkdown">
      <div class="editor-fmt-group">
        <button type="button" title="一级标题 (H1)" @mousedown.prevent @click="emit('format', 'h1')">H1</button>
        <button type="button" title="二级标题 (H2)" @mousedown.prevent @click="emit('format', 'h2')">H2</button>
        <button type="button" title="三级标题 (H3)" @mousedown.prevent @click="emit('format', 'h3')">H3</button>
      </div>
      <span class="editor-fmt-sep" aria-hidden="true"></span>
      <div class="editor-fmt-group">
        <button type="button" title="加粗 (⌘B / Ctrl+B)" @mousedown.prevent @click="emit('format', 'bold')"><b>B</b></button>
        <button type="button" title="斜体 (⌘I / Ctrl+I)" @mousedown.prevent @click="emit('format', 'italic')"><i>I</i></button>
        <button type="button" title="删除线 (⌘⇧S)" @mousedown.prevent @click="emit('format', 'strike')"><s>S</s></button>
        <button type="button" title="高亮标记 (==)" @mousedown.prevent @click="emit('format', 'highlight')">荧光</button>
        <button type="button" title="行内代码 (⌘E / Ctrl+E)" @mousedown.prevent @click="emit('format', 'code')">&lt;/&gt;</button>
      </div>
      <span class="editor-fmt-sep" aria-hidden="true"></span>
      <div class="editor-fmt-group">
        <button type="button" title="无序列表" @mousedown.prevent @click="emit('format', 'bullet')">• 列表</button>
        <button type="button" title="有序列表" @mousedown.prevent @click="emit('format', 'ordered')">1. 编号</button>
        <button type="button" title="任务复选框 (- [ ])" @mousedown.prevent @click="emit('format', 'task')">☑ 待办</button>
        <button type="button" title="引用块 (>)" @mousedown.prevent @click="emit('format', 'quote')">❝ 引用</button>
      </div>
      <span class="editor-fmt-sep" aria-hidden="true"></span>
      <div class="editor-fmt-group">
        <button type="button" title="插入库内双链 ([[)" @mousedown.prevent @click="emit('format', 'wikilink')">[[ 双链</button>
        <button type="button" title="插入超链接 (⌘K / Ctrl+K)" @mousedown.prevent @click="emit('format', 'link')">链接</button>
        <button type="button" title="代码块 (```)" @mousedown.prevent @click="emit('format', 'codeblock')">代码块</button>
        <button type="button" title="分割线 (---)" @mousedown.prevent @click="emit('format', 'hr')">—</button>
      </div>
    </template>
    <div class="editor-fmt-right">
      <span class="editor-fmt-hint">
        {{
          isMarkdown
            ? locale === 'en-US'
              ? 'Type [[ to link notes · Paste image to save in assets/'
              : '输入 [[ 关联笔记 · 直接粘贴截图自动存入同级 assets/'
            : locale === 'en-US'
              ? 'Plain text lossless mode · Auto-saves in 1.5s'
              : '纯文本无损直编模式 · 停顿 1.5 秒自动保存'
        }}
      </span>
      <button type="button" class="editor-save-btn" title="立即保存 (⌘S / Ctrl+S)" @click="emit('save')">
        {{ locale === 'en-US' ? 'Save ⌘S' : '保存 ⌘S' }}
      </button>
    </div>
  </div>
</template>
