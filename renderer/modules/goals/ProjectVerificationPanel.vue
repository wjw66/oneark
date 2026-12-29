<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { LocaleCode, WorkbenchDoc } from '../../../contracts';
import type { ProjectVerification, ProjectVerificationCommand, ProjectVerificationView, ReadingReviewLink, VerificationDocument,
  VerificationOutcome, VerificationReviewReason } from '../../../contracts/project-verification';

const props = defineProps<{
  projectPath: string;
  docs: WorkbenchDoc[];
  locale: LocaleCode;
  readOnly: boolean;
  sourceRequest: { id: string; claim?: string; readingReview?: ReadingReviewLink } | null;
}>();
const emit = defineEmits<{
  loaded: [projectPath: string, rows: ProjectVerificationView[] | null];
  'open-doc': [id: string];
  'open-reading-review': [link: ReadingReviewLink];
}>();
const en = computed(() => props.locale === 'en-US');
const tr = (zh: string, english: string) => en.value ? english : zh;
const records = ref<ProjectVerificationView[]>([]);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const createDraft = ref<{ sourceId: string; claim: string; criterion: string; readingReview?: ReadingReviewLink }>();
const claimInput = ref<HTMLInputElement>();
const outcomeDraft = ref<{
  id: string; version: number; outcome: VerificationOutcome | ''; observation: string; evidence: string; evidenceDocId: string;
}>();
const available = computed(() => new Map(props.docs.map(doc => [doc.assetId, doc])));
const docs = computed(() => [...props.docs].sort((a, b) => a.relPath.localeCompare(b.relPath)));
let live = true;
let activeLoad = 0;
let request: { body: string; id: string } | undefined;

function beginCreate(sourceId = '') {
  if (props.readOnly || saving.value) return;
  if (createDraft.value && sourceId) {
    createDraft.value.sourceId = sourceId;
    createDraft.value.readingReview = undefined;
  }
  else createDraft.value = { sourceId, claim: '', criterion: '' };
  outcomeDraft.value = undefined;
  error.value = '';
  void nextTick(() => claimInput.value?.focus());
}

watch(() => props.sourceRequest, source => {
  if (!source || !available.value.has(source.id) || props.readOnly || saving.value) return;
  beginCreate(source.id);
  if (createDraft.value && source.readingReview) {
    createDraft.value.claim = source.claim ?? '';
    createDraft.value.readingReview = source.readingReview;
  }
}, { immediate: true });

async function refresh() {
  const load = ++activeLoad;
  loading.value = true;
  error.value = '';
  emit('loaded', props.projectPath, null);
  try {
    const result = await window.oneark?.workbench.listProjectVerifications(props.projectPath);
    if (!live || load !== activeLoad) return;
    if (!result?.isSuccess || !result.data) throw Error(result?.errorMsg || tr('读取验证记录失败。', 'Could not load checks.'));
    const priority = (entry: ProjectVerificationView) =>
      entry.reviewReasons.length || entry.status === 'pending' ? 0 : entry.status === 'failed' ? 1 : 2;
    records.value = result.data.sort((a, b) => priority(a) - priority(b) || b.updatedAt.localeCompare(a.updatedAt));
    emit('loaded', props.projectPath, records.value);
  } catch (issue) {
    if (live && load === activeLoad) error.value = issue instanceof Error ? issue.message : String(issue);
  } finally {
    if (live && load === activeLoad) loading.value = false;
  }
}

onMounted(refresh);
onBeforeUnmount(() => { live = false; });
watch(() => props.docs, refresh);

function closeDraft() {
  createDraft.value = undefined;
  outcomeDraft.value = undefined;
  request = undefined;
}

function beginOutcome(entry: ProjectVerification) {
  if (props.readOnly || saving.value) return;
  createDraft.value = undefined;
  outcomeDraft.value = { id: entry.id, version: entry.version, outcome: '', observation: '', evidence: '', evidenceDocId: '' };
  error.value = '';
}

