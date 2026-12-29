<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { LocaleCode, WorkbenchDoc } from '../../../contracts';
import { projectDocumentFolder, type ReadingReviewLink } from '../../../contracts/project-verification';
import { readingReviewDueDate, type ReadingReviewCommand, type ReadingReviewFeedback,
  type ReadingReviewView } from '../../../contracts/reading-review';

const props = defineProps<{
  vaultPath: string;
  today: string;
  locale: LocaleCode;
  readOnly: boolean;
  docs: WorkbenchDoc[];
  request: { id: string; attemptId?: string } | null;
}>();
const emit = defineEmits<{
  'open-doc': [id: string];
  'open-url': [url: string];
  verify: [projectPath: string, sourceId: string, claim: string, link: ReadingReviewLink];
  'request-used': [];
  notify: [text: string, tone?: 'error'];
}>();

const t = (zh: string, en: string) => props.locale === 'en-US' ? en : zh;
const fields = [
  ['evidence', '原文依据', 'Source evidence'],
  ['additions', '补充知识', 'Additional context'],
  ['corrections', '纠错', 'Corrections'],
  ['omissions', '遗漏', 'Omissions'],
  ['suggestion', '下次回顾建议', 'Next review advice'],
] as const;
const emptyFeedback = (): ReadingReviewFeedback => ({
  evidence: '', additions: '', corrections: '', omissions: '', suggestion: '',
});
const items = ref<ReadingReviewView[]>([]);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const dialog = ref<HTMLDialogElement>();
const selection = ref<{ id: string; attemptId?: string }>();
const answer = ref('');
const claim = ref('');
const feedback = ref(emptyFeedback());
const nextDate = ref('');
const snapshot = ref<string>();
const snapshotError = ref('');
const reminderEnabled = ref<boolean>();
const savingReminder = ref(false);
let active = true;
let loadVersion = 0;
let commandReceipt: { payload: string; id: string } | undefined;

const selected = computed(() => items.value.find(row => row.id === selection.value?.id));
const attempt = computed(() => {
  const id = selection.value?.attemptId;
  return id ? selected.value?.attempts.find(row => row.id === id) :
    selected.value?.status === 'feedback' ? selected.value.attempts.at(-1) : undefined;
});
const project = computed(() => {
  const source = attempt.value?.source;
  if (source?.kind !== 'document') return null;
  const doc = props.docs.find(row => row.assetId === source.assetId);
  const path = doc ? projectDocumentFolder(doc) : null;
  return path ? { path, id: source.assetId } : null;
});
const due = (row: ReadingReviewView) => {
  const date = readingReviewDueDate(row);
  return row.status === 'reviewed' && !!date && date <= props.today;
};
const pending = computed(() => items.value.filter(row => row.status === 'pending' || row.status === 'feedback' || due(row)).length);
const priority = (row: ReadingReviewView) => row.status === 'feedback' ? 0 :
  due(row) || row.status === 'pending' ? 1 : row.status === 'reviewed' ? 2 : 3;
const ordered = computed(() => [...items.value].sort((a, b) => priority(a) - priority(b)));

async function refresh() {
  const load = ++loadVersion;
  loading.value = true;
  error.value = '';
  try {
    const result = await window.oneark?.workbench.listReadingReviews();
    if (!active || load !== loadVersion) return;
    if (!result?.isSuccess || !result.data) throw Error(result?.errorMsg || t('读取回顾记录失败。', 'Could not load reviews.'));
    items.value = result.data;
  } catch (issue) {
    if (active && load === loadVersion) error.value = issue instanceof Error ? issue.message : String(issue);
  } finally {
    if (active && load === loadVersion) loading.value = false;
  }
}

function clearDrafts() {
  answer.value = claim.value = nextDate.value = '';
  feedback.value = emptyFeedback();
  commandReceipt = undefined;
}

function open(id: string, attemptId?: string) {
  if (selection.value?.id !== id || selection.value.attemptId !== attemptId) clearDrafts();
  error.value = '';
  selection.value = { id, attemptId };
  void nextTick(() => {
    if (active && dialog.value && !dialog.value.open) dialog.value.showModal();
  });
}

