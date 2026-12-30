<script setup lang="ts">
import { findTask } from '../modules/tasks/selectors';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type {
  LocaleCode,
  NotificationStatusPayload,
  TodoCreateInput,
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
import TasksTimeline from './TasksTimeline.vue';
import TodoDetailEditor from './TodoDetailEditor.vue';

type ViewTab = 'all' | 'active' | 'done' | 'cancelled' | 'trash';
type TodoTimeRange = 'all' | '3d' | '7d' | '30d';
type TasksViewMode = 'list' | 'timeline';

const props = defineProps<{
  todos: WorkbenchTodo[];
  deletedTodos: WorkbenchTodo[];
  projectSuggestions: string[];
  selectedTaskId: string | null;
  sampleDay: string;
  locale: LocaleCode;
  notificationStatus: NotificationStatusPayload | null;
}>();

const emit = defineEmits<{
  select: [taskId: string | null];
  create: [input: TodoCreateInput];
  update: [taskId: string, patch: TodoPatch];
  toggle: [taskId: string];
  defer: [taskId: string, preset: TodoDeferPreset];
  delete: [taskId: string];
  openTrash: [];
  addSubtask: [taskId: string, title: string];
  attachSubtask: [parentTaskId: string, sourceTaskId: string];
  createParent: [sourceTaskId: string, parentTitle: string];
  promoteSubtask: [subtaskId: string];
  toggleSubtask: [subtaskId: string];
  deleteSubtask: [subtaskId: string];
  reorderSubtasks: [taskId: string, orderedSubtaskIds: string[]];
  openNewTaskModal: [];
  testNotification: [];
  openNotificationSettings: [];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);

const viewMode = ref<TasksViewMode>(
  (() => {
    try {
      return localStorage.getItem('oneark.tasksViewMode') === 'timeline' ? 'timeline' : 'list';
    } catch {
      return 'list';
    }
  })(),
);

function setViewMode(mode: TasksViewMode): void {
  viewMode.value = mode;
  try {
    localStorage.setItem('oneark.tasksViewMode', mode);
  } catch {
    // Ignore storage error.
  }
}

// 方案 A：默认选中「全部」，时间窗默认「近 7 天」
// 不变量：未完成（active）始终全量可见绝不遗漏；已完成/已取消按所选时间窗收敛防膨胀
const activeTab = ref<ViewTab>('all');
const activeTimeRange = ref<TodoTimeRange>('7d');
const activeProject = ref<string>(''); // '' = all, '__ungrouped__' = ungrouped, or project name
const activePriority = ref<'' | TodoPriority>('');
const activeTag = ref('');
const quickDateOpen = ref(false);
const quickPriorityOpen = ref(false);
const PRIORITIES: TodoPriority[] = ['P0', 'P1', 'P2', 'P3', 'P4'];
const PRIORITY_RANK: Record<TodoPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };
// 默认全部展开，仅记录用户手动折叠的 taskId
const collapsedSubtasks = ref<Record<string, boolean>>({});
const mobileDetailOpen = ref(false);
const quickInputRef = ref<HTMLInputElement | null>(null);
const quickErrorShake = ref(false);

// 清单模式 Pointer Events 拖拽挂靠为子待办（零闪烁、整行可拖、整组命中）
interface PointerDragSession {
  taskId: string;
  title: string;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  active: boolean;
}

const listStreamRef = ref<HTMLElement | null>(null);
const pointerDrag = ref<PointerDragSession | null>(null);
const draggingTaskId = computed(() => (pointerDrag.value?.active ? pointerDrag.value.taskId : null));
const dropTargetTaskId = ref<string | null>(null);
let suppressNextRowClick = false;

const dropTargetTitle = computed(() => {
  if (!dropTargetTaskId.value) return '';
  return props.todos.find((item) => item.taskId === dropTargetTaskId.value)?.title ?? '';
});

function hitTestDropTarget(clientX: number, clientY: number, sourceId: string): string | null {
  const container = listStreamRef.value;
  if (!container) return null;
  const groups = container.querySelectorAll<HTMLElement>('.tasks-row-group[data-task-id]');
  let bestId: string | null = null;
  let bestDist = Infinity;

  for (const el of groups) {
    const id = el.dataset.taskId || '';
    if (!id || id === sourceId || el.dataset.cancelled === '1') continue;
    const rect = el.getBoundingClientRect();
    // Generous horizontal bounds (whole list card width) + 6px vertical tolerance so thin gaps never break drop
    if (clientX < rect.left - 24 || clientX > rect.right + 24) continue;
    if (clientY >= rect.top - 6 && clientY <= rect.bottom + 6) {
      const centerY = (rect.top + rect.bottom) / 2;
      const dist = Math.abs(clientY - centerY);
      if (dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }
  }
  return bestId;
}

function cleanupPointerDrag(): void {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerCancel);
  window.removeEventListener('keydown', onDragEscapeKey);
  document.body.classList.remove('is-list-dragging');
  pointerDrag.value = null;
  dropTargetTaskId.value = null;
}

function onDragEscapeKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    cleanupPointerDrag();
    cleanupInlineSubDrag();
  }
}

