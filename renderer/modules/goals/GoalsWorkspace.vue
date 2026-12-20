<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  GOAL_HORIZONS, GOAL_STAGES, MILESTONE_STATUSES,
  type ApiResponse, type GoalChange, type GoalFields, type GoalOverview, type GoalRecord,
  type MilestoneFields, type MilestoneRecord, type WorkbenchDoc, type WorkbenchTodo,
} from '../../../contracts';
import GoalDocumentPicker from './GoalDocumentPicker.vue';
import { goalProgress, goalTasks } from './progress';

const props = defineProps<{
  overview?: GoalOverview;
  workspaceId: string;
  readOnly: boolean;
  goalId?: string;
  docs: WorkbenchDoc[];
  todos: WorkbenchTodo[];
  tr: (key: string, params?: Record<string, string | number>) => string;
  refresh: (workspaceId: string) => Promise<void>;
}>();
const emit = defineEmits<{
  select: [goalId: string];
  openDocument: [assetId: string];
}>();

const saving = ref(false);
const error = ref('');
const stale = ref(false);
const newGoalTitle = ref('');
let goalRequest: { title: string; id: string } | null = null;

const goals = computed(() => props.overview?.goals ?? []);
const active = computed(() => goals.value.find((goal) => goal.goalId === props.goalId) ?? goals.value[0]);
const editable = computed(() => Boolean(props.overview && props.workspaceId && !props.readOnly));
const markdownDocs = computed(() => props.docs.filter((doc) => doc.fileTypeCode === 'md' || doc.fileTypeCode === 'note'));
const docById = computed(() => new Map(markdownDocs.value.map((doc) => [doc.assetId, doc])));
const tasks = computed(() => goalTasks(props.todos));
const taskById = computed(() => new Map(tasks.value.map((task) => [task.taskId, task])));
const progress = computed(() => active.value && props.overview
  ? goalProgress(props.overview, props.todos).get(active.value.goalId) : undefined);
const focused = computed(() => Boolean(active.value && props.overview?.focusedGoalIds.includes(active.value.goalId)));
const linkedDocs = computed(() => props.overview?.documents.filter((link) => link.goalId === active.value?.goalId) ?? []);
const linkedTasks = computed(() => props.overview?.tasks.filter((link) => link.goalId === active.value?.goalId) ?? []);
const availableDocs = computed(() => {
  const used = new Set(linkedDocs.value.map((link) => link.assetId));
  return markdownDocs.value.filter((doc) => !used.has(doc.assetId));
});
const availableTasks = computed(() => {
  const used = new Set(linkedTasks.value.map((link) => link.taskId));
  return tasks.value.filter((task) => !used.has(task.taskId));
});
const chosenDoc = ref('');
const chosenTask = ref('');
const historyOpen = ref(false);
const history = ref<GoalChange[]>([]);
const historyError = ref('');
const historyLoading = ref(false);
const goalBase = ref<GoalRecord>();
const goalDraft = ref<GoalFields>();
const changeReason = ref('');

function fieldsOf(goal: GoalRecord): GoalFields {
  const { title, stage, horizon, dueDate, reasonDocId } = goal;
  return { title, stage, horizon, dueDate, reasonDocId };
}

function changes<T extends object>(draft: T, original: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const key of Object.keys(draft) as Array<keyof T>) {
    if (draft[key] !== original[key]) patch[key] = draft[key];
  }
  return patch;
}

watch(() => active.value?.goalId, () => {
  goalBase.value = goalDraft.value = undefined;
  chosenDoc.value = chosenTask.value = changeReason.value = '';
  if (active.value && active.value.goalId !== props.goalId) emit('select', active.value.goalId);
}, { immediate: true });