async function save(input: ProjectVerificationCommand) {
  if (props.readOnly || saving.value || loading.value) return;
  const body = JSON.stringify(input);
  if (request?.body !== body) request = { body, id: crypto.randomUUID() };
  saving.value = true;
  error.value = '';
  try {
    const result = await window.oneark?.workbench.updateProjectVerification(input, request.id);
    if (!live) return;
    if (!result?.isSuccess) throw Error(result?.errorMsg || tr('保存验证记录失败。', 'Could not save the check.'));
    if (input.action !== 'reopen') closeDraft();
    await refresh();
  } catch (issue) {
    if (live) error.value = issue instanceof Error ? issue.message : String(issue);
  } finally {
    if (live) saving.value = false;
  }
}

function create() {
  const draft = createDraft.value;
  if (draft) void save({ action: 'create', projectPath: props.projectPath, ...draft,
    readingReview: draft.readingReview ? { ...draft.readingReview } : undefined });
}

function record() {
  const draft = outcomeDraft.value;
  if (draft?.outcome) void save({ action: 'record', projectPath: props.projectPath, ...draft, outcome: draft.outcome });
}

function reopen(entry: ProjectVerification) {
  void save({ action: 'reopen', projectPath: props.projectPath, id: entry.id, version: entry.version });
}

const statusLabel = (status: ProjectVerification['status']) => ({
  pending: tr('待验证', 'Pending'), passed: tr('已通过', 'Passed'), failed: tr('未通过', 'Failed'),
})[status];

const reviewReason = (reason: VerificationReviewReason) => ({
  source_changed: tr('来源已更新', 'Source changed'), source_missing: tr('来源暂不可用', 'Source unavailable'),
  evidence_changed: tr('证据文件已更新', 'Evidence file changed'), evidence_missing: tr('证据文件暂不可用', 'Evidence file unavailable'),
})[reason];

const docLabel = (doc: VerificationDocument) => available.value.get(doc.assetId)?.title || doc.title;
</script>