interface InlineSubDragSession {
  parentTaskId: string;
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

const inlineSubDrag = ref<InlineSubDragSession | null>(null);
const inlineSubDropTarget = ref<SubtaskDropTarget | null>(null);

const inlineSubFloatingStyle = computed(() => {
  const sess = inlineSubDrag.value;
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

function getInlineSubListEl(parentTaskId: string): HTMLElement | null {
  return (
    listStreamRef.value?.querySelector<HTMLElement>(
      `.tasks-row-children[data-subtasks-parent="${CSS.escape(parentTaskId)}"]`,
    ) ?? null
  );
}

function cleanupInlineSubDrag(): void {
  window.removeEventListener('pointermove', onInlineSubPointerMove);
  window.removeEventListener('pointerup', onInlineSubPointerUp);
  window.removeEventListener('pointercancel', onInlineSubPointerCancel);
  window.removeEventListener('keydown', onDragEscapeKey);
  document.body.classList.remove('is-list-dragging');
  inlineSubDrag.value = null;
  inlineSubDropTarget.value = null;
}

function onInlineSubPointerMove(event: PointerEvent): void {
  const sess = inlineSubDrag.value;
  if (!sess) return;
  const dx = event.clientX - sess.startX;
  const dy = event.clientY - sess.startY;
  if (!sess.active) {
    if (Math.hypot(dx, dy) < 4) return;
    sess.active = true;
    suppressNextRowClick = true;
    document.body.classList.add('is-list-dragging');
  }
  sess.curX = event.clientX;
  sess.curY = event.clientY;
  const probeY =
    sess.originHeight > 0 ? sess.originTop + sess.originHeight / 2 + dy : event.clientY;
  const parent = props.todos.find((item) => item.taskId === sess.parentTaskId);
  const currentIds = (parent?.subtasks ?? []).map((s) => s.subtaskId);
  inlineSubDropTarget.value = hitTestSubtaskList(
    getInlineSubListEl(sess.parentTaskId),
    '.tasks-sub-item[data-subtask-id]',
    sess.parentTaskId,
    currentIds,
    sess.subtaskId,
    event.clientX,
    probeY,
  );
}

function onInlineSubPointerUp(): void {
  const sess = inlineSubDrag.value;
  const drop = inlineSubDropTarget.value;
  const wasActive = Boolean(sess?.active);
  let prevTops: Map<string, number> | null = null;
  const parentId = sess?.parentTaskId ?? '';
  if (wasActive && sess && drop && drop.orderedIds.length > 1) {
    prevTops = captureSubtaskTops(getInlineSubListEl(parentId), '.tasks-sub-item[data-subtask-id]');
    if (sess.originHeight > 0) {
      prevTops.set(sess.subtaskId, sess.originTop + (sess.curY - sess.startY));
    }
  }
  cleanupInlineSubDrag();
  if (wasActive) {
    window.setTimeout(() => {
      suppressNextRowClick = false;
    }, 80);
    if (drop && drop.orderedIds.length > 1) {
      emit('reorderSubtasks', drop.parentTaskId, drop.orderedIds);
      if (prevTops && parentId) {
        const snapshotTops = prevTops;
        void nextTick(() => {
          playSubtaskFlipAnimation(
            getInlineSubListEl(parentId),
            '.tasks-sub-item[data-subtask-id]',
            snapshotTops,
          );
        });
      }
    }
  }
}

function onInlineSubPointerCancel(): void {
  cleanupInlineSubDrag();
  suppressNextRowClick = false;
}

function onInlineSubPointerDown(event: PointerEvent, parent: WorkbenchTodo, sub: TodoSubtask): void {
  if (event.button !== 0 || parent.status === 'cancelled' || parent.subtasks.length < 2) return;
  const targetEl = event.target as HTMLElement | null;
  if (targetEl?.closest('.check')) return;
  const rowEl = (event.currentTarget as HTMLElement | null) ?? targetEl?.closest<HTMLElement>('.tasks-sub-item');
  const rect = rowEl?.getBoundingClientRect();
  cleanupPointerDrag();
  cleanupInlineSubDrag();
  inlineSubDrag.value = {
    parentTaskId: parent.taskId,
    subtaskId: sub.subtaskId,
    sub,
    originLeft: rect?.left ?? event.clientX - 20,
    originTop: rect?.top ?? event.clientY - 15,
    originWidth: rect && rect.width > 0 ? rect.width : 320,
    originHeight: rect && rect.height > 0 ? rect.height : 32,
    startX: event.clientX,
    startY: event.clientY,
    curX: event.clientX,
    curY: event.clientY,
    active: false,
  };
  window.addEventListener('pointermove', onInlineSubPointerMove);
  window.addEventListener('pointerup', onInlineSubPointerUp);
  window.addEventListener('pointercancel', onInlineSubPointerCancel);
  window.addEventListener('keydown', onDragEscapeKey);
}

function onWindowPointerMove(event: PointerEvent): void {
  const sess = pointerDrag.value;
  if (!sess) return;
  const dx = event.clientX - sess.startX;
  const dy = event.clientY - sess.startY;
  if (!sess.active) {
    if (Math.hypot(dx, dy) < 6) return;
    sess.active = true;
    suppressNextRowClick = true;
    document.body.classList.add('is-list-dragging');
  }
  sess.curX = event.clientX;
  sess.curY = event.clientY;
  dropTargetTaskId.value = hitTestDropTarget(event.clientX, event.clientY, sess.taskId);
}

function onWindowPointerUp(): void {
  const sess = pointerDrag.value;
  const targetId = dropTargetTaskId.value;
  const wasActive = Boolean(sess?.active);
  const sourceId = sess?.taskId ?? '';
  cleanupPointerDrag();

  if (wasActive) {
    window.setTimeout(() => {
      suppressNextRowClick = false;
    }, 80);
    if (targetId && sourceId && targetId !== sourceId) {
      collapsedSubtasks.value = {
        ...collapsedSubtasks.value,
        [targetId]: false,
      };
      emit('attachSubtask', targetId, sourceId);
      emit('select', targetId);
    }
  }
}

function onWindowPointerCancel(): void {
  cleanupPointerDrag();
  suppressNextRowClick = false;
}

function onRowPointerDown(event: PointerEvent, todo: WorkbenchTodo): void {
  if (event.button !== 0 || todo.status === 'cancelled') return;
  const targetEl = event.target as HTMLElement | null;
  if (targetEl?.closest('.check, .tasks-sub-toggle')) return;
  cleanupPointerDrag();
  pointerDrag.value = {
    taskId: todo.taskId,
    title: todo.title,
    startX: event.clientX,
    startY: event.clientY,
    curX: event.clientX,
    curY: event.clientY,
    active: false,
  };
  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerCancel);
  window.addEventListener('keydown', onDragEscapeKey);
}

// 勾选完成/重开时的平滑淡出过渡态
const animatingPhase = ref<Record<string, 'checked' | 'collapsing'>>({});
const animTimers: number[] = [];

// 单行快录状态
const quickTitle = ref('');
const quickDue = ref('');
const quickPriority = ref<TodoPriority>('P2');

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

function isOverdue(todo: WorkbenchTodo): boolean {
  return todo.status === 'active' && Boolean(todo.dueDate) && todo.dueDate < props.sampleDay;
}

function matchesHistoryWindow(todo: WorkbenchTodo): boolean {
  // 方案 A 核心不变量：未完成待办不受时间窗隐藏，绝不漏项
  if (todo.status === 'active') return true;
  if (activeTimeRange.value === 'all') return true;
  const days = activeTimeRange.value === '3d' ? 3 : activeTimeRange.value === '7d' ? 7 : 30;
  const cutoff = Date.now() - days * 86_400_000;
  const refIso = todo.completedAt || todo.cancelledAt || todo.updatedAt || todo.createdAt || '';
  if (refIso) {
    const ts = Date.parse(refIso);
    if (Number.isFinite(ts)) return ts >= cutoff;
  }
  if (todo.dueDate) {
    const dueMs = Date.parse(`${todo.dueDate}T12:00:00`);
    if (Number.isFinite(dueMs)) return dueMs >= cutoff;
  }
  return true;
}

function isSubtasksExpanded(taskId: string): boolean {
  return !collapsedSubtasks.value[taskId];
}

function toggleSubtaskTree(taskId: string): void {
  collapsedSubtasks.value = {
    ...collapsedSubtasks.value,
    [taskId]: !collapsedSubtasks.value[taskId],
  };
}

const existingProjects = computed<string[]>(() => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const todo of props.todos) {
    if (todo.status === 'cancelled' || !todo.projectName) continue;
    const k = todo.projectName.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(todo.projectName);
  }
  return out.sort((a, b) => a.localeCompare(b, 'zh-CN'));
});

