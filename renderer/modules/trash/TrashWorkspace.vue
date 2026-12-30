<script setup lang="ts">
import { computed, ref } from 'vue';
import type { LocaleCode, RemovedDocument, WorkbenchTodo } from '../../../contracts';
import { t } from '../../i18n';
import { useTrash } from './useTrash';

const props = defineProps<{ locale: LocaleCode; deletedTodos: WorkbenchTodo[]; tasksFirst: boolean; readOnly: boolean }>();
const emit = defineEmits<{ restore: [id: string]; purge: [id: string]; emptyTrash: []; refresh: [] }>();
const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);
const label = (zh: string, en: string) => props.locale === 'en-US' ? en : zh;
const selected = ref(props.tasksFirst ? 'tasks' : 'all');
const { rows, restore } = useTrash();
const removed = computed(() => rows.value.filter(row => !row.cleared));
const tabs = computed(() => [
  { code: 'all', label: label('全部', 'All'), count: removed.value.length + props.deletedTodos.length },
  { code: 'docs', label: label('文档', 'Documents'), count: removed.value.filter(row => !row.isInbox).length },
  { code: 'inbox', label: label('随手记', 'Captures'), count: removed.value.filter(row => row.isInbox).length },
  { code: 'tasks', label: label('待办', 'Tasks'), count: props.deletedTodos.length },
]);
const documents = computed(() => removed.value.filter(row => selected.value === 'all' ||
  selected.value === (row.isInbox ? 'inbox' : 'docs')));