onMounted(() => {
  if (!props.request) void refresh();
  void loadReminder();
});
onBeforeUnmount(() => { active = false; });
watch(() => props.docs, refresh);
watch(() => props.request, async (request, _before, cleanup) => {
  if (!request) return;
  let current = true;
  cleanup(() => { current = false; });
  await refresh();
  if (active && current && request.attemptId && items.value.some(row => row.id === request.id)) {
    open(request.id, request.attemptId);
  }
  if (active && current) emit('request-used');
}, { immediate: true });

async function loadReminder(enabled?: boolean) {
  if (savingReminder.value) return;
  savingReminder.value = true;
  try {
    const bridge = window.oneark?.workbench;
    const result = typeof enabled === 'boolean' ? await bridge?.setReadingReminders(enabled) : await bridge?.readingReminders();
    if (!active) return;
    if (!result?.isSuccess || typeof result.data !== 'boolean') throw Error(result?.errorMsg ||
      t('无法读取提醒设置。', 'Could not load reading reminders.'));
    reminderEnabled.value = result.data;
  } catch (issue) {
    if (active) emit('notify', issue instanceof Error ? issue.message : String(issue), 'error');
  } finally {
    if (active) savingReminder.value = false;
  }
}

watch([selected, attempt], async ([row, round], _, cleanup) => {
  let current = true;
  cleanup(() => { current = false; });
  snapshot.value = undefined;
  snapshotError.value = '';
  if (!row || !round?.snapshotVersion) return;
  try {
    const result = await window.oneark?.workbench.readingReviewSnapshot(row.id, round.id);
    if (!current) return;
    if (!result?.isSuccess || typeof result.data !== 'string') throw Error(result?.errorMsg || t('无法读取原文版本。', 'Could not read the saved source.'));
    snapshot.value = result.data;
  } catch (issue) {
    if (current) snapshotError.value = issue instanceof Error ? issue.message : String(issue);
  }
});

async function save(input: ReadingReviewCommand) {
  if (saving.value || props.readOnly || loading.value) return;
  const payload = JSON.stringify(input);
  if (commandReceipt?.payload !== payload) commandReceipt = { payload, id: crypto.randomUUID() };
  saving.value = true;
  error.value = '';
  try {
    const result = await window.oneark?.workbench.updateReadingReview(input, commandReceipt.id);
    if (!active) return;
    if (!result?.isSuccess) throw Error(result?.errorMsg || t('保存回顾失败。', 'Could not save the review.'));
    clearDrafts();
    if (input.action === 'feedback') {
      selection.value = { id: input.id, attemptId: attempt.value?.id };
    }
    await refresh();
  } catch (issue) {
    if (active) error.value = issue instanceof Error ? issue.message : String(issue);
  } finally {
    if (active) saving.value = false;
  }
}

function recordAnswer() {
  const row = selected.value;
  if (row) void save({ action: 'answer', id: row.id, version: row.version, answer: answer.value, claim: claim.value });
}

function recordFeedback() {
  const row = selected.value;
  if (row) void save({ action: 'feedback', id: row.id, version: row.version, feedback: { ...feedback.value }, nextDate: nextDate.value });
}

async function copyAgentTask() {
  const round = attempt.value;
  if (!round) return;
  const instruction = t(
    '只核对这一次的本人理解。先确认来源和版本，找不到对应版本时请指出限制。反馈分为原文依据、补充知识、纠错、遗漏和下次回顾建议，各项有依据才填写。',
    'Review this response against the specified source version. Call out unavailable versions. Return source evidence, additional context, corrections, omissions, and next review advice where supported.',
  );
  try {
    await navigator.clipboard.writeText(instruction + '\n\n' + JSON.stringify({
      vault: props.vaultPath, source: round.source, version: round.sourceVersion, answer: round.answer,
    }, null, 2));
    emit('notify', t('已复制原文定位和本轮理解。', 'Copied the source reference and your response.'));
  } catch {
    emit('notify', t('复制回顾任务失败。', 'Could not copy the review task.'), 'error');
  }
}

