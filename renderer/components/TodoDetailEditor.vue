<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type {
  LocaleCode,
  TodoDeferPreset,
  TodoPatch,
  TodoPriority,
  TodoSubtask,
  WorkbenchTodo,
} from '../../contracts';
import { t } from '../i18n';
import { ICON_PATHS } from '../icons';
import {
  type SubtaskDropTarget,
  captureSubtaskTops,
  hitTestSubtaskList,
  playSubtaskFlipAnimation,
} from '../modules/tasks/subtaskReorder';
import CalendarPopover from './CalendarPopover.vue';

type EditorPopover = 'priority' | 'schedule' | 'project' | 'parent' | 'reminder' | 'defer' | null;
const PRIORITIES: TodoPriority[] = ['P0', 'P1', 'P2', 'P3', 'P4'];

const props = defineProps<{
  task: WorkbenchTodo;
  allTodos: WorkbenchTodo[];
  allTags: Array<{ name: string; count: number }>;
  existingProjects: string[];
  vaultProjectSuggestions: string[];
  sampleDay: string;
  locale: LocaleCode;
  showCloseButton?: boolean;
}>();

const emit = defineEmits<{
  update: [taskId: string, patch: TodoPatch];
  toggle: [todo: WorkbenchTodo];
  defer: [taskId: string, preset: TodoDeferPreset];
  delete: [taskId: string];
  addSubtask: [taskId: string, title: string];
  attachSubtask: [parentTaskId: string, sourceTaskId: string];
  createParent: [sourceTaskId: string, parentTitle: string];
  promoteSubtask: [subtaskId: string];
  selectTask: [taskId: string];
  toggleSubtask: [subtaskId: string];
  deleteSubtask: [subtaskId: string];
  reorderSubtasks: [taskId: string, orderedSubtaskIds: string[]];
  close: [];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);

const openPop = ref<EditorPopover>(null);
const scheduleTab = ref<'due' | 'start'>('due');
const projectSearch = ref('');
const parentSearch = ref('');

const editTitle = ref('');
const editDesc = ref('');
const newTagInput = ref('');
const tagInputFocused = ref(false);
const newSubtaskInput = ref('');
const subtaskInputFocused = ref(false);
const customRemDate = ref('');
const customRemHour = ref('09');
const customRemMin = ref('00');

const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const minutes = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