watch(
  [historyOpen, () => props.workspaceId, () => active.value?.goalId, () => active.value?.version],
  async ([open, , id], _, onCleanup) => {
    history.value = [];
    historyError.value = '';
    historyLoading.value = false;
    const api = window.oneark?.workbench;
    if (!open || !id || !api) return;
    let valid = true;
    onCleanup(() => { valid = false; });
    historyLoading.value = true;
    try {
      const response = await api.goalHistory(id);
      if (!valid) return;
      if (response.isSuccess && response.data) history.value = response.data;
      else historyError.value = response.errorMsg || props.tr('goals.loadError');
    } catch {
      if (valid) historyError.value = props.tr('goals.loadError');
    } finally {
      if (valid) historyLoading.value = false;
    }
  },
);

async function save<T>(action: () => Promise<ApiResponse<T>>): Promise<T | null> {
  if (saving.value || !editable.value) return null;
  const workspaceId = props.workspaceId;
  saving.value = true;
  error.value = '';
  stale.value = false;
  try {
    const response = await action();
    if (workspaceId !== props.workspaceId) return null;
    if (!response.isSuccess) {
      error.value = response.errorMsg || props.tr('goals.saveError');
      stale.value = response.errorCode === 'STALE_GOAL' || response.errorCode === 'STALE_MILESTONE';
      if (stale.value) await props.refresh(workspaceId);
      return null;
    }
    await props.refresh(workspaceId);
    return workspaceId === props.workspaceId ? response.data : null;
  } catch {
    if (workspaceId === props.workspaceId) error.value = props.tr('goals.saveError');
    return null;
  } finally {
    saving.value = false;
  }
}

async function addGoal() {
  const title = newGoalTitle.value.trim();
  const api = window.oneark?.workbench;
  if (!title || !api) return;
  if (goalRequest?.title !== title) goalRequest = { title, id: crypto.randomUUID() };
  const requestId = goalRequest.id;
  const saved = await save(() => api.createGoal({ title }, requestId));
  if (saved) {
    newGoalTitle.value = '';
    goalRequest = null;
    emit('select', saved.goalId);
  }
}

function editGoal() {
  if (!active.value) return;
  goalBase.value = active.value;
  goalDraft.value = fieldsOf(active.value);
  changeReason.value = '';
}

function rebaseGoal() {
  if (!goalBase.value || !goalDraft.value || !active.value) return;
  const patch = changes(goalDraft.value, fieldsOf(goalBase.value));
  goalBase.value = active.value;
  goalDraft.value = { ...fieldsOf(active.value), ...patch };
  stale.value = false;
  error.value = '';
}

async function saveGoal() {
  const base = goalBase.value;
  const draft = goalDraft.value;
  const api = window.oneark?.workbench;
  if (!base || !draft || !api) return;
  const patch = changes(draft, fieldsOf(base));
  if (await save(() => api.updateGoal({ goalId: base.goalId, expectedVersion: base.version, patch,
    changeReasonDocId: changeReason.value }))) {
    goalBase.value = goalDraft.value = undefined;
  }
}

async function setLink(kind: 'document' | 'task', targetId: string, linked: boolean) {
  const goalId = active.value?.goalId;
  const api = window.oneark?.workbench;
  if (!goalId || !targetId || !api) return;
  const result = await save(() => api.setGoalLink({ goalId, kind, targetId, linked }));
  if (result === true) {
    if (kind === 'document') chosenDoc.value = '';
    else chosenTask.value = '';
  }
}

async function toggleFocus() {
  const goalId = active.value?.goalId;
  const api = window.oneark?.workbench;
  if (goalId && api) await save(() => api.setGoalFocus(goalId, !focused.value));
}

async function importGoal() {
  const legacy = props.overview?.legacyGoal;
  const api = window.oneark?.workbench;
  if (!legacy || !api) return;
  const saved = await save(() => api.importLegacyGoal(legacy));
  if (saved) emit('select', saved.goalId);
}

const emptyMilestone = (): MilestoneFields => ({ title: '', goalId: null, dueDate: '', status: 'planned' });
const milestoneDraft = ref(emptyMilestone());
const milestoneBase = ref<MilestoneRecord>();
const milestoneAnchor = ref<HTMLElement | null>(null);
let milestoneRequest: { key: string; id: string } | null = null;
const latestMilestone = computed(() => props.overview?.milestones.find((row) => row.milestoneId === milestoneBase.value?.milestoneId));

