<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  LocaleCode,
  MemoryChangeType,
  ReviewDecisionInput,
  ReviewOperationCode,
  ReviewStatus,
  WorkbenchReview,
} from '../../contracts';
import { ICON_PATHS } from '../icons';

const props = defineProps<{
  reviews: WorkbenchReview[];
  selectedReviewId: string | null;
  loading: boolean;
  busy: boolean;
  locale: LocaleCode;
  isDemo: boolean;
  inboxPendingCount: number;
}>();

const emit = defineEmits<{
  select: [reviewId: string];
  decide: [input: ReviewDecisionInput];
  rollback: [reviewId: string];
  'scan-inbox': [];
  'import-handoff': [];
  'open-path': [relPath: string];
  'reveal-path': [relPath: string];
  notify: [text: string, tone?: 'info' | 'error'];
}>();

const en = computed(() => props.locale === 'en-US');
const statusFilter = ref<'all' | ReviewStatus>('all');
const editDraft = ref('');
const noteDraft = ref('');
const editingMode = ref(false);

const STATUS_TABS: Array<{ code: 'all' | ReviewStatus; zh: string; en: string }> = [
  { code: 'all', zh: '全部', en: 'All' },
  { code: 'pending', zh: '待审核', en: 'Pending' },
  { code: 'conflict', zh: '冲突', en: 'Conflict' },
  { code: 'deferred', zh: '已暂缓', en: 'Deferred' },
  { code: 'accepted', zh: '已通过', en: 'Approved' },
  { code: 'rolled_back', zh: '已回滚', en: 'Rolled back' },
  { code: 'rejected', zh: '已拒绝', en: 'Rejected' },
];

const statusCounts = computed(() => {
  const counts: Record<string, number> = { all: props.reviews.length };
  for (const r of props.reviews) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
  }
  return counts;
});

const filteredReviews = computed(() => {
  if (statusFilter.value === 'all') return props.reviews;
  return props.reviews.filter((r) => r.status === statusFilter.value);
});

const activeReview = computed<WorkbenchReview | null>(() => {
  if (!filteredReviews.value.length) return null;
  return (
    filteredReviews.value.find((r) => r.reviewId === props.selectedReviewId) ??
    filteredReviews.value[0]
  );
});

watch(
  () => activeReview.value?.reviewId,
  () => {
    editingMode.value = false;
    editDraft.value = activeReview.value?.editedSuggestion || activeReview.value?.suggestion || '';
    noteDraft.value = activeReview.value?.decisionNote || '';
  },
  { immediate: true },
);

function operationLabel(op?: ReviewOperationCode): string {
  const map: Record<ReviewOperationCode, [string, string]> = {
    create_task: ['新建待办', 'Create Task'],
    update_memory: ['更新记忆', 'Update Memory'],
    append_note: ['写入文档', 'Write Note'],
    digest_capture: ['随手记归纳', 'Digest Capture'],
    update_goal: ['更新目标', 'Update Goal'],
    general: ['建议事项', 'Proposal'],
  };
  const pair = map[op ?? 'general'] ?? map.general;
  return en.value ? pair[1] : pair[0];
}

function memoryChangeLabel(t?: MemoryChangeType): string {
  if (!t) return '';
  const map: Record<MemoryChangeType, [string, string]> = {
    fact_change: ['事实变动', 'Fact Change'],
    view_evolution: ['观点演进', 'View Evolution'],
    correction: ['记录纠错', 'Correction'],
    preference: ['场景偏好', 'Preference'],
  };
  return en.value ? map[t][1] : map[t][0];
}

function statusLabel(status: ReviewStatus): string {
  const tab = STATUS_TABS.find((t) => t.code === status);
  if (!tab) return status;
  return en.value ? tab.en : tab.zh;
}

function categoryTone(cat: WorkbenchReview['categoryCode']): string {
  if (cat === 'memory') return 'violet';
  if (cat === 'goal' || cat === 'task') return 'amber';
  if (cat === 'capture') return 'slate';
  return 'sage';
}

function formatIsoShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function copySuggestion(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    emit('notify', en.value ? 'Copied suggestion text' : '已复制建议内容');
  } catch {
    emit('notify', en.value ? 'Copy failed' : '复制失败', 'error');
  }
}

