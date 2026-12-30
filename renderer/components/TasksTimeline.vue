<script setup lang="ts">
import { parseYmd, addDays, diffDays, formatShortDate } from '../modules/tasks/dates';
import {findTask} from '../modules/tasks/selectors';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type {
  LocaleCode,
  TodoDeferPreset,
  TodoPatch,
  TodoPriority,
  WorkbenchTodo,
} from '../../contracts';
import { t } from '../i18n';
import { ICON_PATHS } from '../icons';
import TodoDetailEditor from './TodoDetailEditor.vue';

type TimelineScale = 'week' | 'biweek' | 'month';
type DragMode = 'move' | 'resize-left' | 'resize-right';
type ProjectHealth = 'healthy' | 'busy' | 'risk' | 'neutral';

interface HealthTheme {
  id: ProjectHealth;
  accent: string;
  headerBg: string;
  pillBg: string;
  rollupTrack: string;
  rollupBorder: string;
}

const HEALTH_THEMES: Record<ProjectHealth, HealthTheme> = {
  healthy: {
    id: 'healthy',
    accent: '#236B4E',
    headerBg: '#F2F7F4',
    pillBg: '#E4F0E9',
    rollupTrack: '#DCECE3',
    rollupBorder: '#9BC3AE',
  },
  busy: {
    id: 'busy',
    accent: '#A8721E',
    headerBg: '#FAF6ED',
    pillBg: '#F4EBD7',
    rollupTrack: '#F2E5C8',
    rollupBorder: '#D4B67B',
  },
  risk: {
    id: 'risk',
    accent: '#A6342F',
    headerBg: '#FAF2F1',
    pillBg: '#F5E4E2',
    rollupTrack: '#F4DBD8',
    rollupBorder: '#D59B96',
  },
  neutral: {
    id: 'neutral',
    accent: '#68756E',
    headerBg: '#F6F7F2',
    pillBg: '#ECEFE8',
    rollupTrack: '#E6E9E2',
    rollupBorder: '#C5CCC4',
  },
};

const PRIORITY_RANK: Record<TodoPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4 };

const SCALE_CONFIG: Record<
  TimelineScale,
  { dayWidth: number; beforeDays: number; afterDays: number; stepDays: number; anchorPadDays: number }
> = {
  week: { dayWidth: 108, beforeDays: 14, afterDays: 35, stepDays: 7, anchorPadDays: 1 },
  biweek: { dayWidth: 72, beforeDays: 14, afterDays: 49, stepDays: 14, anchorPadDays: 2 },
  month: { dayWidth: 42, beforeDays: 21, afterDays: 70, stepDays: 21, anchorPadDays: 3 },
};

const LEFT_COL_WIDTH = 246;

const props = defineProps<{
  todos: WorkbenchTodo[];
  allTodos: WorkbenchTodo[];
  allTags: Array<{ name: string; count: number }>;
  existingProjects: string[];
  vaultProjectSuggestions: string[];
  selectedTaskId: string | null;
  sampleDay: string;
  locale: LocaleCode;
}>();

const emit = defineEmits<{
  select: [taskId: string | null];
  update: [taskId: string, patch: TodoPatch];
  toggle: [todo: WorkbenchTodo];
  defer: [taskId: string, preset: TodoDeferPreset];
  delete: [taskId: string];
  addSubtask: [taskId: string, title: string];
  attachSubtask: [parentTaskId: string, sourceTaskId: string];
  createParent: [sourceTaskId: string, parentTitle: string];
  promoteSubtask: [subtaskId: string];
  toggleSubtask: [subtaskId: string];
  deleteSubtask: [subtaskId: string];
  reorderSubtasks: [taskId: string, orderedSubtaskIds: string[]];
}>();

const tr = (key: string, params?: Record<string, string | number>) => t(props.locale, key, params);

const scale = ref<TimelineScale>('biweek');
const bufferAnchor = ref<string>(props.sampleDay);
const collapsedGroups = ref<Record<string, boolean>>({});
const highlightedProject = ref<string>('');
const unscheduledOpen = ref(true);
const drawerTaskId = ref<string | null>(null);

const scrollEl = ref<HTMLElement | null>(null);
const isHorizScrolled = ref(false);
const visibleFirstDayIdx = ref(0);
const visibleLastDayIdx = ref(0);
const viewportWidth = ref(960);

// Live bar pointer-drag state (move / resize-left / resize-right)
const dragState = ref<{
  taskId: string;
  mode: DragMode;
  hadExplicitStart: boolean;
  previewStart: string;
  previewEnd: string;
  moved: boolean;
} | null>(null);

// Unified HTML5 drag state (cross-project row drag OR unscheduled chip drag)
const htmlDrag = ref<{
  taskId: string;
  sourceProjectKey: string;
  isUnscheduled: boolean;
} | null>(null);

const dropHoverDay = ref<{ dayIso: string; projectKey: string } | null>(null);
const dropHoverProject = ref<string>('');

const scaleCfg = computed(() => SCALE_CONFIG[scale.value]);
const dayWidth = computed(() => scaleCfg.value.dayWidth);
const bufferStart = computed(() => addDays(bufferAnchor.value, -scaleCfg.value.beforeDays));
const totalDays = computed(() => scaleCfg.value.beforeDays + scaleCfg.value.afterDays + 1);
const trackWidthPx = computed(() => totalDays.value * dayWidth.value);

interface DayColumn {
  iso: string;
  year: number;
  month: number;
  dayNum: number;
  weekday: string;
  isToday: boolean;
  isWeekend: boolean;
  isMonthStart: boolean;
  isMonday: boolean;
}

const dayColumns = computed<DayColumn[]>(() => {
  const wkZh = ['日', '一', '二', '三', '四', '五', '六'];
  const wkEn = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const out: DayColumn[] = [];
  for (let i = 0; i < totalDays.value; i++) {
    const iso = addDays(bufferStart.value, i);
    const d = parseYmd(iso);
    const dow = d.getDay();
    out.push({
      iso,
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      dayNum: d.getDate(),
      weekday: props.locale === 'en-US' ? wkEn[dow] : wkZh[dow],
      isToday: iso === props.sampleDay,
      isWeekend: dow === 0 || dow === 6,
      isMonthStart: i === 0 || d.getDate() === 1,
      isMonday: dow === 1,
    });
  }
  return out;
});

interface MonthSpan {
  key: string;
  label: string;
  spanDays: number;
}