function formatShortDate(ymd: string): string {
  if (!ymd) return '';
  if (ymd === props.sampleDay) return props.locale === 'en-US' ? 'Today' : '今天';
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${Number(m[1])}/${Number(m[2])}` : ymd;
}

function formatReminderShort(iso: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return ymd === props.sampleDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

const isOverdue = computed(
  () => props.task.status === 'active' && Boolean(props.task.dueDate) && props.task.dueDate < props.sampleDay,
);

const scheduleButtonLabel = computed(() => {
  const s = props.task.startDate;
  const d = props.task.dueDate;
  if (s && d && s !== d) {
    return `${formatShortDate(s)} → ${formatShortDate(d)}`;
  }
  if (d) {
    return (isOverdue.value ? tr('todos.overduePrefix') : '') + formatShortDate(d);
  }
  if (s) {
    return `${formatShortDate(s)} →`;
  }
  return tr('todos.scheduleLabel');
});

const subtaskStats = computed(() => {
  const subs = props.task.subtasks ?? [];
  return { done: subs.filter((s) => s.done).length, total: subs.length };
});

const suggestedTags = computed(() => {
  const used = new Set(props.task.tags.map((tg) => tg.toLowerCase()));
  const q = newTagInput.value.trim().toLowerCase();
  return props.allTags
    .filter((tg) => !used.has(tg.name.toLowerCase()) && (!q || tg.name.toLowerCase().includes(q)))
    .slice(0, 5);
});

const attachableActiveTodos = computed(() => {
  const curId = props.task.taskId;
  const q = newSubtaskInput.value.trim().toLowerCase();
  return props.allTodos.filter((item) => {
    if (item.taskId === curId || item.status !== 'active') return false;
    if (!q) return true;
    return item.title.toLowerCase().includes(q);
  });
});

const isSubtask = computed(() => Boolean(props.task.parentId));
const parentTodo = computed(() => {
  if (!props.task.parentId) return null;
  return props.allTodos.find((item) => item.taskId === props.task.parentId) ?? null;
});

const parentCandidateTodos = computed(() => {
  const curId = props.task.taskId;
  const curParentId = props.task.parentId || '';
  const q = parentSearch.value.trim().toLowerCase();
  return props.allTodos.filter((item) => {
    if (item.taskId === curId || item.taskId === curParentId || item.status === 'cancelled') return false;
    if (!q) return true;
    return item.title.toLowerCase().includes(q);
  });
});

const canCreateNewParent = computed(() => {
  const clean = parentSearch.value.trim();
  if (!clean) return false;
  const k = clean.toLowerCase();
  return !props.allTodos.some((item) => item.status !== 'cancelled' && item.title.toLowerCase() === k);
});

interface ProjectOption {
  name: string;
  fromVaultDir: boolean;
}

const projectOptions = computed<ProjectOption[]>(() => {
  const seen = new Set<string>();
  const out: ProjectOption[] = [];
  const q = projectSearch.value.trim().toLowerCase();

  for (const name of props.existingProjects) {
    const k = name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    if (!q || k.includes(q)) {
      out.push({ name, fromVaultDir: false });
    }
  }
  for (const name of props.vaultProjectSuggestions) {
    const k = name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    if (!q || k.includes(q)) {
      out.push({ name, fromVaultDir: true });
    }
  }
  return out;
});

const canCreateNewProject = computed(() => {
  const clean = projectSearch.value.trim();
  if (!clean) return false;
  const k = clean.toLowerCase();
  return !projectOptions.value.some((opt) => opt.name.toLowerCase() === k);
});

watch(
  () => props.task,
  (task) => {
    editTitle.value = task.title;
    editDesc.value = task.description;
    newTagInput.value = '';
    newSubtaskInput.value = '';
    if (task.reminderAt) {
      const ms = Date.parse(task.reminderAt);
      if (Number.isFinite(ms)) {
        const d = new Date(ms);
        const pad = (n: number) => String(n).padStart(2, '0');
        customRemDate.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        customRemHour.value = pad(d.getHours());
        customRemMin.value = pad(Math.floor(d.getMinutes() / 5) * 5);
        return;
      }
    }
    customRemDate.value = task.dueDate || props.sampleDay;
    customRemHour.value = '09';
    customRemMin.value = '00';
  },
  { immediate: true },
);

function togglePop(which: EditorPopover): void {
  if (openPop.value === which) {
    openPop.value = null;
    return;
  }
  if (which === 'project') projectSearch.value = '';
  if (which === 'parent') parentSearch.value = '';
  if (which === 'schedule') scheduleTab.value = 'due';
  openPop.value = which;
}

function attachToExistingParent(parentTaskId: string): void {
  emit('attachSubtask', parentTaskId, props.task.taskId);
  parentSearch.value = '';
  openPop.value = null;
}

function createAndAttachParent(): void {
  const title = parentSearch.value.trim();
  if (!title) return;
  emit('createParent', props.task.taskId, title);
  parentSearch.value = '';
  openPop.value = null;
}

function commitTitle(): void {
  const trimmed = editTitle.value.trim();
  if (!trimmed) {
    editTitle.value = props.task.title;
    return;
  }
  if (trimmed !== props.task.title) {
    emit('update', props.task.taskId, { title: trimmed });
  }
}

function commitDesc(): void {
  if (editDesc.value.trim() !== props.task.description) {
    emit('update', props.task.taskId, { description: editDesc.value.trim() });
  }
}

function setScheduleDate(ymd: string): void {
  if (scheduleTab.value === 'start') {
    if (ymd !== props.task.startDate) {
      emit('update', props.task.taskId, { startDate: ymd });
    }
  } else if (ymd !== props.task.dueDate) {
    emit('update', props.task.taskId, { dueDate: ymd });
  }
}

function pickProject(name: string): void {
  const clean = name.trim();
  if (clean !== props.task.projectName) {
    emit('update', props.task.taskId, { projectName: clean });
  }
  projectSearch.value = '';
  openPop.value = null;
}

function pickPriority(priority: TodoPriority): void {
  if (priority !== props.task.priority) {
    emit('update', props.task.taskId, { priority });
  }
  openPop.value = null;
}

function setReminderPreset(kind: '1m' | '15m' | '1h' | 'tom9' | 'clear'): void {
  if (kind === 'clear') {
    emit('update', props.task.taskId, { reminderAt: '' });
    openPop.value = null;
    return;
  }
  const now = new Date();
  let target: Date;
  if (kind === '1m') target = new Date(now.getTime() + 60_000);
  else if (kind === '15m') target = new Date(now.getTime() + 15 * 60_000);
  else if (kind === '1h') target = new Date(now.getTime() + 60 * 60_000);
  else target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  emit('update', props.task.taskId, { reminderAt: target.toISOString() });
  openPop.value = null;
}

function applyCustomReminder(): void {
  const datePart = customRemDate.value || props.sampleDay;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  if (!m) return;
  const target = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(customRemHour.value),
    Number(customRemMin.value),
    0,
    0,
  );
  emit('update', props.task.taskId, { reminderAt: target.toISOString() });
  openPop.value = null;
}

function applyDefer(preset: TodoDeferPreset): void {
  emit('defer', props.task.taskId, preset);
  openPop.value = null;
}

function addTagToSelected(rawTag?: string): void {
  const candidate = (rawTag ?? newTagInput.value).trim().replace(/^#+/, '').trim();
  if (!candidate) return;
  if (!props.task.tags.some((tg) => tg.toLowerCase() === candidate.toLowerCase())) {
    emit('update', props.task.taskId, { tags: [...props.task.tags, candidate] });
  }
  if (!rawTag) newTagInput.value = '';
}

function removeTagFromSelected(tagName: string): void {
  emit('update', props.task.taskId, {
    tags: props.task.tags.filter((tg) => tg.toLowerCase() !== tagName.toLowerCase()),
  });
}

function submitNewSubtask(): void {
  const title = newSubtaskInput.value.trim();
  if (!title) return;
  emit('addSubtask', props.task.taskId, title);
  newSubtaskInput.value = '';
}

function attachExistingTodo(sourceTaskId: string): void {
  emit('attachSubtask', props.task.taskId, sourceTaskId);
  newSubtaskInput.value = '';
  subtaskInputFocused.value = false;
}

interface SubtaskDragSession {
  subtaskId: string;
  sub: TodoSubtask;
  originLeft: number;
  originTop: number;
  originWidth: number;
  originHeight: number;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  active: boolean;
}

const subtasksListRef = ref<HTMLElement | null>(null);
const subDrag = ref<SubtaskDragSession | null>(null);
const subDropTarget = ref<SubtaskDropTarget | null>(null);
let suppressNextSubtaskClick = false;

const subFloatingStyle = computed(() => {
  const sess = subDrag.value;
  if (!sess) return undefined;
  const dx = Math.max(-14, Math.min(14, (sess.curX - sess.startX) * 0.18));
  const dy = sess.curY - sess.startY;
  return {
    left: `${sess.originLeft}px`,
    top: `${sess.originTop}px`,
    width: `${sess.originWidth}px`,
    minHeight: `${sess.originHeight}px`,
    transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1.018)`,
  };
});