function submitDecision(action: ReviewDecisionInput['action']): void {
  if (!activeReview.value) return;
  emit('decide', {
    reviewId: activeReview.value.reviewId,
    action,
    editedSuggestion: action === 'edit_accept' ? editDraft.value : undefined,
    decisionNote: noteDraft.value.trim() || undefined,
  });
}
</script>

<template>
  <div class="reviews-hub">
    <header class="hub-header">
      <div class="hub-header-left">
        <slot name="leading" />
        <div>
          <h1>{{ en ? 'Change Reviews' : '变更审查' }}</h1>
          <small class="hub-sub">
            {{
              en
                ? `Pending ${statusCounts.pending ?? 0} · Conflict ${statusCounts.conflict ?? 0} · Deferred ${statusCounts.deferred ?? 0}`
                : `待审核 ${statusCounts.pending ?? 0} · 冲突 ${statusCounts.conflict ?? 0} · 已暂缓 ${statusCounts.deferred ?? 0}`
            }}
          </small>
        </div>
      </div>

      <div v-if="!isDemo" class="hub-header-actions">
        <button type="button" class="btn" :disabled="busy" @click="emit('scan-inbox')">
          {{ en ? 'Refresh Proposals' : '刷新提案' }}
          <em v-if="inboxPendingCount" class="inline-pill">{{ inboxPendingCount }}</em>
        </button>
        <button type="button" class="btn primary" :disabled="busy" @click="emit('import-handoff')">
          {{ en ? 'Import Proposal' : '导入提案' }}
        </button>
      </div>
    </header>

    <div class="reviews-filter-bar" role="tablist">
      <button
        v-for="tab in STATUS_TABS"
        :key="tab.code"
        type="button"
        role="tab"
        class="rev-tab"
        :class="{ active: statusFilter === tab.code }"
        :aria-selected="statusFilter === tab.code"
        @click="statusFilter = tab.code"
      >
        <span>{{ en ? tab.en : tab.zh }}</span>
        <em v-if="statusCounts[tab.code]" class="rev-tab-count">{{ statusCounts[tab.code] }}</em>
      </button>
    </div>

    <div v-if="loading && !reviews.length" class="card hub-empty">
      {{ en ? 'Loading review proposals…' : '正在加载变更提案…' }}
    </div>

    <div v-else-if="!filteredReviews.length" class="card hub-empty">
      <div class="hub-empty-title">
        {{
          statusFilter === 'all'
            ? en
              ? 'No change proposals yet'
              : '当前没有变更提案'
            : en
              ? 'No proposals in this status'
              : '该状态下暂无提案'
        }}
      </div>
      <p class="hub-empty-desc">
        {{
          en
            ? 'Agent notes & reports are discovered automatically on disk. High-risk proposals dropped in .ark/proposals/ appear here automatically for your approval.'
            : '普通整理笔记与复盘由 Agent 直写知识库自动发现；涉及个人记忆修改或新建待办的高风险提案，写入 .ark/proposals/ 后会自动进入此处等你拍板，绝不未经确认自动改写。'
        }}
      </p>
      <div v-if="!isDemo && statusFilter === 'all'" class="hub-empty-actions">
        <button type="button" class="btn" :disabled="busy" @click="emit('scan-inbox')">
          {{ en ? 'Refresh Proposals' : '刷新提案队列' }}
        </button>
        <button type="button" class="btn primary" :disabled="busy" @click="emit('import-handoff')">
          {{ en ? 'Import Proposal JSON' : '导入提案文件' }}
        </button>
      </div>
    </div>

    <div v-else class="reviews-split">
      <!-- 左侧提案清单 -->
      <div class="reviews-list card" role="listbox">
        <button
          v-for="rev in filteredReviews"
          :key="rev.reviewId"
          type="button"
          class="rev-row"
          :class="{ active: activeReview?.reviewId === rev.reviewId }"
          @click="emit('select', rev.reviewId)"
        >
          <div class="rev-row-top">
            <div class="flex" style="gap: 5px; flex-wrap: wrap">
              <span class="rev-op-chip" :class="`tone-${categoryTone(rev.categoryCode)}`">
                {{ operationLabel(rev.operation) }}
              </span>
              <span v-if="rev.memoryChangeType" class="mem-change-chip" :class="`mc-${rev.memoryChangeType}`">
                {{ memoryChangeLabel(rev.memoryChangeType) }}
              </span>
            </div>
            <span class="rev-status-chip" :class="`st-${rev.status}`">
              {{ statusLabel(rev.status) }}
            </span>
          </div>
          <b class="rev-row-title">{{ rev.title }}</b>
          <div class="rev-row-meta">
            <span v-if="rev.impactScope || rev.targetPath" class="rev-row-path">
              {{ rev.impactScope || rev.targetPath }}
            </span>
            <time v-if="rev.createdAt">{{ formatIsoShort(rev.createdAt) }}</time>
          </div>
        </button>
      </div>

      <!-- 右侧审批工作台详情 -->
      <section v-if="activeReview" class="review-detail card">
        <div class="rev-detail-head">
          <div class="rev-detail-badges">
            <span class="rev-op-chip" :class="`tone-${categoryTone(activeReview.categoryCode)}`">
              {{ operationLabel(activeReview.operation) }}
            </span>
            <span
              v-if="activeReview.memoryChangeType"
              class="mem-change-chip"
              :class="`mc-${activeReview.memoryChangeType}`"
            >
              {{ memoryChangeLabel(activeReview.memoryChangeType) }}
            </span>
            <span class="rev-status-chip" :class="`st-${activeReview.status}`">
              {{ statusLabel(activeReview.status) }}
            </span>
            <small v-if="activeReview.runId" class="rev-run-tag">
              Run: {{ activeReview.runId }}
            </small>
          </div>
          <h2>{{ activeReview.title }}</h2>
          <div v-if="activeReview.targetPath" class="rev-target-row">
            <span class="rev-target-path">
              {{ activeReview.targetPath }}
              <template v-if="activeReview.targetSection"> · § {{ activeReview.targetSection }}</template>
            </span>
            <div v-if="!isDemo" class="flex" style="gap: 8px">
              <button type="button" class="link" @click="emit('open-path', activeReview.targetPath!)">
                {{ en ? 'Open document' : '打开原文档' }}
              </button>
              <button type="button" class="link" @click="emit('reveal-path', activeReview.targetPath!)">
                {{ en ? 'Reveal' : '在访达中显示' }}
              </button>
            </div>
          </div>
        </div>

        <!-- 并发冲突警告 -->
        <div v-if="activeReview.status === 'conflict'" class="rev-conflict-box" role="alert">
          <b>{{ en ? 'Conflict detected — original file preserved' : '检测到并发修改 — 已保护原件未被覆盖' }}</b>
          <p>{{ activeReview.decisionNote || (en ? 'The target document changed after this proposal was created.' : '目标文档在审批前已被外部修改，建议内容已完整保留，请对照原文档后再决定。') }}</p>
          <div class="flex" style="gap: 8px; margin-top: 8px">
            <button type="button" class="btn" @click="copySuggestion(editDraft || activeReview.suggestion)">
              {{ en ? 'Copy suggestion' : '复制建议内容' }}
            </button>
            <button
              v-if="activeReview.targetPath && !isDemo"
              type="button"
              class="btn"
              @click="emit('open-path', activeReview.targetPath!)"
            >
              {{ en ? 'Compare original' : '打开原文档对照' }}
            </button>
          </div>
        </div>

        <!-- 依据与影响范围 -->
        <div class="rev-meta-grid">
          <div class="rev-meta-box">
            <label>{{ en ? 'Evidence & Source' : '来源依据' }}</label>
            <p>{{ activeReview.evidence || (en ? 'No extra source notes' : '无附加来源说明') }}</p>
          </div>
          <div class="rev-meta-box">
            <label>{{ en ? 'Impact Scope' : '影响范围' }}</label>
            <p>{{ activeReview.impactScope || activeReview.targetPath || (en ? 'Local workspace data' : '本地工作区记录') }}</p>
          </div>
        </div>

        <!-- 前后变更对照 -->
        <div class="rev-diff-grid">
          <div v-if="activeReview.beforeText" class="rev-diff-col is-before">
            <label>{{ en ? 'Before (Original)' : '修改前（原内容）' }}</label>
            <pre>{{ activeReview.beforeText }}</pre>
          </div>
          <div class="rev-diff-col is-after">
            <div class="rev-diff-head">
              <label>{{ en ? 'Suggested Change' : '建议变更' }}</label>
              <button
                v-if="activeReview.status === 'pending' || activeReview.status === 'deferred' || activeReview.status === 'conflict'"
                type="button"
                class="link"
                @click="editingMode = !editingMode"
              >
                {{ editingMode ? (en ? 'Cancel edit' : '取消修订') : (en ? 'Edit before approving' : '修订后同意') }}
              </button>
            </div>
            <textarea
              v-if="editingMode"
              v-model="editDraft"
              class="rev-edit-area"
              rows="5"
              :placeholder="en ? 'Refine the wording before applying…' : '可直接修改建议正文，点击「修改后同意」生效…'"
            ></textarea>
            <pre v-else>{{ activeReview.editedSuggestion || activeReview.suggestion }}</pre>
          </div>
        </div>

        <!-- 备注与审批操作栏 -->
        <div
          v-if="activeReview.status === 'pending' || activeReview.status === 'deferred' || activeReview.status === 'conflict'"
          class="rev-action-panel"
        >
          <input
            v-model="noteDraft"
            type="text"
            class="rev-note-input"
            :placeholder="en ? 'Optional decision note…' : '可选：填写审批备注或拒绝理由…'"
          />
          <div class="rev-action-btns">
            <button
              v-if="editingMode"
              type="button"
              class="btn primary"
              :disabled="busy || !editDraft.trim()"
              @click="submitDecision('edit_accept')"
            >
              {{ en ? 'Approve Edited' : '修改后同意' }}
            </button>
            <button
              v-else
              type="button"
              class="btn primary"
              :disabled="busy"
              @click="submitDecision('accept')"
            >
              {{ en ? 'Approve & Apply' : '同意并应用' }}
            </button>
            <button
              v-if="activeReview.status !== 'deferred'"
              type="button"
              class="btn"
              :disabled="busy"
              @click="submitDecision('defer')"
            >
              {{ en ? 'Defer' : '暂缓' }}
            </button>
            <button
              v-else
              type="button"
              class="btn"
              :disabled="busy"
              @click="submitDecision('reopen')"
            >
              {{ en ? 'Restore to Pending' : '恢复待审' }}
            </button>
            <button
              type="button"
              class="btn danger-outline"
              :disabled="busy"
              @click="submitDecision('reject')"
            >
              {{ en ? 'Reject' : '拒绝' }}
            </button>
          </div>
        </div>

        <!-- 已处理态：回滚或重新打开 -->
        <div v-else class="rev-resolved-bar">
          <div class="rev-resolved-info">
            <span>
              {{
                activeReview.status === 'accepted'
                  ? en
                    ? `Approved at ${formatIsoShort(activeReview.appliedAt || activeReview.decidedAt)}`
                    : `已于 ${formatIsoShort(activeReview.appliedAt || activeReview.decidedAt)} 批准应用`
                  : activeReview.status === 'rolled_back'
                    ? en
                      ? 'Rolled back to pre-approval snapshot'
                      : '已撤销并恢复至审批前快照'
                    : en
                      ? 'Rejected (suppressed from future replays)'
                      : '已拒绝（后续重放不会反复弹出）'
              }}
            </span>
            <small v-if="activeReview.decisionNote">{{ activeReview.decisionNote }}</small>
          </div>
          <div class="flex" style="gap: 8px">
            <button
              v-if="activeReview.status === 'accepted' && activeReview.canRollback"
              type="button"
              class="btn danger-outline"
              :disabled="busy"
              @click="emit('rollback', activeReview.reviewId)"
            >
              <i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path :d="ICON_PATHS.arrow" /></svg></i>
              {{ en ? 'Rollback Change' : '撤销回滚' }}
            </button>
            <button
              v-if="activeReview.status === 'rejected' || activeReview.status === 'rolled_back'"
              type="button"
              class="btn"
              :disabled="busy"
              @click="submitDecision('reopen')"
            >
              {{ en ? 'Reopen' : '重新标记待审' }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