const monthSpans = computed<MonthSpan[]>(() => {
  const spans: MonthSpan[] = [];
  for (const col of dayColumns.value) {
    const key = `${col.year}-${col.month}`;
    const last = spans.at(-1);
    if (last && last.key === key) {
      last.spanDays += 1;
    } else {
      const d = new Date(col.year, col.month - 1, 1);
      const label =
        props.locale === 'en-US'
          ? d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
          : `${col.year}年 ${col.month}月`;
      spans.push({ key, label, spanDays: 1 });
    }
  }
  return spans;
});

const todayIndex = computed(() => {
  const idx = diffDays(bufferStart.value, props.sampleDay);
  return idx >= 0 && idx < totalDays.value ? idx : -1;
});

const todayLineLeftPx = computed(() =>
  todayIndex.value >= 0 ? (todayIndex.value + 0.5) * dayWidth.value : -1,
);

function syncScrollIndices(rawLeft: number, rawClientWidth?: number): void {
  if (typeof rawClientWidth === 'number' && rawClientWidth > 0 && viewportWidth.value !== rawClientWidth) {
    viewportWidth.value = rawClientWidth;
  }
  const nextScrolled = rawLeft > 2;
  if (isHorizScrolled.value !== nextScrolled) {
    isHorizScrolled.value = nextScrolled;
  }
  const dw = dayWidth.value || 72;
  const total = totalDays.value || 1;
  const trackVisW = Math.max(dw * 3, viewportWidth.value - LEFT_COL_WIDTH);
  const firstIdx = Math.max(0, Math.min(total - 1, Math.floor(rawLeft / dw)));
  const lastIdx = Math.max(firstIdx, Math.min(total - 1, Math.floor((rawLeft + trackVisW - 1) / dw)));
  if (visibleFirstDayIdx.value !== firstIdx) visibleFirstDayIdx.value = firstIdx;
  if (visibleLastDayIdx.value !== lastIdx) visibleLastDayIdx.value = lastIdx;
}

const visibleRangeLabel = computed(() => {
  const cols = dayColumns.value;
  const firstIdx = Math.max(0, Math.min(cols.length - 1, visibleFirstDayIdx.value));
  const lastIdx = Math.max(firstIdx, Math.min(cols.length - 1, visibleLastDayIdx.value || firstIdx));
  const first = cols[firstIdx]?.iso ?? props.sampleDay;
  const last = cols[lastIdx]?.iso ?? props.sampleDay;
  return `${formatShortDate(first)} – ${formatShortDate(last)}`;
});

function scrollToDate(targetIso: string, padDays = scaleCfg.value.anchorPadDays, smooth = true): void {
  const idx = diffDays(bufferStart.value, targetIso);
  if (idx < 3 || idx > totalDays.value - 5) {
    bufferAnchor.value = targetIso;
    nextTick(() => {
      const el = scrollEl.value;
      if (!el) return;
      const newIdx = diffDays(bufferStart.value, targetIso);
      const targetLeft = Math.max(0, (newIdx - padDays) * dayWidth.value);
      el.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
      syncScrollIndices(targetLeft, el.clientWidth);
    });
    return;
  }
  const el = scrollEl.value;
  if (!el) return;
  const targetLeft = Math.max(0, (idx - padDays) * dayWidth.value);
  el.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
  syncScrollIndices(targetLeft, el.clientWidth);
}

function setScale(next: TimelineScale): void {
  scale.value = next;
  nextTick(() => scrollToDate(props.sampleDay, SCALE_CONFIG[next].anchorPadDays, false));
}

function jumpToday(): void {
  scrollToDate(props.sampleDay, scaleCfg.value.anchorPadDays, true);
}

function shiftWindow(dir: -1 | 1): void {
  const el = scrollEl.value;
  if (!el) return;
  const deltaPx = dir * scaleCfg.value.stepDays * dayWidth.value;
  const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
  const nextLeft = el.scrollLeft + deltaPx;

  if (dir < 0 && nextLeft < dayWidth.value * 2) {
    const prevVisibleIso = dayColumns.value[Math.max(0, Math.floor(el.scrollLeft / dayWidth.value))]?.iso ?? props.sampleDay;
    const targetIso = addDays(prevVisibleIso, -scaleCfg.value.stepDays);
    bufferAnchor.value = targetIso;
    nextTick(() => scrollToDate(targetIso, 1, false));
    return;
  }
  if (dir > 0 && nextLeft > maxScroll - dayWidth.value * 2) {
    const prevVisibleIso = dayColumns.value[Math.max(0, Math.floor(el.scrollLeft / dayWidth.value))]?.iso ?? props.sampleDay;
    const targetIso = addDays(prevVisibleIso, scaleCfg.value.stepDays);
    bufferAnchor.value = targetIso;
    nextTick(() => scrollToDate(targetIso, 1, false));
    return;
  }
  el.scrollTo({ left: Math.max(0, Math.min(maxScroll, nextLeft)), behavior: 'smooth' });
}

function onScrollSync(): void {
  const el = scrollEl.value;
  if (!el) return;
  syncScrollIndices(el.scrollLeft, el.clientWidth);
}

const scheduledTodos = computed(() =>
  props.todos.filter((item) => Boolean(item.startDate || item.dueDate)),
);

const unscheduledTodos = computed(() =>
  props.todos.filter((item) => !item.startDate && !item.dueDate),
);

const kpiStats = computed(() => {
  const all = scheduledTodos.value;
  let active = 0;
  let done = 0;
  let overdue = 0;
  const namedProjects = new Set<string>();
  for (const item of all) {
    if (item.projectName) namedProjects.add(item.projectName);
    if (item.status === 'done') {
      done += 1;
    } else if (item.status === 'active') {
      active += 1;
      const end = item.dueDate || item.startDate;
      if (end && end < props.sampleDay) overdue += 1;
    }
  }
  return {
    projectCount: namedProjects.size,
    active,
    done,
    overdue,
  };
});

interface ProjectRollup {
  visible: boolean;
  start: string;
  end: string;
  spanDays: number;
  leftPx: number;
  widthPx: number;
  doneCount: number;
  totalCount: number;
  overdueCount: number;
  pct: number;
  health: ProjectHealth;
}

interface ProjectGroup {
  key: string;
  label: string;
  isUngrouped: boolean;
  theme: HealthTheme;
  items: WorkbenchTodo[];
  rollup: ProjectRollup | null;
}