function cleanupSubtaskDrag(): void {
  window.removeEventListener('pointermove', onSubtaskPointerMove);
  window.removeEventListener('pointerup', onSubtaskPointerUp);
  window.removeEventListener('pointercancel', onSubtaskPointerCancel);
  document.body.classList.remove('is-list-dragging');
  subDrag.value = null;
  subDropTarget.value = null;
}

function onSubtaskPointerMove(event: PointerEvent): void {
  const sess = subDrag.value;
  if (!sess) return;
  const dx = event.clientX - sess.startX;
  const dy = event.clientY - sess.startY;
  if (!sess.active) {
    if (Math.hypot(dx, dy) < 4) return;
    sess.active = true;
    suppressNextSubtaskClick = true;
    document.body.classList.add('is-list-dragging');
  }
  sess.curX = event.clientX;
  sess.curY = event.clientY;
  const probeY =
    sess.originHeight > 0 ? sess.originTop + sess.originHeight / 2 + dy : event.clientY;
  const currentIds = (props.task.subtasks ?? []).map((s) => s.subtaskId);
  subDropTarget.value = hitTestSubtaskList(
    subtasksListRef.value,
    '.subtask-row[data-subtask-id]',
    props.task.taskId,
    currentIds,
    sess.subtaskId,
    event.clientX,
    probeY,
  );
}

