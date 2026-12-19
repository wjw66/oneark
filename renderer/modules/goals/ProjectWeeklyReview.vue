<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { GoalOverview, LocaleCode, WorkbenchDoc, WorkbenchTodo } from '../../../contracts';
import type { ProjectVerificationView, ReadingReviewLink } from '../../../contracts/project-verification';
import { buildProjectReviewTask, confirmedProjectResults, formatConfirmedProjectResults, projectWeekReview,
  REVIEW_LIST_LIMIT, reviewProjects } from '../../../core/modules/goals/project-review';
import ProjectVerificationPanel from './ProjectVerificationPanel.vue';

const props = defineProps<{
  vaultPath: string;
  today: string;
  docs: WorkbenchDoc[];
  todos: WorkbenchTodo[];
  goals?: GoalOverview;
  locale: LocaleCode;
  readOnly: boolean;
  verificationRequest?: { projectPath: string; sourceId: string; claim: string; link: ReadingReviewLink };
}>();
const emit = defineEmits<{
  'open-doc': [id: string];
  'open-task': [id: string];
  'queue-reading': [id: string];
  'open-reading-review': [link: ReadingReviewLink];
  'verification-request-used': [];
  notify: [text: string, tone?: 'error'];
}>();

const en = computed(() => props.locale === 'en-US');
const projects = computed(() => reviewProjects(props.docs, props.todos));
const selectedKey = defineModel<string>('projectKey', { required: true });
const date = defineModel<string>('date', { required: true });
const selectedDate = computed({ get: () => date.value || props.today, set: value => { date.value = value; } });
const selected = computed(() => projects.value.find(project => project.key === selectedKey.value));
const review = computed(() => selected.value ? projectWeekReview(selected.value, selectedDate.value, props.goals) : null);
const verificationRecords = ref<ProjectVerificationView[] | null>(null);
const confirmedResults = computed(() => confirmedProjectResults(verificationRecords.value ?? []));
const verificationSource = ref<{ id: string; claim?: string; readingReview?: ReadingReviewLink } | null>(null);
watch(() => selected.value?.path, () => {
  verificationRecords.value = null;
  verificationSource.value = null;
}, { flush: 'sync' });
watch(() => props.verificationRequest, request => {
  if (request && selected.value?.path === request.projectPath) {
    verificationSource.value = { id: request.sourceId, claim: request.claim, readingReview: request.link };
    emit('verification-request-used');
  }
}, { immediate: true });
const canCopy = computed(() => Boolean(review.value && (!selected.value?.path || verificationRecords.value !== null) &&
  (review.value.completed.length || review.value.open.length || review.value.evidence.length ||
    review.value.linkedGoals.length || review.value.reports.length || verificationRecords.value?.length)));

function verificationLoaded(projectPath: string, rows: ProjectVerificationView[] | null) {
  if (projectPath === selected.value?.path) verificationRecords.value = rows;
}

async function copyReview() {
  if (!selected.value || !review.value || !canCopy.value) return;
  try {
    await navigator.clipboard.writeText(buildProjectReviewTask(
      props.vaultPath, selected.value, review.value, en.value, props.readOnly, verificationRecords.value ?? [],
    ));
    emit('notify', en.value ? 'Project review copied. Paste it into an Agent with access to this vault.' :
      '已复制项目复盘任务。粘贴给能访问当前知识库的 Agent。');
  } catch {
    emit('notify', en.value ? 'Could not copy the review.' : '复制项目复盘任务失败。', 'error');
  }
}

async function copyConfirmed() {
  if (!selected.value || !confirmedResults.value.length) return;
  try {
    await navigator.clipboard.writeText(formatConfirmedProjectResults(selected.value.name, confirmedResults.value, en.value));
    emit('notify', en.value ? 'Verified evidence copied.' : '已复制通过项的证据清单。');
  } catch {
    emit('notify', en.value ? 'Could not copy the evidence.' : '复制证据清单失败。', 'error');
  }
}
</script>

