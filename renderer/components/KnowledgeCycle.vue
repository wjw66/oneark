<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { CaptureDigestRecord, LocaleCode, WorkbenchDoc } from '../../contracts';
import type { DigestScheduleStatus } from '../../contracts/digest-schedule';
import { buildCaptureTask, CAPTURE_BATCH_SIZE, captureQueue } from '../modules/capture/captureQueue';

const props = defineProps<{
  vaultPath: string;
  docs: WorkbenchDoc[];
  digests: CaptureDigestRecord[];
  proposalCount: number;
  busy: boolean;
  readOnly: boolean;
  locale: LocaleCode;
}>();

const emit = defineEmits<{
  'open-inbox': [tab: 'pending' | 'digested'];
  'open-doc': [docId: string];
  'open-reviews': [];
  notify: [text: string, tone?: 'error'];
}>();

const en = computed(() => props.locale === 'en-US');
const page = ref(0);
const schedule = ref<DigestScheduleStatus>();
const loadingSchedule = ref(false);
const scheduleError = ref('');
const queue = computed(() => captureQueue(props.docs, props.digests));
const ordered = computed(() => [...queue.value.pending].sort((a, b) =>
  a.mtimeMs - b.mtimeMs || a.relPath.localeCompare(b.relPath),
));
const lastPage = computed(() => Math.max(0, Math.ceil(ordered.value.length / CAPTURE_BATCH_SIZE) - 1));
const activePage = computed(() => Math.min(page.value, lastPage.value));
const batch = computed(() => ordered.value.slice(
  activePage.value * CAPTURE_BATCH_SIZE, (activePage.value + 1) * CAPTURE_BATCH_SIZE,
));

async function loadSchedule(enabled?: boolean) {
  if (loadingSchedule.value) return;
  loadingSchedule.value = true;
  scheduleError.value = '';
  try {
    const bridge = window.oneark?.dream;
    const result = typeof enabled === 'boolean' ? await bridge?.setDigestSchedule(enabled) : await bridge?.digestSchedule();
    if (!result?.isSuccess || !result.data) throw Error(result?.errorMsg ||
      (en.value ? 'Could not load the schedule.' : '无法读取定时归纳状态。'));
    schedule.value = result.data;
  } catch (error) {
    scheduleError.value = error instanceof Error ? error.message : String(error);
  } finally {
    loadingSchedule.value = false;
  }
}
onMounted(() => void loadSchedule());

async function copyTask() {
  if (props.readOnly || props.busy || !batch.value.length) return;
  try {
    await navigator.clipboard.writeText(buildCaptureTask(props.vaultPath, batch.value, en.value));
    emit('notify', en.value ? 'Task copied. Paste it into an Agent with access to this vault.' :
      '已复制本轮任务。粘贴给能访问当前知识库的 Agent。');
  } catch {
    emit('notify', en.value ? 'Could not copy the task.' : '复制本轮任务失败。', 'error');
  }
}
</script>

<template>
  <section class="card act-section knowledge-cycle" aria-labelledby="knowledge-cycle-title">
    <div class="head">
      <h2 id="knowledge-cycle-title">{{ en ? 'Knowledge review' : '知识库循环' }}</h2>
      <button type="button" class="btn primary" :disabled="busy || readOnly || batch.length === 0" @click="copyTask">
        {{ en ? 'Copy this batch' : '复制本轮归纳任务' }}
      </button>
    </div>
    <div class="knowledge-cycle-actions">
      <button type="button" class="btn" @click="emit('open-inbox', 'pending')">
        {{ en ? 'To organize' : '待归纳' }} <b>{{ queue.pending.length }}</b>
      </button>
      <button type="button" class="btn" @click="emit('open-inbox', 'digested')">
        {{ en ? 'To confirm' : '归纳待确认' }} <b>{{ queue.awaitingCount }}</b>
      </button>
      <button type="button" class="btn" @click="emit('open-reviews')">
        {{ en ? 'Changes to review' : '变更待审' }} <b>{{ proposalCount }}</b>
      </button>
    </div>
    <p v-if="readOnly" class="empty">{{ en ? 'Open a writable vault to organize notes.' : '当前库只读，切换到可写知识库后可归纳。' }}</p>
    <template v-else-if="batch.length">
      <p class="empty">
        {{ en ? `${batch.length} source(s) in this batch. The task copies paths only.` :
          `本轮 ${batch.length} 份随手记，只复制知识库与原件路径。` }}
      </p>
      <details class="knowledge-cycle-preview">
        <summary>{{ en ? 'Preview sources' : '查看本轮原件' }}</summary>
        <ul>
          <li v-for="doc in batch" :key="doc.assetId">
            <button type="button" class="link" :title="doc.relPath" @click="emit('open-doc', doc.assetId)">{{ doc.title }}</button>
          </li>
        </ul>
      </details>
      <div v-if="lastPage" class="knowledge-cycle-actions">
        <button type="button" class="btn" :disabled="activePage === 0" @click="page = activePage - 1">{{ en ? 'Previous batch' : '上一批' }}</button>
        <span>{{ activePage + 1 }} / {{ lastPage + 1 }}</span>
        <button type="button" class="btn" :disabled="activePage === lastPage" @click="page = activePage + 1">{{ en ? 'Next batch' : '下一批' }}</button>
      </div>
    </template>
    <p v-else class="empty">{{ en ? 'No quick notes waiting to be organized.' : '暂无待归纳的随手记。' }}</p>
    <details class="knowledge-cycle-preview">
      <summary>{{ en ? 'Scheduled handoff' : '定时归纳交接' }}</summary>
      <p v-if="schedule?.enabled">
        {{ en ? 'External scheduler can claim quick notes from this vault.' : '已启用，可由已配置的外部宿主领取本库随手记。' }}
      </p>
      <p v-else>{{ en ? 'Paused. Your manual queue remains available.' : '当前暂停，仍可手动归纳。' }}</p>
      <p v-if="schedule?.activeUntil">{{ en ? 'Claim expires' : '本轮领取有效至' }} ·
        {{ new Date(schedule.activeUntil).toLocaleString(locale) }}</p>
      <p v-if="schedule?.lastCompletedDay">{{ en ? 'Last completed' : '上次完成' }} · {{ schedule.lastCompletedDay }}</p>
      <p v-if="scheduleError" role="alert">{{ scheduleError }}</p>
      <div class="knowledge-cycle-actions">
        <button type="button" class="btn" :disabled="loadingSchedule || readOnly || !schedule"
          @click="loadSchedule(!schedule?.enabled)">
          {{ schedule?.enabled ? (en ? 'Pause scheduled handoff' : '暂停定时归纳') :
            (en ? 'Enable scheduled handoff' : '启用定时归纳') }}
        </button>
        <button type="button" class="btn" :disabled="loadingSchedule" @click="loadSchedule()">
          {{ en ? 'Refresh schedule' : '刷新归纳状态' }}
        </button>
      </div>
    </details>
  </section>
</template>