function onSubtaskPointerUp(): void {
  const sess = subDrag.value;
  const drop = subDropTarget.value;
  const wasActive = Boolean(sess?.active);
  const listEl = subtasksListRef.value;
  let prevTops: Map<string, number> | null = null;
  if (wasActive && sess && drop && drop.orderedIds.length > 1) {
    prevTops = captureSubtaskTops(listEl, '.subtask-row[data-subtask-id]');
    if (sess.originHeight > 0) {
      prevTops.set(sess.subtaskId, sess.originTop + (sess.curY - sess.startY));
    }
  }
  cleanupSubtaskDrag();
  if (wasActive) {
    window.setTimeout(() => {
      suppressNextSubtaskClick = false;
    }, 80);
    if (drop && drop.orderedIds.length > 1) {
      emit('reorderSubtasks', drop.parentTaskId, drop.orderedIds);
      if (prevTops) {
        const snapshotTops = prevTops;
        void nextTick(() => {
          playSubtaskFlipAnimation(subtasksListRef.value, '.subtask-row[data-subtask-id]', snapshotTops);
        });
      }
    }
  }
}

function onSubtaskPointerCancel(): void {
  cleanupSubtaskDrag();
  suppressNextSubtaskClick = false;
}

function onSubtaskPointerDown(event: PointerEvent, sub: TodoSubtask): void {
  if (event.button !== 0 || (props.task.subtasks?.length ?? 0) < 2) return;
  const targetEl = event.target as HTMLElement | null;
  if (targetEl?.closest('.check, .subtask-promote, .subtask-del')) return;
  const rowEl = (event.currentTarget as HTMLElement | null) ?? targetEl?.closest<HTMLElement>('.subtask-row');
  const rect = rowEl?.getBoundingClientRect();
  cleanupSubtaskDrag();
  subDrag.value = {
    subtaskId: sub.subtaskId,
    sub,
    originLeft: rect?.left ?? event.clientX - 20,
    originTop: rect?.top ?? event.clientY - 16,
    originWidth: rect && rect.width > 0 ? rect.width : 280,
    originHeight: rect && rect.height > 0 ? rect.height : 34,
    startX: event.clientX,
    startY: event.clientY,
    curX: event.clientX,
    curY: event.clientY,
    active: false,
  };
  window.addEventListener('pointermove', onSubtaskPointerMove);
  window.addEventListener('pointerup', onSubtaskPointerUp);
  window.addEventListener('pointercancel', onSubtaskPointerCancel);
}

function onSubtaskTitleClick(subtaskId: string): void {
  if (suppressNextSubtaskClick) return;
  emit('selectTask', subtaskId);
}

function onWindowClick(): void {
  if (openPop.value) openPop.value = null;
}

function onWindowKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (subDrag.value) {
      e.stopPropagation();
      cleanupSubtaskDrag();
      return;
    }
    if (openPop.value) {
      e.stopPropagation();
      openPop.value = null;
    }
  }
}

onMounted(() => {
  window.addEventListener('click', onWindowClick);
  window.addEventListener('keydown', onWindowKeydown);
});

onUnmounted(() => {
  cleanupSubtaskDrag();
  window.removeEventListener('click', onWindowClick);
  window.removeEventListener('keydown', onWindowKeydown);
});
</script>