<template>
  <details class="card act-section project-weekly-review" :open="Boolean(selected)">
    <summary>{{ en ? 'Weekly project review' : '项目周复盘' }}</summary>
    <p v-if="!projects.length" class="empty">{{ en ? 'Add project files or assign a task to a project to start.' : '添加项目资料，或把待办归到一个项目后开始。' }}</p>
    <template v-else>
      <div class="project-weekly-filters">
        <label>
          {{ en ? 'Project' : '项目' }}
          <select id="project-review-name" v-model="selectedKey">
            <option value="" disabled>{{ en ? 'Choose a project' : '选择项目' }}</option>
            <option v-for="project in projects" :key="project.key" :value="project.key">
              {{ project.path || `${project.name} · ${en ? 'Task group' : '待办分组'}` }}
            </option>
          </select>
        </label>
        <label>
          {{ en ? 'A date in the review week' : '复盘周中的任意日期' }}
          <input id="project-review-date" v-model="selectedDate" type="date">
        </label>
        <button type="button" class="btn primary" :disabled="!canCopy" @click="copyReview">
          {{ en ? 'Copy weekly review task' : '复制项目复盘任务' }}
        </button>
        <button v-if="selected?.path" type="button" class="btn" :disabled="!confirmedResults.length" @click="copyConfirmed">
          {{ en ? 'Copy verified evidence' : '复制已验证证据' }}
        </button>
      </div>
      <template v-if="review">
        <p class="project-weekly-period">{{ review.week.start }} {{ en ? 'to' : '至' }} {{ review.week.end }}</p>
        <div class="project-weekly-columns">
          <section>
            <h3>{{ en ? 'Completed that week' : '该周完成' }} <small>{{ review.completed.length }}</small></h3>
            <ul v-if="review.completed.length">
              <li v-for="task in review.completed.slice(0, REVIEW_LIST_LIMIT)" :key="task.taskId">
                <button class="link" type="button" @click="emit('open-task', task.taskId)">{{ task.title }}</button>
                <time :datetime="task.day">{{ task.day }}</time>
              </li>
            </ul>
          </section>
          <section>
            <h3>{{ en ? 'Currently open' : '当前未完成' }} <small>{{ review.open.length }}</small></h3>
            <ul v-if="review.open.length">
              <li v-for="task in review.open.slice(0, REVIEW_LIST_LIMIT)" :key="task.taskId">
                <button class="link" type="button" @click="emit('open-task', task.taskId)">{{ task.title }}</button>
                <time v-if="task.dueDate" :datetime="task.dueDate">{{ task.dueDate }}</time>
              </li>
            </ul>
          </section>
          <section>
            <h3>{{ en ? 'Evidence candidates' : '证据候选' }} <small>{{ review.evidence.length }}</small></h3>
            <ul v-if="review.evidence.length">
              <li v-for="doc in review.evidence.slice(0, REVIEW_LIST_LIMIT)" :key="doc.assetId">
                <button class="link" type="button" :title="doc.relPath" @click="emit('open-doc', doc.assetId)">{{ doc.title }}</button>
                <button v-if="!readOnly" class="link" type="button" @click="verificationSource = { id: doc.assetId }">
                  {{ en ? 'Track a result' : '跟进验证' }}
                </button>
                <button v-if="!readOnly" class="link" type="button" @click="emit('queue-reading', doc.assetId)">
                  {{ en ? 'Add to reading review' : '加入重点回顾' }}
                </button>
              </li>
            </ul>
          </section>
        </div>
        <p v-if="Math.max(review.completed.length, review.open.length, review.evidence.length) > REVIEW_LIST_LIMIT" class="project-weekly-note">
          {{ en ? `Showing up to ${REVIEW_LIST_LIMIT} items per list.` : `每组显示并交接前 ${REVIEW_LIST_LIMIT} 条。` }}
        </p>
        <p v-if="review.linkedGoals.length" class="project-weekly-note">
          {{ en ? 'Linked goals' : '关联目标' }} · {{ review.linkedGoals.slice(0, REVIEW_LIST_LIMIT).map(goal => goal.title).join('、') }}
        </p>
        <p v-if="review.reports.length" class="project-weekly-note">
          {{ review.reports.length > 1 ? (en ? 'Multiple existing reports' : '发现多份同周复盘') : (en ? 'Existing report' : '已有复盘') }}
          <span v-for="report in review.reports" :key="report.assetId">
            <button class="link" type="button" :title="report.relPath" @click="emit('open-doc', report.assetId)">{{ report.relPath }}</button>
            <button v-if="!readOnly" class="link" type="button" @click="verificationSource = { id: report.assetId }">
              {{ en ? 'Track a result' : '跟进验证' }}
            </button>
          </span>
        </p>
        <p v-if="!canCopy && (!selected?.path || verificationRecords !== null)" class="empty">
          {{ en ? 'No relevant records in this period.' : '该周没有可交接的记录。' }}
        </p>
      </template>
      <ProjectVerificationPanel
        v-if="selected?.path" :key="selected.path"
        :project-path="selected.path" :docs="selected.docs" :locale="locale" :read-only="readOnly"
        :source-request="verificationSource"
        @loaded="verificationLoaded" @open-doc="id => emit('open-doc', id)"
        @open-reading-review="link => emit('open-reading-review', link)"
      />
    </template>
  </details>
</template>
