<script setup lang="ts">
import type { DocConflictPayload, LocaleCode } from '../../../contracts';

defineProps<{
  conflict: DocConflictPayload;
  locale: LocaleCode;
}>();

const emit = defineEmits<{
  'accept-external': [];
  'save-copy': [];
  'force-overwrite': [];
}>();
</script>

<template>
  <div class="editor-conflict-bar" role="alert">
    <div class="editor-conflict-text">
      <strong>
        {{
          locale === 'en-US'
            ? 'External Modification Detected'
            : '检测到磁盘原件已被外部修改（可能来自 Agent 或外部编辑器）'
        }}
      </strong>
      <span>
        {{
          locale === 'en-US'
            ? 'Auto-save paused to protect external changes. Choose how to proceed:'
            : '已暂停自动保存以防静默覆盖，请选择处理方式：'
        }}
      </span>
    </div>
    <div class="editor-conflict-actions">
      <button type="button" class="btn" @click="emit('accept-external')">
        {{ locale === 'en-US' ? 'Load External' : '加载外部新内容' }}
      </button>
      <button type="button" class="btn primary" @click="emit('save-copy')">
        {{ locale === 'en-US' ? 'Save Draft as Copy' : '另存草稿为副本' }}
      </button>
      <button type="button" class="btn danger-outline" @click="emit('force-overwrite')">
        {{ locale === 'en-US' ? 'Backup & Overwrite' : '备份外部版并覆盖' }}
      </button>
    </div>
  </div>
</template>