function matchesProjectFilter(todo: WorkbenchTodo): boolean {
  if (!activeProject.value) return true;
  if (activeProject.value === '__ungrouped__') return !todo.projectName;
  return todo.projectName.toLowerCase() === activeProject.value.toLowerCase();
}

function matchesPriorityFilter(todo: WorkbenchTodo): boolean {
  if (!activePriority.value) return true;
  return (todo.priority || 'P2') === activePriority.value;
}

const activeTodos = computed(() =>
  props.todos.filter(
    (item) => item.status === 'active' && matchesProjectFilter(item) && matchesPriorityFilter(item),
  ),
);
const allDoneTodos = computed(() =>
  props.todos.filter(
    (item) => item.status === 'done' && matchesProjectFilter(item) && matchesPriorityFilter(item),
  ),
);
const doneTodos = computed(() => allDoneTodos.value.filter(matchesHistoryWindow));
const hiddenOlderDoneCount = computed(() => Math.max(0, allDoneTodos.value.length - doneTodos.value.length));
const cancelledTodos = computed(() =>
  props.todos.filter(
    (item) =>
      item.status === 'cancelled' &&
      matchesProjectFilter(item) &&
      matchesPriorityFilter(item) &&
      matchesHistoryWindow(item),
  ),
);
const nonCancelledTodos = computed(() => [...activeTodos.value, ...doneTodos.value]);
const overdueCount = computed(() => props.todos.filter((item) => item.status === 'active' && isOverdue(item)).length);
const totalActiveCount = computed(() => props.todos.filter((item) => item.status === 'active').length);

const activeTimeWindowLabel = computed(() => {
  if (activeTimeRange.value === '3d') return props.locale === 'en-US' ? '3d' : '近 3 天';
  if (activeTimeRange.value === '7d') return props.locale === 'en-US' ? '7d' : '近 7 天';
  if (activeTimeRange.value === '30d') return props.locale === 'en-US' ? '30d' : '近一个月';
  return '';
});