<template>
  <div class="detail-editor-inner">
    <!-- 子待办归属父任务面包屑栏（点击直达父待办，或一键转为独立待办） -->
    <div v-if="isSubtask" class="detail-parent-bar">
      <div class="detail-parent-lead">
        <span class="detail-parent-tag">{{ tr('todos.subtaskOfLabel') }}</span>
        <button
          type="button"
          class="detail-parent-link"
          @click="task.parentId && emit('selectTask', task.parentId)"
        >
          {{ parentTodo?.title || task.parentTitle || tr('todos.parentLabel') }}
        </button>
      </div>
      <button
        type="button"
        class="link detail-parent-detach"
        @click="emit('promoteSubtask', task.taskId)"
      >
        {{ tr('todos.promoteSubtask') }} ↗
      </button>
    </div>

    <!-- 顶部：完成状态 + 标题 + 轻操作 -->
    <div class="tasks-detail-head">
      <button
        type="button"
        role="checkbox"
        :aria-checked="task.status === 'done'"
        class="check"
        :class="{ checked: task.status === 'done' }"
        @click="emit('toggle', task)"
      >
        <i v-if="task.status === 'done'" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
        </i>
      </button>

      <input
        v-model="editTitle"
        class="tasks-detail-title"
        :class="{ done: task.status === 'done' || task.status === 'cancelled' }"
        type="text"
        maxlength="120"
        @blur="commitTitle"
        @keydown.enter="($event.target as HTMLInputElement).blur()"
      />

      <div class="tasks-detail-actions">
        <button
          v-if="task.status !== 'cancelled'"
          type="button"
          class="link"
          @click="emit('update', task.taskId, { status: 'cancelled' })"
        >
          {{ tr('todos.cancelTask') }}
        </button>
        <button
          v-else
          type="button"
          class="link"
          @click="emit('update', task.taskId, { status: 'active' })"
        >
          {{ tr('todos.reopen') }}
        </button>
        <button
          type="button"
          class="tiny"
          :title="tr('todos.deleteTask')"
          @click="emit('delete', task.taskId)"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.trash" /></svg>
          </i>
        </button>
        <button
          type="button"
          class="tiny"
          :class="{ 'mobile-detail-close': !showCloseButton }"
          aria-label="Close"
          @click="emit('close')"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.x" /></svg>
          </i>
        </button>
      </div>
    </div>

    <!-- 一行干净的元信息触发胶囊（优先级 / 排期 / 项目 / 提醒 / 延后） -->
    <div class="tasks-meta-strip">
      <!-- 优先级（P0–P4） -->
      <div class="pop-anchor" @click.stop>
        <button
          type="button"
          class="meta-trigger prio-trigger"
          :class="`prio-${(task.priority || 'P2').toLowerCase()}`"
          @click="togglePop('priority')"
        >
          <span class="prio-dot" aria-hidden="true"></span>
          <span>{{ tr(`todos.priority${task.priority || 'P2'}`) }}</span>
        </button>
        <div v-if="openPop === 'priority'" class="prio-pop" role="menu" @click.stop>
          <button
            v-for="p in PRIORITIES"
            :key="p"
            type="button"
            class="prio-pop-opt"
            :class="[`prio-${p.toLowerCase()}`, { active: (task.priority || 'P2') === p }]"
            @click="pickPriority(p)"
          >
            <span class="prio-badge" :class="`prio-${p.toLowerCase()}`">{{ p }}</span>
            <span>{{ tr(`todos.priority${p}`).replace(/^P\d\s*/, '') }}</span>
          </button>
        </div>
      </div>

      <!-- 排期（支持可选开始日期 + 截止日期） -->
      <div class="pop-anchor" @click.stop>
        <button
          type="button"
          class="meta-trigger"
          :class="{ active: Boolean(task.dueDate || task.startDate), urgent: isOverdue }"
          @click="togglePop('schedule')"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.calendar" /></svg>
          </i>
          <span>{{ scheduleButtonLabel }}</span>
        </button>
        <div v-if="openPop === 'schedule'" class="sched-pop" role="dialog" @click.stop>
          <div class="sched-pop-tabs">
            <button
              type="button"
              class="sched-tab"
              :class="{ active: scheduleTab === 'start' }"
              @click="scheduleTab = 'start'"
            >
              <span>{{ tr('todos.startLabel') }}</span>
              <small>{{ task.startDate ? formatShortDate(task.startDate) : '—' }}</small>
            </button>
            <button
              type="button"
              class="sched-tab"
              :class="{ active: scheduleTab === 'due' }"
              @click="scheduleTab = 'due'"
            >
              <span>{{ tr('todos.dueLabel') }}</span>
              <small>{{ task.dueDate ? formatShortDate(task.dueDate) : '—' }}</small>
            </button>
          </div>
          <CalendarPopover
            :model-value="scheduleTab === 'start' ? task.startDate : task.dueDate"
            :locale="locale"
            :today-str="sampleDay"
            style="position: static; border: 0; box-shadow: none; padding: 6px 2px 2px; width: 244px"
            @update:model-value="setScheduleDate"
            @close="() => {}"
          />
        </div>
      </div>

      <!-- 所属项目（自由新建 + 已有项目 + 知识库项目目录建议） -->
      <div class="pop-anchor" @click.stop>
        <button
          type="button"
          class="meta-trigger"
          :class="{ active: Boolean(task.projectName) }"
          @click="togglePop('project')"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.project" /></svg>
          </i>
          <span>{{ task.projectName || tr('todos.projectLabel') }}</span>
        </button>
        <div v-if="openPop === 'project'" class="proj-pop" role="dialog" @click.stop>
          <input
            v-model="projectSearch"
            class="proj-pop-input"
            type="text"
            maxlength="48"
            :placeholder="tr('todos.projectPlaceholder')"
            @keydown.enter.prevent="projectSearch.trim() && pickProject(projectSearch)"
          />
          <div class="attach-list">
            <button
              v-if="canCreateNewProject"
              type="button"
              class="attach-opt proj-create-opt"
              @click="pickProject(projectSearch)"
            >
              <span>+ {{ projectSearch.trim() }}</span>
              <small>{{ locale === 'en-US' ? 'Create' : '新建' }}</small>
            </button>
            <button
              v-for="opt in projectOptions"
              :key="opt.name"
              type="button"
              class="attach-opt"
              :class="{ active: opt.name.toLowerCase() === task.projectName.toLowerCase() }"
              @click="pickProject(opt.name)"
            >
              <span class="attach-opt-title">{{ opt.name }}</span>
              <small v-if="opt.fromVaultDir" class="proj-dir-badge">{{ tr('todos.projectDirBadge') }}</small>
            </button>
          </div>
          <div v-if="task.projectName" class="rem-pop-foot">
            <button type="button" class="link" @click="pickProject('')">
              {{ tr('todos.projectClear') }}
            </button>
          </div>
        </div>
      </div>

      <!-- 父待办（将当前待办归入已有父待办或新建父待办之下） -->
      <div v-if="task.status !== 'cancelled'" class="pop-anchor" @click.stop>
        <button
          type="button"
          class="meta-trigger"
          @click="togglePop('parent')"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18V9a2 2 0 0 1 2-2h9 M14 3l4 4-4 4" /></svg>
          </i>
          <span>{{ isSubtask ? tr('todos.changeParentLabel') : tr('todos.parentLabel') }}</span>
        </button>
        <div v-if="openPop === 'parent'" class="proj-pop parent-pop" role="dialog" @click.stop>
          <input
            v-model="parentSearch"
            class="proj-pop-input"
            type="text"
            maxlength="80"
            :placeholder="tr('todos.parentPlaceholder')"
            @keydown.enter.prevent="canCreateNewParent && createAndAttachParent()"
          />
          <p v-if="task.subtasks.length" class="parent-pop-note">
            {{ tr('todos.parentCarrySubtasks', { n: task.subtasks.length }) }}
          </p>
          <div class="attach-list">
            <button
              v-if="canCreateNewParent"
              type="button"
              class="attach-opt proj-create-opt"
              @click="createAndAttachParent"
            >
              <span>+ {{ tr('todos.parentCreateOption', { title: parentSearch.trim() }) }}</span>
            </button>
            <button
              v-for="cand in parentCandidateTodos"
              :key="cand.taskId"
              type="button"
              class="attach-opt"
              @click="attachToExistingParent(cand.taskId)"
            >
              <span class="attach-opt-title">{{ cand.title }}</span>
              <small v-if="cand.dueDate">{{ formatShortDate(cand.dueDate) }}</small>
            </button>
            <p v-if="!parentCandidateTodos.length && !canCreateNewParent" class="parent-pop-empty">
              {{ tr('todos.parentEmpty') }}
            </p>
          </div>
        </div>
      </div>

      <!-- 定时提醒 -->
      <div class="pop-anchor" @click.stop>
        <button
          type="button"
          class="meta-trigger"
          :class="{ active: Boolean(task.reminderAt) }"
          @click="togglePop('reminder')"
        >
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.bell" /></svg>
          </i>
          <span>
            {{ task.reminderAt ? formatReminderShort(task.reminderAt) : tr('todos.reminderLabel') }}
          </span>
          <em
            v-if="task.reminderAt && task.reminderNotifiedFor === task.reminderAt"
            class="tasks-notified-dot"
            :title="tr('todos.reminderNotified')"
          >✓</em>
        </button>

        <div v-if="openPop === 'reminder'" class="rem-pop" role="dialog">
          <div class="rem-pop-presets">
            <button type="button" class="cal-preset" @click="setReminderPreset('1m')">{{ tr('todos.reminderPreset1m') }}</button>
            <button type="button" class="cal-preset" @click="setReminderPreset('15m')">{{ tr('todos.reminderPreset15m') }}</button>
            <button type="button" class="cal-preset" @click="setReminderPreset('1h')">{{ tr('todos.reminderPreset1h') }}</button>
            <button type="button" class="cal-preset" @click="setReminderPreset('tom9')">{{ tr('todos.reminderPresetTom9') }}</button>
          </div>

          <div class="rem-pop-custom">
            <small>{{ locale === 'en-US' ? 'Custom time' : '自定义时间' }}</small>
            <div class="rem-time-row">
              <select v-model="customRemHour" class="rem-select" aria-label="Hour">
                <option v-for="h in hours" :key="h" :value="h">{{ h }}</option>
              </select>
              <span>:</span>
              <select v-model="customRemMin" class="rem-select" aria-label="Minute">
                <option v-for="m in minutes" :key="m" :value="m">{{ m }}</option>
              </select>
              <button type="button" class="btn primary rem-apply" @click="applyCustomReminder">
                {{ tr('btn.confirm') }}
              </button>
            </div>
          </div>

          <div v-if="task.reminderAt" class="rem-pop-foot">
            <button type="button" class="link" @click="setReminderPreset('clear')">
              {{ tr('todos.reminderClear') }}
            </button>
          </div>
        </div>
      </div>

      <!-- 快捷延期 -->
      <div v-if="task.status === 'active'" class="pop-anchor" @click.stop>
        <button type="button" class="meta-trigger" @click="togglePop('defer')">
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.clock" /></svg>
          </i>
          <span>{{ tr('todos.deferLabel') }}</span>
        </button>
        <div v-if="openPop === 'defer'" class="defer-pop" role="menu">
          <button type="button" class="defer-opt" @click="applyDefer('15m')">{{ tr('todos.defer15m') }}</button>
          <button type="button" class="defer-opt" @click="applyDefer('1h')">{{ tr('todos.defer1h') }}</button>
          <button type="button" class="defer-opt" @click="applyDefer('tomorrow')">{{ tr('todos.deferTomorrow') }}</button>
          <button type="button" class="defer-opt" @click="applyDefer('next_week')">{{ tr('todos.deferNextWeek') }}</button>
        </div>
      </div>
    </div>

    <!-- 备注 -->
    <textarea
      v-model="editDesc"
      class="tasks-notes-input"
      rows="3"
      maxlength="1000"
      :placeholder="tr('todos.notesPlaceholder')"
      @blur="commitDesc"
    ></textarea>

    <!-- 自由标签 -->
    <div class="tasks-detail-section">
      <div class="tasks-tag-inline">
        <span v-for="tg in task.tags" :key="tg" class="tag-chip active">
          #{{ tg }}
          <button type="button" class="tag-x" aria-label="Remove tag" @click="removeTagFromSelected(tg)">×</button>
        </span>
        <input
          v-model="newTagInput"
          class="tag-inline-input"
          type="text"
          maxlength="24"
          :placeholder="locale === 'en-US' ? '+ Add tag…' : '+ 添加标签…'"
          @focus="tagInputFocused = true"
          @blur="tagInputFocused = false"
          @keydown.enter.prevent="addTagToSelected()"
        />
      </div>
      <div v-if="tagInputFocused && suggestedTags.length" class="tasks-tag-suggest">
        <button
          v-for="s in suggestedTags"
          :key="s.name"
          type="button"
          class="chip-btn"
          @mousedown.prevent="addTagToSelected(s.name)"
        >+ #{{ s.name }}</button>
      </div>
    </div>

    <!-- 子任务清单（仅顶层父待办展示，保持清晰 2 级结构；点击任意子任务标题直达编辑其标签与备注） -->
    <div v-if="!isSubtask" class="tasks-detail-section">
      <div class="tasks-sub-head">
        <span>{{ tr('todos.subtasksLabel') }}</span>
        <small v-if="subtaskStats.total">{{ subtaskStats.done }}/{{ subtaskStats.total }}</small>
      </div>
      <div
        v-if="task.subtasks.length"
        ref="subtasksListRef"
        class="subtasks-list"
        :class="{ 'is-sorting': Boolean(subDrag?.active) }"
      >
        <div
          v-for="sub in task.subtasks"
          :key="sub.subtaskId"
          class="subtask-row"
          :data-subtask-id="sub.subtaskId"
          :class="{
            done: sub.done,
            dragging: subDrag?.active && subDrag.subtaskId === sub.subtaskId,
            'drop-before':
              subDropTarget?.targetSubtaskId === sub.subtaskId && subDropTarget.position === 'before',
            'drop-after':
              subDropTarget?.targetSubtaskId === sub.subtaskId && subDropTarget.position === 'after',
          }"
          @pointerdown="onSubtaskPointerDown($event, sub)"
        >
          <span
            v-if="subDropTarget?.targetSubtaskId === sub.subtaskId"
            class="subtask-drop-line"
            :class="subDropTarget.position === 'before' ? 'is-before' : 'is-after'"
            aria-hidden="true"
          ></span>
          <span
            v-if="task.subtasks.length > 1"
            class="subtask-drag-grip"
            :title="tr('todos.dragReorderSubtaskHint')"
            aria-hidden="true"
          >⋮⋮</span>
          <button
            type="button"
            role="checkbox"
            :aria-checked="sub.done"
            class="check small"
            @click="emit('toggleSubtask', sub.subtaskId)"
          >
            <i v-if="sub.done" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
            </i>
          </button>
          <button
            type="button"
            class="subtask-title-btn"
            :title="tr('todos.clickSubtaskToEdit')"
            @click="onSubtaskTitleClick(sub.subtaskId)"
          >
            <span class="subtask-title">{{ sub.title }}</span>
            <span v-if="sub.description || sub.tags?.length || sub.dueDate" class="subtask-inline-meta">
              <em v-if="sub.dueDate" class="subtask-meta-chip">{{ formatShortDate(sub.dueDate) }}</em>
              <em v-for="tg in (sub.tags ?? []).slice(0, 2)" :key="tg" class="subtask-meta-tag">#{{ tg }}</em>
              <em v-if="sub.description" class="subtask-meta-note" :title="sub.description">≡</em>
            </span>
          </button>
          <button
            type="button"
            class="subtask-promote"
            :title="tr('todos.promoteSubtask')"
            :aria-label="tr('todos.promoteSubtask')"
            @click="emit('promoteSubtask', sub.subtaskId)"
          >↗</button>
          <button
            type="button"
            class="subtask-del"
            aria-label="Delete subtask"
            @click="emit('deleteSubtask', sub.subtaskId)"
          >×</button>
        </div>
      </div>
      <div class="subtask-combo">
        <form class="subtask-add" @submit.prevent="submitNewSubtask">
          <input
            v-model="newSubtaskInput"
            type="text"
            maxlength="120"
            :placeholder="
              locale === 'en-US'
                ? 'Add subtask or pick an existing active task…'
                : '输入新建子任务，或点选已有未完成待办…'
            "
            @focus="subtaskInputFocused = true"
            @click="subtaskInputFocused = true"
            @blur="subtaskInputFocused = false"
          />
          <button v-if="newSubtaskInput.trim()" type="submit" class="btn">+</button>
        </form>

        <div
          v-if="subtaskInputFocused && attachableActiveTodos.length"
          class="subtask-suggest-pop"
          role="listbox"
        >
          <div class="subtask-suggest-label">
            {{ locale === 'en-US' ? 'Select existing active task' : '选择已有未完成待办' }}
          </div>
          <div class="attach-list">
            <button
              v-for="cand in attachableActiveTodos"
              :key="cand.taskId"
              type="button"
              class="attach-opt"
              @mousedown.prevent="attachExistingTodo(cand.taskId)"
            >
              <span class="attach-opt-title">{{ cand.title }}</span>
              <small v-if="cand.dueDate">{{ formatShortDate(cand.dueDate) }}</small>
            </button>
          </div>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="subDrag?.active"
        class="subtask-floating-card"
        :class="{ done: subDrag.sub.done }"
        :style="subFloatingStyle"
        aria-hidden="true"
      >
        <span class="subtask-drag-grip">⋮⋮</span>
        <span class="check small" :class="{ checked: subDrag.sub.done }">
          <i v-if="subDrag.sub.done">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
          </i>
        </span>
        <span class="subtask-floating-body">
          <span class="subtask-title">{{ subDrag.sub.title }}</span>
          <span v-if="subDrag.sub.description || subDrag.sub.tags?.length || subDrag.sub.dueDate" class="subtask-inline-meta">
            <em v-if="subDrag.sub.dueDate" class="subtask-meta-chip">{{ formatShortDate(subDrag.sub.dueDate) }}</em>
            <em v-for="tg in (subDrag.sub.tags ?? []).slice(0, 2)" :key="tg" class="subtask-meta-tag">#{{ tg }}</em>
            <em v-if="subDrag.sub.description" class="subtask-meta-note">≡</em>
          </span>
        </span>
      </div>
    </Teleport>
  </div>
</template>