const showTasks = computed(() => ['all','tasks'].includes(selected.value) && props.deletedTodos.length > 0);
const confirm = ref<HTMLDialogElement>();
const clearing = ref<string[]>([]);
const busy = ref(false);
const error = ref('');
function askClear(items: RemovedDocument[]) {
  error.value = '';
  clearing.value = items.map(row => row.assetId);
  confirm.value?.showModal();
}
async function clear() {
  if (busy.value || !window.oneark || props.readOnly) return;
  busy.value = true;
  try {
    const response = await window.oneark.docs.clearTrash([...clearing.value]);
    if (!response.isSuccess) { error.value = response.errorMsg; return; }
    confirm.value?.close();
    emit('refresh');
  } catch (issue) {
    error.value = String(issue);
  } finally {
    busy.value = false;
  }
}
function formatDeletedAt(iso?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

</script>

<template>
  <section class="recycle">
    <div class="head"><slot /><h1>{{ label('回收站', 'Trash') }}</h1></div>
    <div class="tabs">
      <button v-for="tab in tabs" :key="tab.code" :class="{ active: selected === tab.code }"
        :aria-pressed="selected === tab.code" @click="selected = tab.code">
        {{ tab.label }}<span class="tab-count">{{ tab.count }}</span>
      </button>
    </div>
    <div v-if="documents.length" class="card tasks-trash-card">
      <div class="tasks-trash-head">
        <small>{{ label('手动清空前一直保留', 'Kept until you clear these items') }}</small>
        <button class="link danger-link" :disabled="readOnly" @click="askClear(documents)">
          {{ label('清空', 'Clear ') }}{{ selected === 'all' ? label('文档与随手记', 'documents and captures') : tabs.find(t => t.code === selected)?.label }}
        </button>
      </div>
      <div class="tasks-trash-list">
        <div v-for="row in documents" :key="row.assetId" class="tasks-trash-row">
          <div class="tasks-trash-main">
            <div class="tasks-trash-title-line">
              <b>{{ row.title }}</b>
              <span class="tasks-trash-parent-badge">{{ row.isInbox ? label('随手记','Capture') : label('文档','Document') }}</span>
            </div>
            <small v-if="!row.isInbox" :title="row.relPath">{{ row.relPath }}</small>
            <small>{{ formatDeletedAt(row.removedAt) }} · {{ row.local ? label('请先从系统废纸篓还原原件','Restore from system Trash first') : label('仅从 OneArk 移除','Removed from OneArk only') }}</small>
          </div>
          <div class="tasks-trash-actions">
            <button class="btn" :disabled="readOnly" @click="restore(row.assetId)">{{ label('恢复','Restore') }}</button>
            <button class="link" :disabled="readOnly" @click="askClear([row])">{{ label('清除记录','Clear record') }}</button>
          </div>
        </div>
      </div>
    </div>
    <div v-if="showTasks" class="card tasks-trash-card">
      <div class="tasks-trash-head">
        <h3>{{ tr('todos.trashTitle') }}</h3>
        <button class="link danger-link" :disabled="readOnly" @click="emit('emptyTrash')">{{ label('清空待办','Clear tasks') }}</button>
      </div>
      <div v-if="deletedTodos.length" class="tasks-trash-list">
        <div v-for="item in deletedTodos" :key="item.taskId" class="tasks-trash-row">
          <div class="tasks-trash-main">
            <div class="tasks-trash-title-line">
              <b>{{ item.title }}</b>
              <span v-if="item.parentTitle" class="tasks-trash-parent-badge">
                {{ tr('todos.trashFromParent', { parent: item.parentTitle }) }}
              </span>
              <span v-if="item.subtasks.length" class="tasks-trash-sub-badge">
                {{ tr('todos.trashSubCount', { n: item.subtasks.length }) }}
              </span>
              <span v-if="item.projectName" class="tasks-row-proj">{{ item.projectName }}</span>
            </div>
            <div v-if="item.subtasks.length" class="tasks-trash-sub-preview">
              {{ item.subtasks.slice(0, 3).map((s) => s.title).join(' · ') }}
              <template v-if="item.subtasks.length > 3">
                {{ tr('todos.trashSubMore', { n: item.subtasks.length - 3 }) }}
              </template>
            </div>
            <small class="tasks-trash-meta">
              {{ tr('todos.trashDeletedAt', { time: formatDeletedAt(item.deletedAt) }) }}
            </small>
          </div>
          <div class="tasks-trash-actions">
            <button type="button" :disabled="readOnly" class="btn primary" @click="emit('restore', item.taskId)">
              {{ tr('todos.restoreBtn') }}
            </button>
            <button type="button" :disabled="readOnly" class="link danger-link" @click="emit('purge', item.taskId)">
              {{ tr('todos.purgeBtn') }}
            </button>
          </div>
        </div>
      </div>
    </div>
    <p v-if="!documents.length && !showTasks" class="empty">{{ label('这里还没有已删除的内容。','Nothing in Trash here.') }}</p>
    <dialog ref="confirm" aria-labelledby="clear-title" @keydown.stop @cancel="busy && $event.preventDefault()">
      <h2 id="clear-title">{{ label('确认清除记录？', 'Clear records?') }} ({{ clearing.length }})</h2>
      <ul><li v-for="row in documents.filter(item => clearing.includes(item.assetId)).slice(0, 5)" :key="row.assetId">{{ row.title }}</li></ul>
      <p>{{ label('清除后，记录将从回收站消失。本地文件、系统废纸篓和待办不受影响。仍在库内的文件可在设置的「数据与恢复」中重新收录。', 'Local files, system Trash and tasks are unchanged. You can reinclude existing files in Data settings.') }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="foot">
        <button class="btn" autofocus :disabled="busy" @click="confirm?.close()">{{ label('取消', 'Cancel') }}</button>
        <button class="btn" :disabled="busy" @click="clear">{{ label('确认清除', 'Clear records') }}</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.recycle { max-width: 1020px; margin: 0 auto; }
.recycle .head { justify-content: flex-start; }
.recycle li { overflow-wrap: anywhere; }
.recycle .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 16px 0; }
.recycle .tabs button { padding: 7px 12px; border-radius: 8px; }
.recycle .tabs .active { background: var(--pale); color: var(--pine); font-weight: 600; }
.tasks-trash-card { margin-bottom: 16px; }
.tasks-trash-main { overflow-wrap: anywhere; }
small { color: var(--muted); }
dialog::backdrop { background: #182d2633; }
@media (max-width: 600px) {
  :global(main:has(.recycle)) { transition: none; }
  :global(main:has(.recycle) .footnote) { overflow-wrap: anywhere; }
  .tasks-trash-row { align-items: flex-start; flex-direction: column; }
  .recycle .tabs button { padding: 5px; gap: 4px; }
}
</style>