const projectGroups = computed<ProjectGroup[]>(() => {
  const buckets = new Map<string, WorkbenchTodo[]>();
  for (const todo of scheduledTodos.value) {
    const key = todo.projectName || '__ungrouped__';
    const list = buckets.get(key) ?? [];
    list.push(todo);
    buckets.set(key, list);
  }
  const sortTasks = (list: WorkbenchTodo[]) =>
    [...list].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const pa = PRIORITY_RANK[a.priority || 'P2'];
      const pb = PRIORITY_RANK[b.priority || 'P2'];
      if (pa !== pb) return pa - pb;
      const sa = a.startDate || a.dueDate;
      const sb = b.startDate || b.dueDate;
      return sa.localeCompare(sb);
    });

  const namedKeys = [...buckets.keys()]
    .filter((k) => k !== '__ungrouped__')
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const tomorrowIso = addDays(props.sampleDay, 1);

  const buildRollup = (items: WorkbenchTodo[], isUngrouped: boolean): ProjectRollup | null => {
    if (!items.length) return null;
    let minStart = '';
    let maxEnd = '';
    let doneCount = 0;
    let overdueCount = 0;
    let hasUrgentOrTight = false;
    for (const item of items) {
      const eff = getEffectiveRange(item);
      if (item.status === 'done') {
        doneCount += 1;
      } else if (item.status === 'active') {
        if (eff.end && eff.end < props.sampleDay) {
          overdueCount += 1;
        } else if ((item.priority || 'P2') === 'P0' || (eff.end && eff.end <= tomorrowIso)) {
          hasUrgentOrTight = true;
        }
      }
      if (!minStart || eff.start < minStart) minStart = eff.start;
      if (!maxEnd || eff.end > maxEnd) maxEnd = eff.end;
    }
    if (!minStart || !maxEnd) return null;
    const sIdx = diffDays(bufferStart.value, minStart);
    const eIdx = diffDays(bufferStart.value, maxEnd);
    const visStart = Math.max(0, sIdx);
    const visEnd = Math.min(totalDays.value - 1, eIdx);
    const visible = eIdx >= 0 && sIdx < totalDays.value;
    const health: ProjectHealth = isUngrouped
      ? 'neutral'
      : overdueCount > 0
        ? 'risk'
        : hasUrgentOrTight
          ? 'busy'
          : 'healthy';
    return {
      visible,
      start: minStart,
      end: maxEnd,
      spanDays: Math.max(1, diffDays(minStart, maxEnd) + 1),
      leftPx: visStart * dayWidth.value,
      widthPx: Math.max(dayWidth.value * 0.5, (visEnd - visStart + 1) * dayWidth.value),
      doneCount,
      totalCount: items.length,
      overdueCount,
      pct: Math.round((doneCount / items.length) * 100),
      health,
    };
  };

  const groups: ProjectGroup[] = namedKeys.map((k) => {
    const items = sortTasks(buckets.get(k) ?? []);
    const rollup = buildRollup(items, false);
    const health = rollup?.health ?? 'healthy';
    return {
      key: k,
      label: k,
      isUngrouped: false,
      theme: HEALTH_THEMES[health],
      items,
      rollup,
    };
  });

  if (buckets.has('__ungrouped__')) {
    const items = sortTasks(buckets.get('__ungrouped__') ?? []);
    groups.push({
      key: '__ungrouped__',
      label: tr('todos.projectUngrouped'),
      isUngrouped: true,
      theme: HEALTH_THEMES.neutral,
      items,
      rollup: buildRollup(items, true),
    });
  }
  return groups;
});

const showTempUngroupedDrop = computed(
  () =>
    Boolean(htmlDrag.value) &&
    htmlDrag.value!.sourceProjectKey !== '__ungrouped__' &&
    !projectGroups.value.some((g) => g.isUngrouped),
);

function toggleGroup(key: string): void {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [key]: !collapsedGroups.value[key],
  };
}

function focusProjectLegend(grp: ProjectGroup): void {
  highlightedProject.value = highlightedProject.value === grp.key ? '' : grp.key;
  if (collapsedGroups.value[grp.key]) {
    collapsedGroups.value = { ...collapsedGroups.value, [grp.key]: false };
  }
  if (grp.rollup?.start) {
    scrollToDate(grp.rollup.start, 2, true);
  }
}

function getEffectiveRange(todo: WorkbenchTodo): { start: string; end: string; isSingleDay: boolean } {
  if (dragState.value && dragState.value.taskId === todo.taskId) {
    return {
      start: dragState.value.previewStart,
      end: dragState.value.previewEnd,
      isSingleDay:
        dragState.value.previewStart === dragState.value.previewEnd &&
        !dragState.value.hadExplicitStart &&
        dragState.value.mode === 'move',
    };
  }
  const start = todo.startDate || todo.dueDate;
  const end = todo.dueDate || todo.startDate;
  return {
    start,
    end,
    isSingleDay: start === end && !todo.startDate,
  };
}

interface BarLayout {
  visible: boolean;
  offLeft?: boolean;
  offRight?: boolean;
  leftPx: number;
  widthPx: number;
  spanDays: number;
  narrowBar: boolean;
  clippedLeft: boolean;
  clippedRight: boolean;
  isSingleDay: boolean;
  isOverdue: boolean;
  start: string;
  end: string;
  subtaskPct: number;
  subtaskLabel: string;
}