function milestoneFields(record: MilestoneRecord): MilestoneFields {
  const { title, status, goalId, dueDate } = record;
  return { title, status, goalId, dueDate };
}

function editMilestone(record?: MilestoneRecord) {
  milestoneBase.value = record;
  milestoneDraft.value = record ? milestoneFields(record) : emptyMilestone();
  milestoneAnchor.value?.focus();
}

function rebaseMilestone() {
  if (!milestoneBase.value || !latestMilestone.value) return;
  const patch = changes(milestoneDraft.value, milestoneFields(milestoneBase.value));
  milestoneBase.value = latestMilestone.value;
  milestoneDraft.value = { ...milestoneFields(latestMilestone.value), ...patch };
  stale.value = false;
  error.value = '';
}

async function saveMilestone() {
  const api = window.oneark?.workbench;
  if (!api) return;
  const base = milestoneBase.value;
  const draft = { ...milestoneDraft.value };
  const key = JSON.stringify(draft);
  if (!base && milestoneRequest?.key !== key) milestoneRequest = { key, id: crypto.randomUUID() };
  const result = await save(() => base
    ? api.updateMilestone({ milestoneId: base.milestoneId, expectedVersion: base.version, patch: changes(draft, milestoneFields(base)) })
    : api.createMilestone(draft, milestoneRequest?.id));
  if (result) {
    milestoneDraft.value = emptyMilestone();
    milestoneBase.value = undefined;
    milestoneRequest = null;
  }
}

function docTitle(id: string) {
  return docById.value.get(id)?.title ?? props.tr(id ? 'goals.missingDocument' : 'goals.noValue');
}

function showDate(date: string) {
  return date || props.tr('goals.noValue');
}

function historyDate(timestamp: string) {
  return new Date(timestamp).toLocaleString();
}
</script>