<template>
  <section class="project-verification" aria-labelledby="project-verification-title">
    <div class="head">
      <h3 id="project-verification-title">{{ tr('验证跟踪', 'Verification') }}</h3>
      <div class="flex">
        <button type="button" class="btn" :disabled="loading || saving" @click="refresh">{{ tr('刷新验证记录', 'Refresh checks') }}</button>
        <button v-if="!readOnly" type="button" class="btn" :disabled="loading || saving" @click="beginCreate()">
          {{ tr('登记待验证', 'Add a check') }}
        </button>
      </div>
    </div>
    <p v-if="error" role="alert" class="favorites-error">{{ error }}</p>
    <form v-if="createDraft" class="project-verification-form" @submit.prevent="create">
      <fieldset :disabled="readOnly">
        <label>{{ tr('来源记录', 'Source record') }}
          <select id="verification-source" v-model="createDraft.sourceId" :disabled="!!createDraft.readingReview" required>
            <option value="" disabled>{{ tr('选择项目内的回归记录或复盘', 'Choose a regression record or review') }}</option>
            <option v-for="doc in docs" :key="doc.assetId" :value="doc.assetId">{{ doc.relPath }}</option>
          </select>
        </label>
        <label>{{ tr('待验证结论', 'Claim to verify') }}<input id="verification-claim" ref="claimInput" v-model="createDraft.claim" maxlength="240" required /></label>
        <label>{{ tr('验证方法与通过条件', 'Method and acceptance criteria') }}
          <textarea id="verification-criterion" v-model="createDraft.criterion" rows="2" maxlength="1500" required />
        </label>
        <div class="flex">
          <button type="submit" class="btn primary" :disabled="saving || readOnly">{{ tr('保存待验证', 'Save check') }}</button>
          <button type="button" class="btn" @click="closeDraft">{{ tr('取消', 'Cancel') }}</button>
        </div>
      </fieldset>
    </form>
    <p v-if="!records.length && !loading && !error" class="project-weekly-note">
      {{ tr('暂无验证记录。可从回归记录或复盘中登记待验证结论。', 'No checks yet. Add one from a regression record or review.') }}
    </p>
    <ul v-if="records.length" class="project-verification-list">
      <li v-for="entry in records" :key="entry.id">
        <div class="head">
          <b>{{ entry.claim }}</b>
          <small v-if="entry.reviewReasons.length && entry.status !== 'pending'" class="rev-status-chip st-pending">
            {{ tr('待复核', 'Needs review') }}
          </small>
          <small v-else class="rev-status-chip" :class="{ 'st-pending': entry.status === 'pending', 'st-accepted': entry.status === 'passed', 'st-conflict': entry.status === 'failed' }">
            {{ statusLabel(entry.status) }}
          </small>
        </div>
        <p v-if="entry.reviewReasons.length" class="project-weekly-note">{{ entry.reviewReasons.map(reviewReason).join(' · ') }}</p>
        <p>{{ entry.criterion }}</p>
        <button v-if="available.has(entry.source.assetId)" class="link" type="button" @click="emit('open-doc', entry.source.assetId)">
          {{ tr('查看来源', 'Open source') }} · {{ docLabel(entry.source) }}
        </button>
        <small v-else>{{ tr('来源暂不可用', 'Source unavailable') }} · {{ entry.source.relPath }}</small>
        <button v-for="link in entry.readingReviews ?? []" :key="link.attemptId" type="button" class="link"
          @click="emit('open-reading-review', link)">{{ tr('查看本轮回顾', 'Open reading review') }}</button>
        <div v-if="!readOnly" class="flex project-verification-controls">
          <button v-if="entry.status === 'pending'" type="button" class="btn" :disabled="saving || loading" @click="beginOutcome(entry)">
            {{ tr('录入实测结果', 'Record outcome') }}
          </button>
          <button v-else type="button" class="btn" :disabled="saving || loading" @click="reopen(entry)">
            {{ tr('重新验证', 'Reopen check') }}
          </button>
        </div>
        <form v-if="outcomeDraft?.id === entry.id" class="project-verification-form" @submit.prevent="record">
          <fieldset :disabled="readOnly">
            <label>{{ tr('验证结论', 'Outcome') }}
              <select id="verification-outcome" v-model="outcomeDraft.outcome" required>
                <option value="" disabled>{{ tr('选择结论', 'Choose outcome') }}</option>
                <option value="passed">{{ statusLabel('passed') }}</option>
                <option value="failed">{{ statusLabel('failed') }}</option>
              </select>
            </label>
            <label>{{ tr('实际结果', 'Observation') }}
              <textarea id="verification-observation" v-model="outcomeDraft.observation" rows="2" maxlength="1500" required />
            </label>
            <label>{{ tr('证据链接、运行编号或可核对的位置', 'Evidence link, run ID, or location') }}
              <input id="verification-evidence" v-model="outcomeDraft.evidence" maxlength="1000" :required="!outcomeDraft.evidenceDocId" />
            </label>
            <label>{{ tr('或选择项目内证据文件', 'Or choose a project evidence file') }}
              <select id="verification-evidence-file" v-model="outcomeDraft.evidenceDocId">
                <option value="">{{ tr('未选择', 'None selected') }}</option>
                <option v-for="doc in docs" :key="doc.assetId" :value="doc.assetId">{{ doc.relPath }}</option>
              </select>
            </label>
            <div class="flex">
              <button type="submit" class="btn primary" :disabled="saving || readOnly">{{ tr('保存实测结果', 'Save outcome') }}</button>
              <button type="button" class="btn" @click="closeDraft">{{ tr('取消', 'Cancel') }}</button>
            </div>
          </fieldset>
        </form>
        <details v-if="entry.attempts.length" :open="entry.attempts.length === 1">
          <summary>{{ tr('验证历史', 'Attempt history') }} · {{ entry.attempts.length }}</summary>
          <ol reversed>
            <li v-for="(attempt, index) in entry.attempts.slice().reverse()" :key="entry.attempts.length - index">
              <b>{{ statusLabel(attempt.outcome) }}</b> · <time :datetime="attempt.recordedAt">{{ new Date(attempt.recordedAt).toLocaleString(locale) }}</time>
              <p>{{ attempt.observation }}</p>
              <small v-if="attempt.evidence">{{ attempt.evidence }}</small>
              <template v-if="attempt.evidenceDocument">
                <button v-if="available.has(attempt.evidenceDocument.assetId)" type="button" class="link"
                  @click="emit('open-doc', attempt.evidenceDocument.assetId)">{{ docLabel(attempt.evidenceDocument) }}</button>
                <small v-else>{{ attempt.evidenceDocument.relPath }}</small>
              </template>
            </li>
          </ol>
        </details>
      </li>
    </ul>
  </section>
</template>