function verifyClaim() {
  if (!project.value || !attempt.value?.claim || !selected.value) return;
  dialog.value?.close();
  emit('verify', project.value.path, project.value.id, attempt.value.claim, {
    reviewId: selected.value.id, attemptId: attempt.value.id,
  });
}

const status = (row: ReadingReviewView) => due(row) ? t('到期可回顾', 'Due') : ({
  pending: t('待回顾', 'Pending'), feedback: t('待对照', 'To compare'),
  reviewed: t('已回顾', 'Reviewed'), skipped: t('已跳过', 'Skipped'),
})[row.status];
</script>

<template>
  <details class="card act-section reading-review" :open="pending > 0 || Boolean(request)">
    <summary>{{ t('重点资料回顾', 'Priority reading review') }} <small>{{ pending }}</small></summary>
    <div v-if="!readOnly && reminderEnabled !== undefined" class="project-verification-controls flex">
      <button class="btn" type="button" :disabled="savingReminder" :aria-pressed="reminderEnabled"
        @click="loadReminder(!reminderEnabled)">
        {{ reminderEnabled ? t('停用系统回顾提醒', 'Turn off review reminders') : t('启用系统回顾提醒', 'Enable review reminders') }}
      </button>
    </div>
    <p v-if="error && !dialog?.open" class="favorites-error" role="alert">{{ error }}</p>
    <button v-if="error && !dialog?.open" type="button" class="btn" :disabled="loading" @click="refresh">{{ t('刷新回顾', 'Refresh') }}</button>
    <p v-if="!items.length && !loading && !error" class="project-weekly-note">
      {{ t('从收藏或项目证据加入资料，先写理解，再对照原文。', 'Add saved or project material, write your understanding, then compare it with the source.') }}
    </p>
    <ul v-if="items.length" class="project-verification-list">
      <li v-for="row in ordered" :key="row.id">
        <div class="head"><b>{{ row.source.title }}</b><small>{{ status(row) }}</small></div>
        <small v-if="row.status === 'reviewed' && readingReviewDueDate(row)">
          {{ t('下次回顾', 'Next review') }} · {{ readingReviewDueDate(row) }}
        </small>
        <small v-if="row.sourceChanged" class="project-weekly-note">{{ t('原文已更新，可回看旧版本。', 'Source changed. The saved version remains available.') }}</small>
        <small v-else-if="!row.sourceAvailable" class="project-weekly-note">{{ t('当前原件暂不可用。', 'The current source is unavailable.') }}</small>
        <div class="flex project-verification-controls">
          <button v-if="!readOnly && row.status !== 'skipped'" type="button" class="btn" :disabled="loading || saving || (!row.sourceAvailable && row.status !== 'feedback')" @click="open(row.id)">
            {{ row.status === 'feedback' ? t('继续对照', 'Continue comparison') : t('开始回顾', 'Start review') }}
          </button>
          <button v-if="!readOnly" type="button" class="link" :disabled="loading || saving"
            @click="save({ action: row.status === 'skipped' ? 'resume' : 'skip', id: row.id, version: row.version })">
            {{ row.status === 'skipped' ? t('恢复回顾', 'Resume review') : t('跳过', 'Skip') }}
          </button>
          <button v-if="!readOnly && row.status === 'reviewed' && readingReviewDueDate(row)" type="button" class="link"
            :disabled="loading || saving" @click="save({ action: 'defer', id: row.id, version: row.version })">
            {{ t('延后一天', 'Defer one day') }}
          </button>
        </div>
        <details v-if="row.attempts.length">
          <summary>{{ t('回顾记录', 'Review history') }} · {{ row.attempts.length }}</summary>
          <button v-for="round in row.attempts.slice().reverse()" :key="round.id" type="button" class="link" @click="open(row.id, round.id)">
            {{ new Date(round.answeredAt).toLocaleString(locale) }}
          </button>
        </details>
      </li>
    </ul>
  </details>

  <dialog class="reading-review-dialog card" ref="dialog" aria-labelledby="reading-review-dialog-title">
    <template v-if="selected">
      <header class="head">
        <h2 id="reading-review-dialog-title">{{ selected.source.title }}</h2>
        <button type="button" class="btn" @click="dialog?.close()">{{ t('关闭回顾', 'Close review') }}</button>
      </header>
      <p v-if="error" role="alert" class="favorites-error">{{ error }}</p>
      <button v-if="error" type="button" class="link" :disabled="loading || saving" @click="refresh">{{ t('刷新回顾', 'Refresh') }}</button>
      <form v-if="!attempt" class="project-verification-form" @submit.prevent="recordAnswer">
        <fieldset :disabled="readOnly">
          <label>{{ t('先写下你的理解', 'Write your understanding first') }}
            <textarea id="reading-review-answer" v-model="answer" rows="5" maxlength="8000" required />
          </label>
          <label>{{ t('需验证的判断（可选）', 'Claim to verify (optional)') }}
            <input id="reading-review-claim" v-model="claim" maxlength="240" />
          </label>
          <button type="submit" class="btn primary" :disabled="readOnly || saving || loading">{{ t('保存理解并对照', 'Save response and compare') }}</button>
        </fieldset>
      </form>
      <template v-else>
        <h3>{{ t('本轮理解', 'Your response') }}</h3>
        <p class="reading-review-answer">{{ attempt.answer }}</p>
        <p v-if="attempt.claim">{{ t('待验证判断', 'Claim') }} · {{ attempt.claim }}</p>
        <details v-if="snapshot !== undefined" open>
          <summary>{{ t('当时的原文', 'Saved source version') }}</summary>
          <pre class="reading-review-source">{{ snapshot || t('原文件为空。', 'The source file was empty.') }}</pre>
        </details>
        <p v-if="snapshotError" role="alert">{{ snapshotError }}</p>
        <p v-if="!attempt.snapshotVersion" class="project-weekly-note">{{ t('本轮仅保存原文引用。', 'This review retains a source reference.') }}</p>
        <div class="flex project-verification-controls">
          <button v-if="attempt.source.kind === 'url'" type="button" class="btn" @click="emit('open-url', attempt.source.url)">
            {{ t('打开网址', 'Open website') }}
          </button>
          <button v-else-if="selected.sourceAvailable" type="button" class="btn"
            @click="dialog?.close(); emit('open-doc', attempt.source.assetId)">{{ t('打开当前文件', 'Open current file') }}</button>
          <button type="button" class="btn" @click="copyAgentTask">{{ t('复制对照任务', 'Copy comparison task') }}</button>
          <button v-if="project && attempt.claim && !readOnly" type="button" class="btn" @click="verifyClaim">
            {{ t('转入项目验证', 'Track for project verification') }}
          </button>
        </div>
        <dl v-if="attempt.feedback">
          <template v-for="[key, zh, en] in fields" :key="key">
            <dt v-if="attempt.feedback[key]">{{ t(zh, en) }}</dt>
            <dd v-if="attempt.feedback[key]" class="reading-review-answer">{{ attempt.feedback[key] }}</dd>
          </template>
          <dt v-if="attempt.nextDate">{{ t('下次回顾', 'Next review') }}</dt><dd v-if="attempt.nextDate">{{ attempt.nextDate }}</dd>
        </dl>
        <form v-else-if="selected.status === 'feedback' && selected.attempts.at(-1)?.id === attempt.id" class="project-verification-form" @submit.prevent="recordFeedback">
          <fieldset :disabled="readOnly">
            <div class="reading-feedback-fields">
              <label v-for="[key, zh, en] in fields" :key="key">{{ t(zh, en) }}
                <textarea :id="`reading-feedback-${key}`" v-model="feedback[key]" rows="2" maxlength="1500" />
              </label>
            </div>
            <label>{{ t('下次回顾（可选）', 'Next review (optional)') }}
              <input id="reading-review-next-date" v-model="nextDate" type="date" />
            </label>
            <button type="submit" class="btn primary" :disabled="readOnly || saving || loading">{{ t('保存对照反馈', 'Save comparison feedback') }}</button>
          </fieldset>
        </form>
      </template>
    </template>
  </dialog>
</template>