const allTags = computed<Array<{ name: string; count: number }>>(() => {
  const counts = new Map<string, number>();
  for (const todo of props.todos) {
    if (todo.status === 'cancelled') continue;
    for (const tg of todo.tags) {
      counts.set(tg, (counts.get(tg) ?? 0) + 1);
    }
    for (const sub of todo.subtasks ?? []) {
      for (const tg of sub.tags ?? []) {
        counts.set(tg, (counts.get(tg) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
});

const filteredTodos = computed(() => {
  let base: WorkbenchTodo[];
  if (activeTab.value === 'active') {
    base = activeTodos.value;
  } else if (activeTab.value === 'done') {
    base = doneTodos.value;
  } else if (activeTab.value === 'cancelled') {
    base = cancelledTodos.value;
  } else {
    base = nonCancelledTodos.value;
  }
  if (activeTag.value) {
    const needle = activeTag.value.toLowerCase();
    base = base.filter(
      (item) =>
        item.tags.some((tg) => tg.toLowerCase() === needle) ||
        (item.subtasks ?? []).some((sub) => (sub.tags ?? []).some((tg) => tg.toLowerCase() === needle)),
    );
  }
  return base;
});

interface TaskSection {
  key: string;
  label: string;
  urgent?: boolean;
  items: WorkbenchTodo[];
}

const taskSections = computed<TaskSection[]>(() => {
  const list = filteredTodos.value;
  if (activeTab.value === 'all') {
    const active = list.filter((item) => item.status === 'active');
    const done = list.filter((item) => item.status === 'done');
    const overdue = active.filter(isOverdue).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const regular = active
      .filter((item) => !isOverdue(item))
      .sort((a, b) => {
        const pa = PRIORITY_RANK[a.priority || 'P2'];
        const pb = PRIORITY_RANK[b.priority || 'P2'];
        if (pa !== pb) return pa - pb;
        if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate) return -1;
        if (b.dueDate) return 1;
        return 0;
      });
    const out: TaskSection[] = [];
    if (overdue.length) out.push({ key: 'overdue', label: tr('todos.secOverdue'), urgent: true, items: overdue });
    if (regular.length) out.push({ key: 'pending', label: tr('todos.filterPending'), items: regular });
    if (done.length) {
      const doneLabel = activeTimeWindowLabel.value
        ? `${tr('todos.viewDone')} · ${activeTimeWindowLabel.value}`
        : tr('todos.viewDone');
      out.push({ key: 'done', label: doneLabel, items: done });
    }
    return out;
  }
  if (activeTab.value === 'active') {
    const overdue = list.filter(isOverdue).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const scheduled = list
      .filter((item) => !isOverdue(item) && Boolean(item.dueDate))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const anytime = list.filter((item) => !item.dueDate);
    const out: TaskSection[] = [];
    if (overdue.length) out.push({ key: 'overdue', label: tr('todos.secOverdue'), urgent: true, items: overdue });
    if (scheduled.length) out.push({ key: 'scheduled', label: tr('todos.secUpcoming'), items: scheduled });
    if (anytime.length) out.push({ key: 'anytime', label: tr('todos.secAnytime'), items: anytime });
    return out;
  }
  return list.length ? [{ key: activeTab.value, label: '', items: list }] : [];
});

const selectedTask = computed<WorkbenchTodo | null>(() => {
  const found = findTask(props.todos,props.selectedTaskId);
  if (found) return found;
  return taskSections.value[0]?.items[0] ?? filteredTodos.value[0] ?? null;
});

watch(
  () => props.selectedTaskId,
  (id) => {
    if (!id) return;
    let target = props.todos.find((item) => item.taskId === id);
    if (!target) {
      target = props.todos.find((parent) => (parent.subtasks ?? []).some((s) => s.subtaskId === id));
    }
    if (!target) return;
    if (target.status === 'cancelled' && activeTab.value !== 'cancelled') {
      activeTab.value = 'cancelled';
    } else if (target.status === 'done' && (activeTab.value === 'active')) {
      activeTab.value = 'all';
    } else if (
      target.status === 'active' &&
      (activeTab.value === 'done' || activeTab.value === 'cancelled')
    ) {
      activeTab.value = 'all';
    }
  },
);

function selectRow(taskId: string): void {
  if (suppressNextRowClick) return;
  quickDateOpen.value = false;
  emit('select', taskId);
  mobileDetailOpen.value = true;
}

function handleToggleWithTransition(todo: WorkbenchTodo): void {
  if (todo.parentId) {
    emit('toggleSubtask', todo.taskId);
    return;
  }
  if (viewMode.value === 'timeline') {
    emit('toggle', todo.taskId);
    return;
  }
  if (animatingPhase.value[todo.taskId]) return;
  const willLeaveCurrentTab =
    (activeTab.value === 'active' && todo.status === 'active') ||
    (activeTab.value === 'done' && todo.status === 'done');

  if (!willLeaveCurrentTab) {
    emit('toggle', todo.taskId);
    return;
  }

  animatingPhase.value = { ...animatingPhase.value, [todo.taskId]: 'checked' };
  const t1 = window.setTimeout(() => {
    animatingPhase.value = { ...animatingPhase.value, [todo.taskId]: 'collapsing' };
    const t2 = window.setTimeout(() => {
      const next = { ...animatingPhase.value };
      delete next[todo.taskId];
      animatingPhase.value = next;
      emit('toggle', todo.taskId);
    }, 260);
    animTimers.push(t2);
  }, 200);
  animTimers.push(t1);
}

function isVisuallyDone(todo: WorkbenchTodo): boolean {
  const phase = animatingPhase.value[todo.taskId];
  if (phase) return todo.status === 'active';
  return todo.status === 'done';
}

function submitQuickAdd(): void {
  const title = quickTitle.value.trim();
  if (!title) {
    quickErrorShake.value = true;
    quickInputRef.value?.focus();
    setTimeout(() => {
      quickErrorShake.value = false;
    }, 360);
    return;
  }
  const tags = activeTag.value ? [activeTag.value] : [];
  const projectName =
    activeProject.value && activeProject.value !== '__ungrouped__' ? activeProject.value : '';
  const prio = activePriority.value || quickPriority.value;
  emit('create', { title, priority: prio, dueDate: quickDue.value, projectName, tags });
  quickTitle.value = '';
  quickDue.value = '';
  quickPriority.value = 'P2';
  quickDateOpen.value = false;
  quickPriorityOpen.value = false;
}

function formatRowDateSpan(todo: WorkbenchTodo): string {
  if (todo.startDate && todo.dueDate && todo.startDate !== todo.dueDate) {
    return `${formatShortDate(todo.startDate)} → ${formatShortDate(todo.dueDate)}`;
  }
  if (todo.dueDate) {
    return (isOverdue(todo) ? tr('todos.overduePrefix') : '') + formatShortDate(todo.dueDate);
  }
  if (todo.startDate) {
    return `${formatShortDate(todo.startDate)} →`;
  }
  return '';
}

const showNotifWarning = computed(
  () =>
    props.notificationStatus?.permissionHint === 'denied' ||
    props.notificationStatus?.permissionHint === 'unsupported',
);

const tabs = computed<Array<{ code: ViewTab; label: string; count: number }>>(() => [
  { code: 'all', label: tr('todos.all'), count: nonCancelledTodos.value.length },
  { code: 'active', label: tr('todos.filterPending'), count: activeTodos.value.length },
  { code: 'done', label: tr('todos.viewDone'), count: doneTodos.value.length },
  { code: 'cancelled', label: tr('todos.viewCancelled'), count: cancelledTodos.value.length },
  { code: 'trash', label: tr('todos.viewTrash'), count: props.deletedTodos.length },
]);

const timeRangeOptions = computed<Array<{ code: TodoTimeRange; label: string }>>(() =>
  props.locale === 'en-US'
    ? [
        { code: '3d', label: 'Recent 3d' },
        { code: '7d', label: 'Recent 7d' },
        { code: '30d', label: 'Recent 30d' },
        { code: 'all', label: 'All History' },
      ]
    : [
        { code: '3d', label: '近 3 天' },
        { code: '7d', label: '近 7 天' },
        { code: '30d', label: '近一个月' },
        { code: 'all', label: '全部历史' },
      ],
);

function onWindowClick(): void {
  if (quickDateOpen.value) quickDateOpen.value = false;
  if (quickPriorityOpen.value) quickPriorityOpen.value = false;
}

onMounted(() => {
  window.addEventListener('click', onWindowClick);
});

onUnmounted(() => {
  for (const id of animTimers) clearTimeout(id);
  cleanupPointerDrag();
  cleanupInlineSubDrag();
  window.removeEventListener('click', onWindowClick);
});
</script>

<template>
  <div class="tasks-page">
    <!-- 顶栏：标题 + 「清单 | 时间轴」双视图切换 + 「+ 新建待办」 -->
    <div class="tasks-head">
      <div class="flex">
        <slot name="leading"></slot>
        <div>
          <h1>{{ tr('nav.tasks') }}</h1>
          <small>
            {{
              locale === 'en-US'
                ? `${totalActiveCount} active · ${overdueCount} overdue`
                : `待完成 ${totalActiveCount} · 已逾期 ${overdueCount}`
            }}
          </small>
        </div>
      </div>

      <div class="tasks-head-actions">
        <div class="view-mode-seg" role="tablist" aria-label="Tasks view mode">
          <button
            type="button"
            role="tab"
            class="seg-btn"
            :class="{ active: viewMode === 'list' }"
            :aria-selected="viewMode === 'list'"
            @click="setViewMode('list')"
          >
            <i aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path :d="ICON_PATHS.list" /></svg>
            </i>
            <span>{{ tr('todos.viewModeList') }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="seg-btn"
            :class="{ active: viewMode === 'timeline' }"
            :aria-selected="viewMode === 'timeline'"
            @click="setViewMode('timeline')"
          >
            <i aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path :d="ICON_PATHS.timeline" /></svg>
            </i>
            <span>{{ tr('todos.viewModeTimeline') }}</span>
          </button>
        </div>

        <button type="button" class="btn primary" @click="emit('openNewTaskModal')">
          <i aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path :d="ICON_PATHS.plus" /></svg>
          </i>
          {{ locale === 'en-US' ? 'New Task' : '新建待办' }}
        </button>
      </div>
    </div>

    <!-- 仅在系统通知权限受限/不支持时显示引导条（AC09） -->
    <div v-if="showNotifWarning" class="tasks-notif-warn" role="status">
      <span>
        {{
          notificationStatus?.permissionHint === 'unsupported'
            ? tr('todos.notifUnsupported')
            : tr('todos.notifDenied')
        }}
      </span>
      <div class="flex">
        <button type="button" class="btn" @click="emit('testNotification')">
          {{ tr('todos.notifTest') }}
        </button>
        <button
          v-if="notificationStatus?.permissionHint === 'denied'"
          type="button"
          class="btn"
          @click="emit('openNotificationSettings')"
        >
          {{ tr('todos.notifOpenSys') }}
        </button>
      </div>
    </div>

    <!-- 状态栏（方案 A） + 项目筛选 + 时间窗筛选 + 自由标签 -->
    <div class="tasks-bar">
      <div class="tabs tasks-tabs" role="tablist">
        <button
          v-for="tb in tabs"
          :key="tb.code"
          type="button"
          role="tab"
          :class="{ active: activeTab === tb.code }"
          :aria-selected="activeTab === tb.code"
          @click="tb.code === 'trash' ? emit('openTrash') : activeTab = tb.code"
        >
          {{ tb.label }}<span v-if="tb.count" class="tab-count">{{ tb.count }}</span>
        </button>
      </div>

      <div class="tasks-bar-right">
        <div v-if="allTags.length" class="tasks-tag-bar">
          <button
            type="button"
            class="tag-chip"
            :class="{ active: !activeTag }"
            @click="activeTag = ''"
          >
            {{ tr('todos.tagAll') }}
          </button>
          <button
            v-for="tg in allTags"
            :key="tg.name"
            type="button"
            class="tag-chip"
            :class="{ active: activeTag.toLowerCase() === tg.name.toLowerCase() }"
            @click="activeTag = activeTag.toLowerCase() === tg.name.toLowerCase() ? '' : tg.name"
          >
            # {{ tg.name }}
          </button>
        </div>

        <select
          v-model="activePriority"
          class="filter-select"
          :class="{ active: Boolean(activePriority) }"
          aria-label="Priority filter"
        >
          <option value="">{{ tr('todos.priorityAll') }}</option>
          <option v-for="p in PRIORITIES" :key="p" :value="p">{{ tr(`todos.priority${p}`) }}</option>
        </select>

        <select
          v-model="activeProject"
          class="filter-select"
          :class="{ active: Boolean(activeProject) }"
          aria-label="Project filter"
        >
          <option value="">{{ tr('todos.projectAll') }}</option>
          <option v-for="proj in existingProjects" :key="proj" :value="proj">{{ proj }}</option>
          <option value="__ungrouped__">{{ tr('todos.projectUngrouped') }}</option>
        </select>

        <select
          v-model="activeTimeRange"
          class="filter-select"
          :class="{ active: activeTimeRange !== '7d' }"
          aria-label="Task time range"
        >
          <option v-for="opt in timeRangeOptions" :key="opt.code" :value="opt.code">
            {{ opt.label }}
          </option>
        </select>
      </div>
    </div>

    <!-- 视图一：轻量甘特时间轴视图 -->
    <TasksTimeline
      v-if="viewMode === 'timeline'"
      :todos="filteredTodos"
      :all-todos="todos"
      :all-tags="allTags"
      :existing-projects="existingProjects"
      :vault-project-suggestions="projectSuggestions"
      :selected-task-id="selectedTaskId"
      :sample-day="sampleDay"
      :locale="locale"
      @select="(id) => emit('select', id)"
      @update="(id, patch) => emit('update', id, patch)"
      @toggle="handleToggleWithTransition"
      @defer="(id, p) => emit('defer', id, p)"
      @delete="(id) => emit('delete', id)"
      @add-subtask="(id, title) => emit('addSubtask', id, title)"
      @attach-subtask="(pId, sId) => emit('attachSubtask', pId, sId)"
      @create-parent="(sId, title) => emit('createParent', sId, title)"
      @promote-subtask="(sId) => emit('promoteSubtask', sId)"
      @toggle-subtask="(sId) => emit('toggleSubtask', sId)"
      @delete-subtask="(sId) => emit('deleteSubtask', sId)"
      @reorder-subtasks="(id, ids) => emit('reorderSubtasks', id, ids)"
    />

    <!-- 视图二：极简清单主从工作区 -->
    <div v-else class="tasks-split">
      <section class="card tasks-stream">
        <form
          class="tasks-quick-add"
          :class="{ shake: quickErrorShake }"
          @submit.prevent="submitQuickAdd"
        >
          <input
            ref="quickInputRef"
            v-model="quickTitle"
            class="tasks-quick-input"
            type="text"
            maxlength="120"
            :placeholder="tr('todos.quickAddPlaceholder')"
          />
          <div class="pop-anchor" @click.stop>
            <button
              type="button"
              class="meta-trigger prio-trigger"
              :class="`prio-${quickPriority.toLowerCase()}`"
              :title="tr('todos.priorityLabel')"
              @click="quickPriorityOpen = !quickPriorityOpen; quickDateOpen = false"
            >
              <span class="prio-dot" aria-hidden="true"></span>
              <span>{{ quickPriority }}</span>
            </button>
            <div v-if="quickPriorityOpen" class="prio-pop" role="menu" @click.stop>
              <button
                v-for="p in PRIORITIES"
                :key="p"
                type="button"
                class="prio-pop-opt"
                :class="[`prio-${p.toLowerCase()}`, { active: quickPriority === p }]"
                @click="quickPriority = p; quickPriorityOpen = false"
              >
                <span class="prio-badge" :class="`prio-${p.toLowerCase()}`">{{ p }}</span>
                <span>{{ tr(`todos.priority${p}`).replace(/^P\d\s*/, '') }}</span>
              </button>
            </div>
          </div>

          <div class="pop-anchor" @click.stop>
            <button
              type="button"
              class="meta-trigger"
              :class="{ active: Boolean(quickDue) }"
              :title="tr('todos.dueLabel')"
              @click="quickDateOpen = !quickDateOpen; quickPriorityOpen = false"
            >
              <i aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path :d="ICON_PATHS.calendar" /></svg>
              </i>
              <span>{{ quickDue ? formatShortDate(quickDue) : (locale === 'en-US' ? 'Date' : '日期') }}</span>
            </button>
            <CalendarPopover
              v-if="quickDateOpen"
              v-model="quickDue"
              :locale="locale"
              :today-str="sampleDay"
              @close="quickDateOpen = false"
            />
          </div>
          <button type="submit" class="btn primary tasks-quick-submit">
            {{ locale === 'en-US' ? 'Add' : '添加' }}
          </button>
        </form>

        <div v-if="taskSections.length" ref="listStreamRef" class="tasks-stream-list">
          <div v-for="sec in taskSections" :key="sec.key" class="tasks-section">
            <div v-if="sec.label" class="tasks-sec-title" :class="{ urgent: sec.urgent }">
              <span>{{ sec.label }}</span>
              <small>{{ sec.items.length }}</small>
            </div>
            <div
              v-for="todo in sec.items"
              :key="todo.taskId"
              class="tasks-row-group"
              :data-task-id="todo.taskId"
              :data-cancelled="todo.status === 'cancelled' ? '1' : '0'"
              :class="{
                'is-collapsing': animatingPhase[todo.taskId] === 'collapsing',
                'is-drop-group': dropTargetTaskId === todo.taskId,
              }"
            >
              <div
                class="tasks-row"
                :class="{
                  selected: selectedTask?.taskId === todo.taskId,
                  done: isVisuallyDone(todo),
                  cancelled: todo.status === 'cancelled',
                  dragging: draggingTaskId === todo.taskId,
                  'drop-as-subtask': dropTargetTaskId === todo.taskId,
                }"
                @pointerdown="onRowPointerDown($event, todo)"
              >
                <span
                  v-if="todo.status !== 'cancelled'"
                  class="list-drag-grip"
                  :title="tr('todos.dragToNestHint')"
                  aria-hidden="true"
                >⋮⋮</span>
                <button
                  type="button"
                  role="checkbox"
                  :aria-checked="isVisuallyDone(todo)"
                  class="check"
                  @click.stop="handleToggleWithTransition(todo)"
                >
                  <i v-if="isVisuallyDone(todo)" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
                  </i>
                </button>
                <button type="button" class="tasks-row-main" @click="selectRow(todo.taskId)">
                  <div class="tasks-row-title">
                    <b>{{ todo.title }}</b>
                    <span v-if="dropTargetTaskId === todo.taskId" class="tasks-drop-nest-pill">
                      {{ tr('todos.dropAsSubtask') }}
                    </span>
                    <span v-if="todo.status === 'cancelled'" class="tasks-status-pill">
                      {{ tr('todos.cancelled') }}
                    </span>
                  </div>
                  <div
                    v-if="todo.startDate || todo.dueDate || todo.reminderAt || todo.projectName || todo.tags.length"
                    class="tasks-row-meta"
                  >
                    <span v-if="todo.projectName" class="tasks-row-proj">{{ todo.projectName }}</span>
                    <span v-if="todo.startDate || todo.dueDate" :class="{ urgent: isOverdue(todo) }">
                      {{ formatRowDateSpan(todo) }}
                    </span>
                    <span v-if="todo.reminderAt" class="tasks-meta-bell">
                      🔔 {{ formatReminderShort(todo.reminderAt) }}
                    </span>
                    <span v-for="tg in todo.tags" :key="tg" class="tasks-row-tag">#{{ tg }}</span>
                  </div>
                </button>
                <div class="tasks-row-right">
                  <button
                    v-if="todo.subtasks.length"
                    type="button"
                    class="tasks-sub-toggle"
                    :class="{ collapsed: !isSubtasksExpanded(todo.taskId) }"
                    :aria-expanded="isSubtasksExpanded(todo.taskId)"
                    :title="
                      isSubtasksExpanded(todo.taskId)
                        ? (locale === 'en-US' ? 'Collapse subtasks' : '折叠子任务')
                        : (locale === 'en-US' ? 'Expand subtasks' : '展开子任务')
                    "
                    @click.stop="toggleSubtaskTree(todo.taskId)"
                  >
                    <span>{{ todo.subtasks.filter((s) => s.done).length }}/{{ todo.subtasks.length }}</span>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  <span
                    v-if="todo.status !== 'cancelled'"
                    class="prio-badge"
                    :class="[`prio-${(todo.priority || 'P2').toLowerCase()}`, { muted: todo.status === 'done' }]"
                  >{{ todo.priority || 'P2' }}</span>
                </div>
              </div>

              <div
                v-if="todo.subtasks.length && isSubtasksExpanded(todo.taskId)"
                class="tasks-row-children"
                :class="{ 'is-sorting': inlineSubDrag?.active && inlineSubDrag.parentTaskId === todo.taskId }"
                :data-subtasks-parent="todo.taskId"
              >
                <div
                  v-for="sub in todo.subtasks"
                  :key="sub.subtaskId"
                  class="tasks-sub-item"
                  :data-subtask-id="sub.subtaskId"
                  :class="{
                    done: sub.done,
                    selected: selectedTask?.taskId === sub.subtaskId,
                    dragging: inlineSubDrag?.active && inlineSubDrag.subtaskId === sub.subtaskId,
                    'drop-before':
                      inlineSubDropTarget?.parentTaskId === todo.taskId &&
                      inlineSubDropTarget?.targetSubtaskId === sub.subtaskId &&
                      inlineSubDropTarget.position === 'before',
                    'drop-after':
                      inlineSubDropTarget?.parentTaskId === todo.taskId &&
                      inlineSubDropTarget?.targetSubtaskId === sub.subtaskId &&
                      inlineSubDropTarget.position === 'after',
                  }"
                  @pointerdown.stop="onInlineSubPointerDown($event, todo, sub)"
                >
                  <span
                    v-if="
                      inlineSubDropTarget?.parentTaskId === todo.taskId &&
                      inlineSubDropTarget?.targetSubtaskId === sub.subtaskId
                    "
                    class="subtask-drop-line"
                    :class="inlineSubDropTarget.position === 'before' ? 'is-before' : 'is-after'"
                    aria-hidden="true"
                  ></span>
                  <span
                    v-if="todo.subtasks.length > 1 && todo.status !== 'cancelled'"
                    class="subtask-drag-grip"
                    :title="tr('todos.dragReorderSubtaskHint')"
                    aria-hidden="true"
                  >⋮⋮</span>
                  <button
                    type="button"
                    role="checkbox"
                    :aria-checked="sub.done"
                    class="check small"
                    @click.stop="emit('toggleSubtask', sub.subtaskId)"
                  >
                    <i v-if="sub.done" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
                    </i>
                  </button>
                  <button
                    type="button"
                    class="tasks-sub-item-btn"
                    @click="selectRow(sub.subtaskId)"
                  >
                    <span class="tasks-sub-item-title">{{ sub.title }}</span>
                    <span
                      v-if="sub.dueDate || sub.tags?.length || sub.description || (sub.priority && sub.priority !== 'P2')"
                      class="tasks-sub-item-meta"
                    >
                      <span v-if="sub.dueDate">{{ formatShortDate(sub.dueDate) }}</span>
                      <span v-for="tg in (sub.tags ?? []).slice(0, 2)" :key="tg" class="tasks-row-tag">#{{ tg }}</span>
                      <span v-if="sub.description" class="tasks-sub-note-dot" :title="sub.description">≡</span>
                      <span
                        v-if="sub.priority && sub.priority !== 'P2'"
                        class="prio-badge prio-compact"
                        :class="`prio-${sub.priority.toLowerCase()}`"
                      >{{ sub.priority }}</span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            v-if="hiddenOlderDoneCount > 0 && (activeTab === 'all' || activeTab === 'done')"
            class="tasks-older-hint"
          >
            <small>
              {{
                locale === 'en-US'
                  ? `${hiddenOlderDoneCount} older completed task(s) outside ${activeTimeWindowLabel}`
                  : `另有 ${hiddenOlderDoneCount} 项更早已完成待办（当前仅展示${activeTimeWindowLabel}）`
              }}
            </small>
            <button type="button" class="link" @click="activeTimeRange = 'all'">
              {{ locale === 'en-US' ? 'Show all' : '查看全部历史' }}
            </button>
          </div>
        </div>
        <p v-else class="empty">{{ tr('todos.emptyView') }}</p>
      </section>

      <!-- 右侧详情编辑面板（复用 TodoDetailEditor） -->
      <section
        class="card tasks-detail"
        :class="{ 'mobile-open': mobileDetailOpen && Boolean(selectedTask) }"
      >
        <TodoDetailEditor
          v-if="selectedTask"
          :task="selectedTask"
          :all-todos="todos"
          :all-tags="allTags"
          :existing-projects="existingProjects"
          :vault-project-suggestions="projectSuggestions"
          :sample-day="sampleDay"
          :locale="locale"
          @update="(id, patch) => emit('update', id, patch)"
          @toggle="handleToggleWithTransition"
          @defer="(id, p) => emit('defer', id, p)"
          @delete="(id) => emit('delete', id)"
          @add-subtask="(id, title) => emit('addSubtask', id, title)"
          @attach-subtask="(pId, sId) => emit('attachSubtask', pId, sId)"
          @create-parent="(sId, title) => emit('createParent', sId, title)"
          @promote-subtask="(sId) => emit('promoteSubtask', sId)"
          @select-task="(id) => selectRow(id)"
          @toggle-subtask="(sId) => emit('toggleSubtask', sId)"
          @delete-subtask="(sId) => emit('deleteSubtask', sId)"
          @reorder-subtasks="(id, ids) => emit('reorderSubtasks', id, ids)"
          @close="mobileDetailOpen = false"
        />
        <p v-else class="empty">{{ tr('todos.selectPrompt') }}</p>
      </section>
    </div>
    <!-- 拖拽挂靠 / 子任务拖拽排序浮动随行幽灵卡片 -->
    <Teleport to="body">
      <div
        v-if="pointerDrag?.active"
        class="list-drag-ghost"
        :class="{ 'has-target': Boolean(dropTargetTaskId) }"
        :style="{ left: `${pointerDrag.curX + 14}px`, top: `${pointerDrag.curY + 14}px` }"
      >
        <span class="list-drag-ghost-title">{{ pointerDrag.title }}</span>
        <span class="list-drag-ghost-hint">
          <template v-if="dropTargetTitle">
            ↳ {{ locale === 'en-US' ? `Subtask of “${dropTargetTitle}”` : `设为「${dropTargetTitle}」的子待办` }}
          </template>
          <template v-else>
            {{ locale === 'en-US' ? 'Drop onto a task to nest' : '拖到目标待办上松手' }}
          </template>
        </span>
      </div>
      <div
        v-else-if="inlineSubDrag?.active"
        class="subtask-floating-card"
        :class="{ done: inlineSubDrag.sub.done }"
        :style="inlineSubFloatingStyle"
        aria-hidden="true"
      >
        <span class="subtask-drag-grip">⋮⋮</span>
        <span class="check small" :class="{ checked: inlineSubDrag.sub.done }">
          <i v-if="inlineSubDrag.sub.done">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
          </i>
        </span>
        <span class="subtask-floating-body">
          <span class="subtask-title">{{ inlineSubDrag.sub.title }}</span>
          <span
            v-if="
              inlineSubDrag.sub.dueDate ||
              inlineSubDrag.sub.tags?.length ||
              inlineSubDrag.sub.description ||
              (inlineSubDrag.sub.priority && inlineSubDrag.sub.priority !== 'P2')
            "
            class="tasks-sub-item-meta"
          >
            <span v-if="inlineSubDrag.sub.dueDate">{{ formatShortDate(inlineSubDrag.sub.dueDate) }}</span>
            <span v-for="tg in (inlineSubDrag.sub.tags ?? []).slice(0, 2)" :key="tg" class="tasks-row-tag">#{{ tg }}</span>
            <span v-if="inlineSubDrag.sub.description" class="tasks-sub-note-dot">≡</span>
            <span
              v-if="inlineSubDrag.sub.priority && inlineSubDrag.sub.priority !== 'P2'"
              class="prio-badge prio-compact"
              :class="`prio-${inlineSubDrag.sub.priority.toLowerCase()}`"
            >{{ inlineSubDrag.sub.priority }}</span>
          </span>
        </span>
      </div>
    </Teleport>
  </div>
</template>