<template>
  <div class="goals-workspace">
    <header class="hub-header">
      <div class="hub-header-left">
        <slot name="leading" />
        <h1>{{ tr('nav.goal') }}</h1>
      </div>
    </header>
    <p v-if="!overview || readOnly" class="hint">{{ tr('goals.noWorkspace') }}</p>

    <div v-if="error" class="goals-error" role="alert">
      <span>{{ error }}</span>
      <button v-if="stale" class="link" type="button" @click="refresh(workspaceId)">{{ tr('goals.refresh') }}</button>
    </div>

    <div class="goals-layout" :class="{ 'goals-layout-empty': !active }">
      <aside class="card goals-index">
        <form class="goals-add" data-goal-create @submit.prevent="addGoal">
          <input v-model="newGoalTitle" required :disabled="!editable || saving" :aria-label="tr('goals.title')"
            :placeholder="tr('goals.title')" />
          <button type="submit" class="btn primary" :disabled="!editable || saving || !newGoalTitle.trim()">{{ tr('goals.add') }}</button>
        </form>
        <ul v-if="goals.length" class="goals-list">
          <li v-for="row in goals" :key="row.goalId">
            <button type="button" :aria-current="active?.goalId === row.goalId ? 'true' : undefined" @click="emit('select', row.goalId)">
              <strong>{{ row.title }}</strong><small>{{ tr('goals.stage.' + row.stage) }}</small>
            </button>
          </li>
        </ul>
        <p v-else-if="overview" class="empty">{{ tr('goals.empty') }}</p>
        <details v-if="overview?.legacyGoal?.title" class="goals-legacy">
          <summary>{{ tr('goals.legacy') }}</summary>
          <p><strong>{{ overview.legacyGoal.title }}</strong></p>
          <p v-if="overview.legacyGoal.stage">{{ overview.legacyGoal.stage }}</p>
          <p v-if="overview.legacyGoal.nextStep">{{ overview.legacyGoal.nextStep }}</p>
          <p v-if="overview.legacyGoal.pendingNote">{{ overview.legacyGoal.pendingNote }}</p>
          <button v-if="docById.has(overview.legacyGoal.linkedDocId)" class="link" type="button"
            @click="emit('openDocument', overview.legacyGoal.linkedDocId)">{{ docTitle(overview.legacyGoal.linkedDocId) }}</button>
          <button v-if="!overview.legacyImported" class="btn" type="button" :disabled="!editable || saving"
            @click="importGoal">{{ tr('goals.import') }}</button>
        </details>
      </aside>

      <section v-if="active" class="card goal-detail" aria-labelledby="goal-detail-title">
        <div class="goals-detail-head">
          <div>
            <h2 id="goal-detail-title">{{ active.title }}</h2>
            <p class="goals-meta">
              <b>{{ tr('goals.stage.' + active.stage) }}</b>
              <span v-if="active.horizon">{{ tr('goals.horizon.' + active.horizon) }}</span>
              <time v-if="active.dueDate" :datetime="active.dueDate">{{ active.dueDate }}</time>
            </p>
          </div>
          <div class="goals-actions">
            <button class="btn" type="button" :disabled="!editable || saving" @click="toggleFocus">
              {{ tr(focused ? 'goals.unpin' : 'goals.pin') }}
            </button>
            <button v-if="!goalDraft" class="btn" type="button" :disabled="!editable || saving" @click="editGoal">
              {{ tr('goals.edit') }}
            </button>
          </div>
        </div>

        <form v-if="goalDraft" class="goals-edit" data-goal-edit @submit.prevent="saveGoal">
          <label class="goal-title-field"><span>{{ tr('goals.title') }}</span><input v-model="goalDraft.title" :disabled="saving" required /></label>
          <label><span>{{ tr('goals.stage') }}</span><select v-model="goalDraft.stage" :disabled="saving">
            <option v-for="stage in GOAL_STAGES" :key="stage" :value="stage">{{ tr('goals.stage.' + stage) }}</option>
          </select></label>
          <label><span>{{ tr('goals.horizon') }}</span><select v-model="goalDraft.horizon" :disabled="saving">
            <option v-for="horizon in GOAL_HORIZONS" :key="horizon" :value="horizon">
              {{ tr(horizon ? 'goals.horizon.' + horizon : 'goals.noValue') }}
            </option>
          </select></label>
          <label><span>{{ tr('goals.date') }}</span><input v-model="goalDraft.dueDate" type="date" :disabled="saving" /></label>
          <GoalDocumentPicker v-model="goalDraft.reasonDocId" :docs="markdownDocs" :tr="tr" :label="tr('goals.reason')" :disabled="saving" />
          <GoalDocumentPicker v-model="changeReason" :docs="markdownDocs" :tr="tr" :label="tr('goals.changeReason')" :disabled="saving" />
          <div v-if="goalBase?.version !== active.version" class="goals-conflict">
            <span>{{ tr('goals.conflict') }} {{ tr('goals.stage.' + active.stage) }} · {{ showDate(active.dueDate) }}</span>
            <button class="link" type="button" @click="rebaseGoal">{{ tr('goals.rebase') }}</button>
          </div>
          <div class="goals-actions">
            <button class="btn primary" type="submit" :disabled="saving || goalBase?.version !== active.version">{{ tr('btn.save') }}</button>
            <button class="btn" type="button" :disabled="saving" @click="goalDraft = undefined">{{ tr('goals.cancel') }}</button>
          </div>
        </form>
        <div v-else-if="active.reasonDocId" class="goals-reason">
          <span>{{ tr('goals.reason') }}</span>
          <button v-if="docById.has(active.reasonDocId)" type="button" class="link"
            @click="emit('openDocument', active.reasonDocId)">{{ docTitle(active.reasonDocId) }}</button>
          <small v-else>{{ tr('goals.missingDocument') }}</small>
        </div>

        <div class="goals-relations">
          <section>
            <h3>{{ tr('goals.evidence') }}</h3>
            <ul v-if="linkedDocs.length" class="goals-links">
              <li v-for="link in linkedDocs" :key="link.assetId">
                <button v-if="docById.has(link.assetId)" type="button" class="link" @click="emit('openDocument', link.assetId)">
                  {{ docTitle(link.assetId) }}
                </button>
                <span v-else>{{ link.title || tr('goals.documentPlaceholder') }}<small>{{ tr('goals.missingDocument') }}</small></span>
                <button type="button" class="link" :disabled="!editable || saving" @click="setLink('document', link.assetId, false)">
                  {{ tr('goals.remove') }}
                </button>
              </li>
            </ul>
            <form class="goals-link-form" data-goal-link-doc @submit.prevent="setLink('document', chosenDoc, true)">
              <GoalDocumentPicker v-model="chosenDoc" :docs="availableDocs" :tr="tr" :label="tr('goals.documentPlaceholder')"
                :disabled="!editable || saving" />
              <button type="submit" class="btn" :disabled="!editable || saving || !chosenDoc">{{ tr('goals.link') }}</button>
            </form>
          </section>
          <section>
            <h3>{{ tr('goals.tasks') }}</h3>
            <p v-if="progress?.tasksTotal" class="hint">{{ tr('goals.taskCount', { done: progress.tasksDone, total: progress.tasksTotal }) }}</p>
            <ul v-if="linkedTasks.length" class="goals-links">
              <li v-for="link in linkedTasks" :key="link.taskId">
                <span>{{ taskById.get(link.taskId)?.title ?? tr('goals.missingTask') }}
                  <small v-if="taskById.has(link.taskId)">{{ tr(taskById.get(link.taskId)?.status === 'cancelled'
                    ? 'todos.cancelled' : taskById.get(link.taskId)?.done ? 'todos.done' : 'todos.pending') }}</small>
                </span>
                <button type="button" class="link" :disabled="!editable || saving" @click="setLink('task', link.taskId, false)">
                  {{ tr('goals.remove') }}
                </button>
              </li>
            </ul>
            <form class="goals-link-form" data-goal-link-task @submit.prevent="setLink('task', chosenTask, true)">
              <label><span>{{ tr('goals.chooseTask') }}</span><select v-model="chosenTask" :disabled="!editable || saving">
                <option value="">{{ tr('goals.chooseTask') }}</option>
                <option v-for="task in availableTasks" :key="task.taskId" :value="task.taskId">{{ task.title }}</option>
              </select></label>
              <button type="submit" class="btn" :disabled="!editable || saving || !chosenTask">{{ tr('goals.link') }}</button>
            </form>
          </section>
        </div>

        <button class="link goals-history-toggle" type="button" :aria-expanded="historyOpen" @click="historyOpen = !historyOpen">
          {{ tr('goals.history') }}
        </button>
        <div v-if="historyOpen" class="goals-history" :aria-busy="historyLoading">
          <p v-if="historyError" role="alert">{{ historyError }}</p>
          <ol v-else>
            <li v-for="entry in history" :key="entry.version">
              <time :datetime="entry.changedAt">{{ historyDate(entry.changedAt) }}</time>
              <p v-if="!entry.before">{{ tr('goals.created') }} · {{ entry.after.title }}</p>
              <template v-else>
                <p v-if="entry.before.title !== entry.after.title">{{ entry.before.title }} → {{ entry.after.title }}</p>
                <p v-if="entry.before.stage !== entry.after.stage">{{ tr('goals.stage.' + entry.before.stage) }} → {{ tr('goals.stage.' + entry.after.stage) }}</p>
                <p v-if="entry.before.dueDate !== entry.after.dueDate">{{ showDate(entry.before.dueDate) }} → {{ showDate(entry.after.dueDate) }}</p>
                <p v-if="entry.before.horizon !== entry.after.horizon">
                  {{ tr(entry.before.horizon ? 'goals.horizon.' + entry.before.horizon : 'goals.noValue') }} →
                  {{ tr(entry.after.horizon ? 'goals.horizon.' + entry.after.horizon : 'goals.noValue') }}
                </p>
                <p v-if="entry.before.reasonDocId !== entry.after.reasonDocId">
                  <button v-if="docById.has(entry.before.reasonDocId)" type="button" class="link"
                    @click="emit('openDocument', entry.before.reasonDocId)">{{ docTitle(entry.before.reasonDocId) }}</button>
                  <span v-else>{{ docTitle(entry.before.reasonDocId) }}</span>
                  →
                  <button v-if="docById.has(entry.after.reasonDocId)" type="button" class="link"
                    @click="emit('openDocument', entry.after.reasonDocId)">{{ docTitle(entry.after.reasonDocId) }}</button>
                  <span v-else>{{ docTitle(entry.after.reasonDocId) }}</span>
                </p>
              </template>
              <button v-if="docById.has(entry.reasonDocId)" type="button" class="link" @click="emit('openDocument', entry.reasonDocId)">
                {{ docTitle(entry.reasonDocId) }}
              </button>
              <small v-else-if="entry.reasonDocId">{{ tr('goals.missingDocument') }}</small>
            </li>
          </ol>
        </div>
      </section>
    </div>

    <section class="card goals-milestones" aria-labelledby="goal-milestone-heading">
      <h2 id="goal-milestone-heading">{{ tr('goals.milestones') }}</h2>
      <p v-if="!overview?.milestones.length" class="hint">{{ tr('goals.milestoneEmpty') }}</p>
      <ul v-else class="goals-milestone-list">
        <li v-for="row in overview.milestones" :key="row.milestoneId">
          <div>
            <strong>{{ row.title }}</strong>
            <small>{{ tr('goals.milestone.' + row.status) }} · {{ goals.find(goal => goal.goalId === row.goalId)?.title || tr('goals.standalone') }}</small>
          </div>
          <time v-if="row.dueDate" :datetime="row.dueDate">{{ row.dueDate }}</time>
          <button type="button" class="link" :disabled="!editable || saving" @click="editMilestone(row)">{{ tr('goals.edit') }}</button>
        </li>
      </ul>
      <form class="goals-edit" data-milestone-edit @submit.prevent="saveMilestone">
        <label><span>{{ tr('goals.milestoneTitle') }}</span><input ref="milestoneAnchor" v-model="milestoneDraft.title" required
          :disabled="!editable || saving" /></label>
        <label><span>{{ tr('goals.milestoneGoal') }}</span><select v-model="milestoneDraft.goalId" :disabled="!editable || saving">
          <option :value="null">{{ tr('goals.standalone') }}</option>
          <option v-for="row in goals" :key="row.goalId" :value="row.goalId">{{ row.title }}</option>
        </select></label>
        <label><span>{{ tr('goals.date') }}</span><input v-model="milestoneDraft.dueDate" type="date" :disabled="!editable || saving" /></label>
        <label><span>{{ tr('goals.stage') }}</span><select v-model="milestoneDraft.status" :disabled="!editable || saving">
          <option v-for="status in MILESTONE_STATUSES" :key="status" :value="status">{{ tr('goals.milestone.' + status) }}</option>
        </select></label>
        <div v-if="milestoneBase && latestMilestone?.version !== milestoneBase.version" class="goals-conflict">
          <span>{{ tr('goals.conflict') }} {{ latestMilestone?.title }} · {{ showDate(latestMilestone?.dueDate ?? '') }}</span>
          <button class="link" type="button" @click="rebaseMilestone">{{ tr('goals.rebase') }}</button>
        </div>
        <div class="goals-actions">
          <button type="submit" class="btn primary" :disabled="!editable || saving || !milestoneDraft.title.trim()
            || Boolean(milestoneBase && latestMilestone?.version !== milestoneBase.version)">
            {{ tr(milestoneBase ? 'btn.save' : 'goals.milestoneAdd') }}
          </button>
          <button v-if="milestoneBase" type="button" class="btn" :disabled="saving" @click="editMilestone()">
            {{ tr('goals.cancel') }}
          </button>
        </div>
      </form>
    </section>

    <slot name="weekly-review" />
  </div>
</template>