function computeBarLayout(todo: WorkbenchTodo): BarLayout {
  const { start, end, isSingleDay } = getEffectiveRange(todo);
  const sIdx = diffDays(bufferStart.value, start);
  const eIdx = diffDays(bufferStart.value, end);
  const total = totalDays.value;
  const spanDays = Math.max(1, diffDays(start, end) + 1);
  const subs = todo.subtasks ?? [];
  const doneSubs = subs.filter((s) => s.done).length;
  const subtaskPct = subs.length ? Math.round((doneSubs / subs.length) * 100) : 0;
  const subtaskLabel = subs.length ? `${doneSubs}/${subs.length}` : '';
  const isOverdue = todo.status === 'active' && Boolean(end) && end < props.sampleDay;

  if (eIdx < 0) {
    return {
      visible: false,
      offLeft: true,
      leftPx: 0,
      widthPx: 0,
      spanDays,
      narrowBar: false,
      clippedLeft: true,
      clippedRight: false,
      isSingleDay,
      isOverdue,
      start,
      end,
      subtaskPct,
      subtaskLabel,
    };
  }
  if (sIdx >= total) {
    return {
      visible: false,
      offRight: true,
      leftPx: trackWidthPx.value,
      widthPx: 0,
      spanDays,
      narrowBar: false,
      clippedLeft: false,
      clippedRight: true,
      isSingleDay,
      isOverdue,
      start,
      end,
      subtaskPct,
      subtaskLabel,
    };
  }
  const visStart = Math.max(0, sIdx);
  const visEnd = Math.min(total - 1, eIdx);
  const padInset = 4;
  const leftPx = visStart * dayWidth.value + (sIdx >= 0 ? padInset : 0);
  const rawWidthPx = (visEnd - visStart + 1) * dayWidth.value - (sIdx >= 0 ? padInset : 0) - (eIdx < total ? padInset : 0);
  const widthPx = Math.max(28, rawWidthPx);
  const clippedLeft = sIdx < 0;
  const clippedRight = eIdx >= total;
  const isSinglePill = spanDays === 1 && !clippedLeft && !clippedRight;
  const narrowBar = !isSinglePill && widthPx < 118;

  return {
    visible: true,
    leftPx,
    widthPx,
    spanDays,
    narrowBar,
    clippedLeft,
    clippedRight,
    isSingleDay: isSinglePill,
    isOverdue,
    start,
    end,
    subtaskPct,
    subtaskLabel,
  };
}

const barLayoutsById = computed<Map<string, BarLayout>>(() => {
  const map = new Map<string, BarLayout>();
  for (const todo of scheduledTodos.value) {
    map.set(todo.taskId, computeBarLayout(todo));
  }
  return map;
});

function getBarLayout(todo: WorkbenchTodo): BarLayout {
  return barLayoutsById.value.get(todo.taskId) ?? computeBarLayout(todo);
}

let activeMoveListener: ((ev: PointerEvent) => void) | null = null;
let activeUpListener: ((ev: PointerEvent) => void) | null = null;

function cleanupDragListeners(): void {
  if (activeMoveListener) {
    window.removeEventListener('pointermove', activeMoveListener);
    activeMoveListener = null;
  }
  if (activeUpListener) {
    window.removeEventListener('pointerup', activeUpListener);
    activeUpListener = null;
  }
}

function startBarDrag(event: PointerEvent, todo: WorkbenchTodo, mode: DragMode): void {
  if (event.button !== 0) return;
  event.stopPropagation();

  const dw = dayWidth.value;
  if (dw <= 0) return;
  const originX = event.clientX;
  const origStart = todo.startDate || todo.dueDate;
  const origEnd = todo.dueDate || todo.startDate;
  const hadExplicitStart = Boolean(todo.startDate);

  dragState.value = {
    taskId: todo.taskId,
    mode,
    hadExplicitStart,
    previewStart: origStart,
    previewEnd: origEnd,
    moved: false,
  };

  activeMoveListener = (ev: PointerEvent) => {
    const dx = ev.clientX - originX;
    if (Math.abs(dx) > 4 && dragState.value) {
      dragState.value.moved = true;
    }
    const deltaDays = Math.round(dx / dw);
    let nextStart = origStart;
    let nextEnd = origEnd;
    if (mode === 'move') {
      nextStart = addDays(origStart, deltaDays);
      nextEnd = addDays(origEnd, deltaDays);
    } else if (mode === 'resize-left') {
      const candidate = addDays(origStart, deltaDays);
      nextStart = candidate <= origEnd ? candidate : origEnd;
    } else {
      const candidate = addDays(origEnd, deltaDays);
      nextEnd = candidate >= origStart ? candidate : origStart;
    }
    if (dragState.value) {
      dragState.value = {
        ...dragState.value,
        previewStart: nextStart,
        previewEnd: nextEnd,
      };
    }
  };

  activeUpListener = () => {
    cleanupDragListeners();
    const finalState = dragState.value;
    dragState.value = null;
    if (!finalState) return;

    if (!finalState.moved) {
      openDrawer(todo.taskId);
      return;
    }

    if (finalState.previewStart === origStart && finalState.previewEnd === origEnd) {
      return;
    }

    if (mode === 'move' && !hadExplicitStart && finalState.previewStart === finalState.previewEnd) {
      emit('update', todo.taskId, { dueDate: finalState.previewEnd });
    } else {
      emit('update', todo.taskId, {
        startDate: finalState.previewStart,
        dueDate: finalState.previewEnd,
      });
    }
  };

  window.addEventListener('pointermove', activeMoveListener);
  window.addEventListener('pointerup', activeUpListener);
}

function openDrawer(taskId: string): void {
  drawerTaskId.value = taskId;
  emit('select', taskId);
}

function closeDrawer(): void {
  drawerTaskId.value = null;
}

const drawerTask = computed(() => findTask(props.allTodos, drawerTaskId.value));

/* ---------- 左侧任务拖拽到目标项目 & 待排期拖拽 ---------- */

function onTaskRowDragStart(event: DragEvent, todo: WorkbenchTodo): void {
  const sourceProjectKey = todo.projectName || '__ungrouped__';
  htmlDrag.value = {
    taskId: todo.taskId,
    sourceProjectKey,
    isUnscheduled: false,
  };
  event.dataTransfer?.setData('text/plain', todo.taskId);
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
  }
}

function onUnscheduledDragStart(event: DragEvent, todo: WorkbenchTodo): void {
  htmlDrag.value = {
    taskId: todo.taskId,
    sourceProjectKey: todo.projectName || '__ungrouped__',
    isUnscheduled: true,
  };
  event.dataTransfer?.setData('text/plain', todo.taskId);
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
  }
}

function onHtmlDragEnd(): void {
  htmlDrag.value = null;
  dropHoverDay.value = null;
  dropHoverProject.value = '';
}

