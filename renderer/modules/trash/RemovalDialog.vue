<script setup lang="ts">
import { computed, ref, nextTick } from 'vue';
import type { WorkbenchDoc, RemovalPreview } from '../../../contracts';
import { dirtyDocuments } from './useTrash';

const props = defineProps<{ en: boolean; readOnly: boolean; refresh: () => Promise<void>;
  notify: (text: string, options?: { tone?: 'error'; actionLabel?: string; onAction?: () => void; duration?: number }) => void }>();
const emit = defineEmits<{ removed: [doc: WorkbenchDoc] }>();
const text = (zh: string, en: string) => props.en ? en : zh;
const dialog = ref<HTMLDialogElement>();
const menuButton = ref<HTMLButtonElement>();
const position = ref<{ left: string; top: string }>();
const target = ref<WorkbenchDoc>();
const preview = ref<RemovalPreview>({});
const mode = ref<'local' | 'platform'>('platform');
const pending = ref(false);
const problem = ref('');
const conflict = ref('');
const blocked = computed(() => props.readOnly || Boolean(target.value && dirtyDocuments.has(target.value.assetId)));

async function menu(event: MouseEvent, doc: WorkbenchDoc) {
  if (pending.value) return;
  target.value = doc;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const rightClick = event.type === 'contextmenu';
  position.value = {
    left: Math.max(8, Math.min(innerWidth - 148, rightClick ? event.clientX : rect.right - 140)) + 'px',
    top: Math.max(8, Math.min(innerHeight - 60, rightClick ? event.clientY : rect.bottom + 4)) + 'px',
  };
  await nextTick();
  menuButton.value?.focus();
}

async function ask() {
  position.value = undefined;
  const doc = target.value;
  if (!doc || !window.oneark) return;
  mode.value = 'platform';
  conflict.value = problem.value = '';
  preview.value = {};
  dialog.value?.showModal();
  const workspaceDialog = dialog.value;
  try {
    const response = await window.oneark.docs.previewRemoval(doc.assetId);
    if (workspaceDialog === dialog.value && target.value === doc) {
      preview.value = response.data ?? { reason: response.errorMsg };
    }
  } catch {
    preview.value = { reason: text('无法核对原件。', 'Cannot verify file.') };
  }
}

async function remove() {
  const doc = target.value;
  if (!doc || !window.oneark || pending.value || blocked.value || dirtyDocuments.has(doc.assetId)) return;
  pending.value = true;
  const local = mode.value === 'local';
  try {
    const result = await window.oneark.docs.trash(doc.assetId, mode.value, preview.value.token);
    if (!result.isSuccess) {
      problem.value = '';
      mode.value = 'platform';
      preview.value = { reason: result.errorMsg };
      return;
    }
    if (!dialog.value) return;
    dialog.value.close();
    emit('removed', doc);
    await props.refresh();
    if (local) props.notify(text('请先从系统废纸篓还原文件，再到 OneArk 回收站恢复。', 'Restore the file from system Trash first, then restore it in OneArk.'), { duration: 6500 });
    else props.notify(text('已移至回收站 · ', 'Moved to Trash · ') + doc.title, {
      duration: 5000, actionLabel: text('撤销', 'Undo'), onAction: () => { if (dialog.value) void restore(doc.assetId); },
    });
  } catch (error) {
    props.notify(String(error), { tone: 'error' });
  } finally {
    pending.value = false;
  }
}

async function restore(id: string, choose = false) {
  if (pending.value || props.readOnly || !window.oneark) return;
  pending.value = true;
  try {
    const response = await window.oneark.docs.restore(id, choose);
    if (!response.isSuccess) {
      conflict.value = id;
      problem.value = response.errorMsg;
      if (!dialog.value?.open) dialog.value?.showModal();
      return;
    }
    if (!response.data) return;
    dialog.value?.close();
    await props.refresh();
    props.notify(text('已恢复到 OneArk', 'Restored to OneArk'));
  } catch (error) {
    props.notify(String(error), { tone: 'error' });
  } finally {
    pending.value = false;
  }
}

defineExpose({ menu, restore });
</script>

<template>
  <div v-if="position" class="removal-shield" @pointerdown.self="position = undefined"
    @contextmenu.prevent="position = undefined" @keydown.esc.stop="position = undefined">
    <button ref="menuButton" class="remove-action" :style="position" @click="ask" @blur="position = undefined">
      {{ text('删除…', 'Delete…') }}
    </button>
  </div>
  <dialog ref="dialog" id="document-removal" aria-labelledby="removal-title" @keydown.stop @cancel="pending && $event.preventDefault()">
    <template v-if="conflict">
      <h2 id="removal-title">{{ text('核对原文件', 'Verify original file') }}</h2>
      <p>{{ problem }}</p>
    </template>
    <template v-else-if="target">
      <h2 id="removal-title">{{ target.isInbox ? text('删除随手记', 'Delete capture') : text('删除文档', 'Delete document') }}</h2>
      <p><b>{{ target.title }}</b><small v-if="mode === 'local' || !target.isInbox">{{ target.relPath }}</small></p>
      <label :class="{ chosen: mode === 'platform' }">
        <input v-model="mode" type="radio" value="platform" :disabled="pending" />
        <span>{{ text('仅从 OneArk 删除', 'Remove from OneArk only') }}
          <small>{{ text('保留本地文件，可在 OneArk 回收站恢复。', 'Keep the file. Restore it from OneArk Trash.') }}</small>
        </span>
      </label>
      <label :class="{ chosen: mode === 'local' }">
        <input v-model="mode" type="radio" value="local" :disabled="blocked || !preview.token || pending" />
        <span>{{ text('同时删除本地文件', 'Also remove the local file') }}
          <small>{{ preview.reason || text('将库内文件移入系统废纸篓，恢复时需先还原文件。', 'Move the vault file to system Trash. Restore the file there first.') }}</small>
        </span>
      </label>
      <p v-if="blocked || problem" role="alert">{{ problem || (readOnly ? text('知识库为只读。', 'Read-only workspace.') : text('请先保存编辑内容。', 'Save your changes first.')) }}</p>
    </template>
    <div class="foot">
      <button class="btn" autofocus :disabled="pending" @click="dialog?.close()">{{ text('取消', 'Cancel') }}</button>
      <button v-if="conflict" class="btn primary" :disabled="pending" @click="restore(conflict, true)">{{ text('重新选择原件', 'Locate original') }}</button>
      <button v-else class="btn primary" :class="{ destructive: mode === 'local' }" :disabled="pending || blocked" @click="remove">
        {{ mode === 'local' ? text('移入系统废纸篓', 'Move to system Trash') : text('确认删除', 'Remove') }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
.removal-shield { position: fixed; inset: 0; z-index: 10020; -webkit-app-region: no-drag; }
.remove-action { position: fixed; width: 140px; padding: 12px 18px; justify-content: flex-start; color: #a13d32; background: var(--paper); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 6px 28px #142d2522; }
.remove-action:hover { background: #fff2ec; }
dialog { max-width: min(440px, 94vw); }
dialog::backdrop { background: #182d2633; }
dialog p { line-height: 1.5; }
small { display: block; color: var(--muted); margin-top: 4px; overflow-wrap: anywhere; }
label { display: flex; gap: 9px; align-items: baseline; padding: 13px; border-radius: 10px; border: 1px solid var(--line); margin-top: 9px; cursor: pointer; }
input { accent-color: var(--pine); }
.chosen { background: var(--wash); border-color: var(--pine); }
.btn.primary.destructive { background: #a13d32; color: white; }
</style>