function onProjectDragOver(event: DragEvent, targetProjectKey: string): void {
  if (!htmlDrag.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  if (htmlDrag.value.sourceProjectKey !== targetProjectKey) {
    dropHoverProject.value = targetProjectKey;
  } else {
    dropHoverProject.value = '';
  }
}

function onProjectDragLeave(targetProjectKey: string): void {
  if (dropHoverProject.value === targetProjectKey) {
    dropHoverProject.value = '';
  }
}

function onProjectDrop(event: DragEvent, targetProjectKey: string): void {
  event.preventDefault();
  const payload = htmlDrag.value;
  const taskId = payload?.taskId || event.dataTransfer?.getData('text/plain') || '';
  const sourceKey = payload?.sourceProjectKey ?? '';
  htmlDrag.value = null;
  dropHoverProject.value = '';
  dropHoverDay.value = null;
  if (!taskId || sourceKey === targetProjectKey) return;
  const nextProjectName = targetProjectKey === '__ungrouped__' ? '' : targetProjectKey;
  emit('update', taskId, { projectName: nextProjectName });
}

function onDayCellDragOver(event: DragEvent, dayIso: string, projectKey: string): void {
  if (!htmlDrag.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  if (htmlDrag.value.isUnscheduled) {
    dropHoverDay.value = { dayIso, projectKey };
    dropHoverProject.value = htmlDrag.value.sourceProjectKey !== projectKey ? projectKey : '';
  } else if (htmlDrag.value.sourceProjectKey !== projectKey) {
    dropHoverProject.value = projectKey;
  }
}

function onDayCellDragLeave(dayIso: string): void {
  if (dropHoverDay.value?.dayIso === dayIso) {
    dropHoverDay.value = null;
  }
}

function onDayCellDrop(event: DragEvent, dayIso: string, projectKey: string): void {
  event.preventDefault();
  const payload = htmlDrag.value;
  const taskId = payload?.taskId || event.dataTransfer?.getData('text/plain') || '';
  htmlDrag.value = null;
  dropHoverDay.value = null;
  dropHoverProject.value = '';
  if (!taskId) return;

  if (payload && !payload.isUnscheduled) {
    // Dropped a scheduled task onto another project lane -> move project!
    if (payload.sourceProjectKey !== projectKey) {
      const nextProjectName = projectKey === '__ungrouped__' ? '' : projectKey;
      emit('update', taskId, { projectName: nextProjectName });
    }
    return;
  }

  // Dropped an unscheduled task onto a day cell -> schedule it AND optionally adopt target project
  const patch: TodoPatch = { startDate: dayIso, dueDate: dayIso };
  if (projectKey !== '__ungrouped__' && payload?.sourceProjectKey !== projectKey) {
    patch.projectName = projectKey;
  }
  emit('update', taskId, patch);
}

function quickScheduleTask(taskId: string, dayOffset: number): void {
  const targetIso = addDays(props.sampleDay, dayOffset);
  emit('update', taskId, { startDate: targetIso, dueDate: targetIso });
}

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  nextTick(() => {
    if (scrollEl.value) {
      syncScrollIndices(scrollEl.value.scrollLeft, scrollEl.value.clientWidth);
      resizeObserver = new ResizeObserver(() => {
        if (scrollEl.value) syncScrollIndices(scrollEl.value.scrollLeft, scrollEl.value.clientWidth);
      });
      resizeObserver.observe(scrollEl.value);
    }
    scrollToDate(props.sampleDay, scaleCfg.value.anchorPadDays, false);
  });
});

watch(
  () => props.sampleDay,
  (day) => {
    bufferAnchor.value = day;
  },
);

onUnmounted(() => {
  cleanupDragListeners();
  resizeObserver?.disconnect();
});
</script>

<template>
  <div class="tl-shell">
    <!-- 主时间轴卡片（自带头部概览 + 项目图例 + 左右可滑动甘特画布，截图即是一张完整项目排期图） -->
    <section class="card tl-board">
      <!-- 顶部展示级排期摘要与控制栏 -->
      <div class="tl-card-head">
        <div class="tl-head-top">
          <div class="tl-head-title-wrap">
            <div class="tl-head-title-row">
              <h2>{{ tr('todos.timelineTitle') }}</h2>
              <span class="tl-range-badge">{{ visibleRangeLabel }}</span>
            </div>
            <div class="tl-kpi-row">
              <span class="tl-kpi-pill">{{ tr('todos.kpiProjects', { n: kpiStats.projectCount }) }}</span>
              <span class="tl-kpi-pill active">{{ tr('todos.kpiActive', { n: kpiStats.active }) }}</span>
              <span class="tl-kpi-pill done">{{ tr('todos.kpiDone', { n: kpiStats.done }) }}</span>
              <span v-if="kpiStats.overdue > 0" class="tl-kpi-pill overdue">
                {{ tr('todos.kpiOverdue', { n: kpiStats.overdue }) }}
              </span>
            </div>
          </div>

          <div class="tl-head-controls">
            <div class="tl-nav-group">
              <button type="button" class="btn tl-nav-btn" aria-label="Previous" @click="shiftWindow(-1)">‹</button>
              <button type="button" class="btn tl-nav-btn tl-today-btn" @click="jumpToday">{{ tr('todos.jumpToday') }}</button>
              <button type="button" class="btn tl-nav-btn" aria-label="Next" @click="shiftWindow(1)">›</button>
            </div>

            <div class="tl-scale-seg" role="group" aria-label="Timeline scale">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: scale === 'week' }"
                @click="setScale('week')"
              >{{ tr('todos.scaleWeek') }}</button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: scale === 'biweek' }"
                @click="setScale('biweek')"
              >{{ tr('todos.scaleBiweek') }}</button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: scale === 'month' }"
                @click="setScale('month')"
              >{{ tr('todos.scaleMonth') }}</button>
            </div>
          </div>
        </div>

        <!-- 项目色彩图例条（截图直出清晰色彩映射；点击可高亮定位该项目） -->
        <div v-if="projectGroups.length" class="tl-legend-strip">
          <div class="tl-legend-pills">
            <button
              v-for="grp in projectGroups"
              :key="`legend-${grp.key}`"
              type="button"
              class="tl-legend-pill"
              :class="{ active: highlightedProject === grp.key }"
              :style="{
                '--p-accent': grp.theme.accent,
                '--p-pill-bg': grp.theme.pillBg,
              }"
              @click="focusProjectLegend(grp)"
            >
              <i class="tl-legend-dot" aria-hidden="true"></i>
              <span>{{ grp.label }}</span>
              <small v-if="grp.rollup">{{ grp.rollup.doneCount }}/{{ grp.rollup.totalCount }}</small>
            </button>
          </div>
          <span class="tl-legend-hint">{{ tr('todos.dragProjectHint') }}</span>
        </div>
      </div>

      <!-- 横向可滚动甘特画布（左侧固定项目/任务列 + 右侧连续多周日历轴 + 底部清晰横向滚动条） -->
      <div
        v-if="projectGroups.length"
        ref="scrollEl"
        class="tl-scroll"
        @scroll="onScrollSync"
      >
        <div
          class="tl-canvas"
          :style="{
            '--tl-left-w': `${LEFT_COL_WIDTH}px`,
            '--tl-day-w': `${dayWidth}px`,
            '--tl-days': totalDays,
            '--tl-track-w': `${trackWidthPx}px`,
          }"
        >
          <!-- 双层日历表头：上层月份跨列 + 下层日期与星期 -->
          <div class="tl-header-row">
            <div class="tl-left-col tl-left-head" :class="{ scrolled: isHorizScrolled }">
              <span>{{ locale === 'en-US' ? 'Project / Task' : '项目 / 任务' }}</span>
              <small>{{ scheduledTodos.length }}</small>
            </div>

            <div class="tl-grid-header">
              <!-- 月份条 -->
              <div class="tl-month-row">
                <div
                  v-for="ms in monthSpans"
                  :key="ms.key"
                  class="tl-month-cell"
                  :style="{ width: `${ms.spanDays * dayWidth}px` }"
                >
                  <span>{{ ms.label }}</span>
                </div>
              </div>

              <!-- 日期行 -->
              <div class="tl-days-head">
                <div
                  v-for="day in dayColumns"
                  :key="day.iso"
                  class="tl-day-head"
                  :class="{
                    today: day.isToday,
                    weekend: day.isWeekend,
                    'month-start': day.isMonthStart,
                    'week-start': day.isMonday,
                    compact: scale === 'month',
                  }"
                >
                  <span class="tl-day-num">{{ day.dayNum }}</span>
                  <small class="tl-day-wk">{{ day.weekday }}</small>
                </div>
              </div>
            </div>
          </div>

          <!-- 项目分组与任务行 -->
          <div class="tl-body">
            <template v-for="grp in projectGroups" :key="grp.key">
              <!-- 项目分组头 + 项目级总排期汇总带（Rollup Ribbon） -->
              <div
                class="tl-group-row"
                :class="{
                  'drop-target': dropHoverProject === grp.key,
                  'is-highlighted': highlightedProject === grp.key,
                  'is-dimmed': Boolean(highlightedProject) && highlightedProject !== grp.key,
                }"
                :style="{
                  '--p-accent': grp.theme.accent,
                  '--p-header-bg': grp.theme.headerBg,
                  '--p-pill-bg': grp.theme.pillBg,
                  '--p-rollup-track': grp.theme.rollupTrack,
                  '--p-rollup-border': grp.theme.rollupBorder,
                }"
                @dragover="onProjectDragOver($event, grp.key)"
                @dragleave="onProjectDragLeave(grp.key)"
                @drop="onProjectDrop($event, grp.key)"
              >
                <button
                  type="button"
                  class="tl-left-col tl-group-btn"
                  :class="{ scrolled: isHorizScrolled }"
                  @click="toggleGroup(grp.key)"
                >
                  <span class="tl-group-stripe" aria-hidden="true"></span>
                  <span class="tl-group-caret" :class="{ collapsed: Boolean(collapsedGroups[grp.key]) }">▾</span>
                  <i class="tl-group-dot" aria-hidden="true"></i>
                  <b :class="{ muted: grp.isUngrouped }">{{ grp.label }}</b>
                  <span v-if="dropHoverProject === grp.key" class="tl-drop-badge">
                    {{
                      grp.isUngrouped
                        ? tr('todos.dropToUngrouped')
                        : tr('todos.dropIntoProject', { name: grp.label })
                    }}
                  </span>
                  <small v-else class="tl-group-count">
                    {{ grp.rollup ? `${grp.rollup.doneCount}/${grp.rollup.totalCount}` : grp.items.length }}
                  </small>
                </button>

                <div class="tl-grid-col tl-group-track">
                  <div
                    v-for="day in dayColumns"
                    :key="day.iso"
                    class="tl-cell"
                    :class="{
                      weekend: day.isWeekend,
                      today: day.isToday,
                      'month-start': day.isMonthStart,
                      'drop-hover': dropHoverDay?.dayIso === day.iso && dropHoverDay?.projectKey === grp.key,
                    }"
                    @dragover="onDayCellDragOver($event, day.iso, grp.key)"
                    @dragleave="onDayCellDragLeave(day.iso)"
                    @drop="onDayCellDrop($event, day.iso, grp.key)"
                  ></div>

                  <!-- 今日贯通竖线 -->
                  <div
                    v-if="todayLineLeftPx >= 0"
                    class="tl-today-line"
                    :style="{ left: `${todayLineLeftPx}px` }"
                    aria-hidden="true"
                  ></div>

                  <!-- 项目总跨度汇总条（方案 B：健康度着色 + 明确进度百分比与天数标注） -->
                  <div
                    v-if="grp.rollup?.visible && !grp.isUngrouped"
                    class="tl-rollup-wrap"
                    :style="{
                      left: `${grp.rollup.leftPx + 4}px`,
                      width: `${Math.max(20, grp.rollup.widthPx - 8)}px`,
                    }"
                    :title="`${grp.label}: ${tr('todos.rollupProgress', { pct: grp.rollup.pct, done: grp.rollup.doneCount, total: grp.rollup.totalCount })} (${grp.rollup.start} → ${grp.rollup.end})`"
                  >
                    <div class="tl-rollup-bar">
                      <div class="tl-rollup-fill" :style="{ width: `${grp.rollup.pct}%` }"></div>
                    </div>
                    <span class="tl-rollup-meta">
                      <b>{{ tr('todos.rollupProgress', { pct: grp.rollup.pct, done: grp.rollup.doneCount, total: grp.rollup.totalCount }) }}</b>
                      <span>· {{ formatShortDate(grp.rollup.start) }}–{{ formatShortDate(grp.rollup.end) }} · {{ tr('todos.daysUnit', { n: grp.rollup.spanDays }) }}</span>
                      <em v-if="grp.rollup.overdueCount > 0" class="tl-rollup-risk">
                        · {{ tr('todos.rollupOverdueTag') }}
                      </em>
                    </span>
                  </div>
                </div>
              </div>

              <!-- 项目下的任务行 -->
              <template v-if="!collapsedGroups[grp.key]">
                <div
                  v-for="todo in grp.items"
                  :key="todo.taskId"
                  class="tl-task-row"
                  :class="{
                    selected: drawerTaskId === todo.taskId,
                    done: todo.status === 'done',
                    'is-dragging-row': htmlDrag?.taskId === todo.taskId,
                    'drop-target-row': dropHoverProject === grp.key,
                    'is-dimmed': Boolean(highlightedProject) && highlightedProject !== grp.key,
                  }"
                  @dragover="onProjectDragOver($event, grp.key)"
                  @dragleave="onProjectDragLeave(grp.key)"
                  @drop="onProjectDrop($event, grp.key)"
                >
                  <!-- 左侧可拖拽任务名（拖拽可跨项目归类） -->
                  <div
                    class="tl-left-col tl-task-label"
                    :class="{ scrolled: isHorizScrolled }"
                    draggable="true"
                    @dragstart="onTaskRowDragStart($event, todo)"
                    @dragend="onHtmlDragEnd"
                  >
                    <span class="tl-drag-grip" aria-hidden="true" :title="tr('todos.dragProjectHint')">⋮⋮</span>
                    <button
                      type="button"
                      role="checkbox"
                      :aria-checked="todo.status === 'done'"
                      class="check small"
                      @click.stop="emit('toggle', todo)"
                    >
                      <i v-if="todo.status === 'done'" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path :d="ICON_PATHS.check" /></svg>
                      </i>
                    </button>
                    <button type="button" class="tl-task-title-btn" @click="openDrawer(todo.taskId)">
                      <span class="tl-left-title-text">{{ todo.title }}</span>
                      <span class="tl-left-right-meta">
                        <small v-if="todo.subtasks.length" class="tl-left-sub-pill">
                          {{ todo.subtasks.filter((s) => s.done).length }}/{{ todo.subtasks.length }}
                        </small>
                        <em
                          v-if="todo.status !== 'done' && (todo.priority === 'P0' || todo.priority === 'P1')"
                          class="prio-badge prio-compact"
                          :class="`prio-${todo.priority.toLowerCase()}`"
                        >{{ todo.priority }}</em>
                      </span>
                    </button>
                  </div>

                  <!-- 右侧甘特条块轨道 -->
                  <div class="tl-grid-col tl-track">
                    <div
                      v-for="day in dayColumns"
                      :key="day.iso"
                      class="tl-cell"
                      :class="{
                        weekend: day.isWeekend,
                        today: day.isToday,
                        'month-start': day.isMonthStart,
                        'drop-hover': dropHoverDay?.dayIso === day.iso && dropHoverDay?.projectKey === grp.key,
                      }"
                      @dragover.stop="onDayCellDragOver($event, day.iso, grp.key)"
                      @dragleave="onDayCellDragLeave(day.iso)"
                      @drop.stop="onDayCellDrop($event, day.iso, grp.key)"
                    ></div>

                    <!-- 今日贯通竖线 -->
                    <div
                      v-if="todayLineLeftPx >= 0"
                      class="tl-today-line"
                      :style="{ left: `${todayLineLeftPx}px` }"
                      aria-hidden="true"
                    ></div>

                    <!-- 可见区间条块 / 一体式单日精致胶囊 -->
                    <template v-if="getBarLayout(todo).visible">
                      <div
                        class="tl-bar"
                        :class="[
                          `bar-prio-${(todo.priority || 'P2').toLowerCase()}`,
                          {
                            'single-pill': getBarLayout(todo).isSingleDay,
                            overdue: getBarLayout(todo).isOverdue,
                            done: todo.status === 'done',
                            dragging: dragState?.taskId === todo.taskId,
                            narrow: getBarLayout(todo).narrowBar,
                            'clip-left': getBarLayout(todo).clippedLeft,
                            'clip-right': getBarLayout(todo).clippedRight,
                          },
                        ]"
                        :style="
                          getBarLayout(todo).isSingleDay
                            ? { left: `${getBarLayout(todo).leftPx}px` }
                            : { left: `${getBarLayout(todo).leftPx}px`, width: `${getBarLayout(todo).widthPx}px` }
                        "
                        :title="`${todo.title} (${getBarLayout(todo).start} → ${getBarLayout(todo).end})`"
                        @pointerdown="startBarDrag($event, todo, 'move')"
                      >
                        <!-- 多日卡片内嵌圆角左色条 -->
                        <span
                          v-if="!getBarLayout(todo).isSingleDay"
                          class="tl-bar-accent-pill"
                          aria-hidden="true"
                        ></span>

                        <!-- 底部进度色带 + 子任务完成占比底纹（仅多日活跃条块） -->
                        <div
                          v-if="!getBarLayout(todo).isSingleDay && getBarLayout(todo).subtaskPct > 0 && todo.status !== 'done'"
                          class="tl-bar-progress"
                          :style="{ width: `${getBarLayout(todo).subtaskPct}%` }"
                        ></div>
                        <div
                          v-if="!getBarLayout(todo).isSingleDay && getBarLayout(todo).subtaskPct > 0 && todo.status !== 'done'"
                          class="tl-bar-progress-edge"
                          :style="{ width: `${getBarLayout(todo).subtaskPct}%` }"
                        ></div>

                        <!-- 左缘调整开始日期把手 -->
                        <div
                          class="tl-handle tl-handle-left"
                          @pointerdown.stop="startBarDrag($event, todo, 'resize-left')"
                        ></div>

                        <!-- 单日一体式精致胶囊 或 宽多日精装卡片 -->
                        <span v-if="!getBarLayout(todo).narrowBar" class="tl-bar-text">
                          <i v-if="todo.status === 'done'" class="tl-done-circle" aria-hidden="true">✓</i>
                          <i v-else-if="getBarLayout(todo).isSingleDay" class="tl-milestone-dot" aria-hidden="true"></i>
                          <span class="tl-bar-name">{{ todo.title }}</span>
                          <span class="tl-bar-right-meta">
                            <em v-if="getBarLayout(todo).subtaskLabel" class="tl-bar-sub">
                              {{ getBarLayout(todo).subtaskLabel }}
                            </em>
                            <em v-else-if="getBarLayout(todo).spanDays > 1" class="tl-bar-dur">
                              {{ tr('todos.daysUnit', { n: getBarLayout(todo).spanDays }) }}
                            </em>
                            <em
                              v-if="todo.status !== 'done'"
                              class="prio-badge prio-on-bar"
                              :class="`prio-${(todo.priority || 'P2').toLowerCase()}`"
                            >{{ todo.priority || 'P2' }}</em>
                          </span>
                        </span>
                        <!-- 极窄多日条块（如月视图2天）：条内简洁天数 + 外置完整标题与右侧优先级 -->
                        <span v-else class="tl-bar-compact-inner">
                          <i v-if="todo.status === 'done'" class="tl-done-circle" aria-hidden="true">✓</i>
                          <span v-else class="tl-bar-mini-days">{{ tr('todos.daysUnit', { n: getBarLayout(todo).spanDays }) }}</span>
                        </span>

                        <!-- 右缘调整截止日期把手 -->
                        <div
                          class="tl-handle tl-handle-right"
                          @pointerdown.stop="startBarDrag($event, todo, 'resize-right')"
                        ></div>

                        <!-- 极窄多日条块的外置清晰标题 + 右侧 P0–P4 徽标 -->
                        <span v-if="getBarLayout(todo).narrowBar" class="tl-bar-ext-label">
                          <span class="tl-bar-ext-title">{{ todo.title }}</span>
                          <em v-if="getBarLayout(todo).subtaskLabel" class="tl-bar-ext-sub">
                            {{ getBarLayout(todo).subtaskLabel }}
                          </em>
                          <em
                            v-if="todo.status !== 'done'"
                            class="prio-badge prio-compact"
                            :class="`prio-${(todo.priority || 'P2').toLowerCase()}`"
                          >{{ todo.priority || 'P2' }}</em>
                        </span>

                        <!-- 拖拽实时日期提示气泡 -->
                        <div v-if="dragState?.taskId === todo.taskId && dragState.moved" class="tl-drag-tip">
                          {{
                            dragState.previewStart === dragState.previewEnd
                              ? formatShortDate(dragState.previewEnd)
                              : `${formatShortDate(dragState.previewStart)} → ${formatShortDate(dragState.previewEnd)}`
                          }}
                        </div>
                      </div>
                    </template>

                    <!-- 落在当前缓存外的远期任务：一键跳转 -->
                    <button
                      v-else-if="getBarLayout(todo).offLeft"
                      type="button"
                      class="tl-offscreen left"
                      @click="scrollToDate(getBarLayout(todo).start, 2, true)"
                    >
                      ← {{ formatShortDate(getBarLayout(todo).end) }}
                    </button>
                    <button
                      v-else-if="getBarLayout(todo).offRight"
                      type="button"
                      class="tl-offscreen right"
                      @click="scrollToDate(getBarLayout(todo).start, 2, true)"
                    >
                      {{ formatShortDate(getBarLayout(todo).start) }} →
                    </button>
                  </div>
                </div>
              </template>
            </template>

            <!-- 当拖拽已分组任务且当前没有「未分组」行时，显示临时移出项目放置区 -->
            <div
              v-if="showTempUngroupedDrop"
              class="tl-ungroup-drop-bar"
              :class="{ active: dropHoverProject === '__ungrouped__' }"
              @dragover="onProjectDragOver($event, '__ungrouped__')"
              @dragleave="onProjectDragLeave('__ungrouped__')"
              @drop="onProjectDrop($event, '__ungrouped__')"
            >
              <span>{{ tr('todos.dropToUngrouped') }}</span>
            </div>
          </div>
        </div>
      </div>

      <p v-else class="empty" style="padding: 32px 18px; text-align: center">
        {{ tr('todos.timelineEmpty') }}
      </p>
    </section>

    <!-- 底部可折叠「待排期」任务池（无日期任务可拖入任意日期格或项目行，也可一键排入） -->
    <section v-if="unscheduledTodos.length" class="card tl-unscheduled">
      <div class="tl-unsched-head">
        <button type="button" class="tl-unsched-toggle" @click="unscheduledOpen = !unscheduledOpen">
          <span class="tl-group-caret" :class="{ collapsed: !unscheduledOpen }">▾</span>
          <b>{{ tr('todos.unscheduledTitle') }}</b>
          <em class="num">{{ unscheduledTodos.length }}</em>
          <small>{{ tr('todos.unscheduledHint') }}</small>
        </button>
      </div>

      <div v-if="unscheduledOpen" class="tl-unsched-grid">
        <div
          v-for="todo in unscheduledTodos"
          :key="todo.taskId"
          class="tl-unsched-chip"
          draggable="true"
          @dragstart="onUnscheduledDragStart($event, todo)"
          @dragend="onHtmlDragEnd"
        >
          <span class="tl-drag-grip" aria-hidden="true">⋮⋮</span>
          <button type="button" class="tl-unsched-title" @click="openDrawer(todo.taskId)">
            <span>{{ todo.title }}</span>
            <small v-if="todo.projectName" class="tl-unsched-proj">{{ todo.projectName }}</small>
            <em
              class="prio-badge prio-compact"
              :class="`prio-${(todo.priority || 'P2').toLowerCase()}`"
            >{{ todo.priority || 'P2' }}</em>
          </button>
          <div class="tl-unsched-actions">
            <button type="button" class="chip-btn" @click="quickScheduleTask(todo.taskId, 0)">
              {{ tr('todos.scheduleToday') }}
            </button>
            <button type="button" class="chip-btn" @click="quickScheduleTask(todo.taskId, 1)">
              {{ tr('todos.scheduleTomorrow') }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 右侧滑出轻盈详情抽屉（复用 TodoDetailEditor） -->
    <div v-if="drawerTask" class="tl-drawer-backdrop" @click="closeDrawer">
      <aside class="card tl-drawer" @click.stop>
        <TodoDetailEditor
          :task="drawerTask"
          :all-todos="allTodos"
          :all-tags="allTags"
          :existing-projects="existingProjects"
          :vault-project-suggestions="vaultProjectSuggestions"
          :sample-day="sampleDay"
          :locale="locale"
          show-close-button
          @update="(id, patch) => emit('update', id, patch)"
          @toggle="(t) => emit('toggle', t)"
          @defer="(id, p) => emit('defer', id, p)"
          @delete="(id) => emit('delete', id)"
          @add-subtask="(id, title) => emit('addSubtask', id, title)"
          @attach-subtask="(pId, sId) => emit('attachSubtask', pId, sId)"
          @create-parent="(sId, title) => emit('createParent', sId, title)"
          @promote-subtask="(sId) => emit('promoteSubtask', sId)"
          @select-task="(id) => openDrawer(id)"
          @toggle-subtask="(sId) => emit('toggleSubtask', sId)"
          @delete-subtask="(sId) => emit('deleteSubtask', sId)"
          @reorder-subtasks="(id, ids) => emit('reorderSubtasks', id, ids)"
          @close="closeDrawer"
        />
      </aside>
    </div>
  </div>
</template>
