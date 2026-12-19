import { computed, ref, type Ref } from 'vue';
import type {
  CaptureDigestRecord,
  DreamActivitySnapshot,
  LocaleCode,
  ReviewDecisionInput,
  ReviewStatus,
  WorkbenchReview,
} from '../../../contracts';

interface UseReviewsOptions {
  locale: Readonly<Ref<LocaleCode>>;
  selectedReviewId: Ref<string | null>;
  showNotice: (text: string, opts?: { tone?: 'info' | 'error' }) => void;
  refreshWorkbench: () => Promise<void>;
  refreshMemory: () => Promise<void>;
}

export function useReviews({
  locale,
  selectedReviewId,
  showNotice,
  refreshWorkbench,
  refreshMemory,
}: UseReviewsOptions) {
  const allReviews = ref<WorkbenchReview[]>([]);
  const activitySnapshot = ref<DreamActivitySnapshot | null>(null);
  const captureDigests = ref<CaptureDigestRecord[]>([]);
  const captureDigestsLoading = ref(false);
  const reviewsLoading = ref(false);
  const activityLoading = ref(false);
  const reviewBusy = ref(false);
  let digestLoad = 0;

  const pendingOrConflictCount = computed(
    () => allReviews.value.filter((r) => r.status === 'pending' || r.status === 'conflict').length,
  );
  const inboxPendingCount = computed(() => activitySnapshot.value?.inboxPendingCount ?? 0);

  async function loadReviews(): Promise<void> {
    if (!window.oneark?.dream) return;
    reviewsLoading.value = true;
    try {
      const res = await window.oneark.dream.listReviews('all');
      if (res.isSuccess && res.data) {
        allReviews.value = res.data;
        if (selectedReviewId.value && !res.data.some((r) => r.reviewId === selectedReviewId.value)) {
          selectedReviewId.value = res.data[0]?.reviewId ?? null;
        } else if (!selectedReviewId.value && res.data.length) {
          selectedReviewId.value = res.data[0].reviewId;
        }
      }
    } finally {
      reviewsLoading.value = false;
    }
  }

  async function loadActivity(): Promise<void> {
    if (!window.oneark?.dream) return;
    activityLoading.value = true;
    try {
      const res = await window.oneark.dream.getActivity();
      if (res.isSuccess && res.data) {
        activitySnapshot.value = res.data;
      }
    } finally {
      activityLoading.value = false;
    }
  }

  async function loadCaptureDigests(): Promise<void> {
    if (!window.oneark?.dream) return;
    const load = ++digestLoad;
    captureDigestsLoading.value = true;
    try {
      const res = await window.oneark.dream.listCaptureDigests();
      if (load === digestLoad && res.isSuccess && res.data) {
        captureDigests.value = res.data;
      }
    } finally {
      if (load === digestLoad) captureDigestsLoading.value = false;
    }
  }

  async function loadDreamState(): Promise<void> {
    await Promise.all([loadReviews(), loadActivity(), loadCaptureDigests()]);
  }

  async function handleScanHandoffInbox(): Promise<void> {
    if (!window.oneark?.dream || reviewBusy.value) return;
    reviewBusy.value = true;
    try {
      const res = await window.oneark.dream.scanInbox();
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || (locale.value === 'en-US' ? 'Refresh proposals failed' : '刷新提案队列失败'), {
          tone: 'error',
        });
        return;
      }
      const d = res.data;
      await refreshWorkbench();
      await loadDreamState();
      if (d.scannedFiles === 0) {
        showNotice(
          locale.value === 'en-US'
            ? 'Vault refreshed. No new change proposals.'
            : '已刷新知识库。暂无新的变更提案。',
        );
      } else if (d.failedFiles > 0) {
        showNotice(
          locale.value === 'en-US'
            ? `Processed ${d.processedFiles} file(s), ${d.failedFiles} failed (archived to failed/)`
            : `已吸收 ${d.processedFiles} 份提案，${d.failedFiles} 份校验未通过（已保留至 failed/）`,
          { tone: 'error' },
        );
      } else {
        const proposals = d.results.reduce((sum, r) => sum + r.acceptedProposals, 0);
        const artifacts = d.results.reduce((sum, r) => sum + r.acceptedArtifacts, 0);
        showNotice(
          locale.value === 'en-US'
            ? `Ingested ${d.processedFiles} file(s): ${artifacts} output(s), ${proposals} proposal(s)`
            : `已吸收 ${d.processedFiles} 份文件：新增产物 ${artifacts} 份、待审提案 ${proposals} 条`,
        );
      }
    } finally {
      reviewBusy.value = false;
    }
  }

  async function handleImportHandoff(): Promise<void> {
    if (!window.oneark?.dream || reviewBusy.value) return;
    reviewBusy.value = true;
    try {
      const res = await window.oneark.dream.importHandoff();
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || (locale.value === 'en-US' ? 'Import failed' : '导入交接包失败'), {
          tone: 'error',
        });
        return;
      }
      if (res.data.canceled || !res.data.result) return;
      const r = res.data.result;
      await refreshWorkbench();
      await loadDreamState();
      showNotice(
        locale.value === 'en-US'
          ? `Imported run ${r.runId}: ${r.acceptedArtifacts} artifact(s), ${r.acceptedProposals} proposal(s)`
          : `已导入运行 ${r.runId}：产物 ${r.acceptedArtifacts} 份、提案 ${r.acceptedProposals} 条`,
      );
    } finally {
      reviewBusy.value = false;
    }
  }

  async function handleDecideReviewProposal(input: ReviewDecisionInput): Promise<void> {
    if (!window.oneark?.dream || reviewBusy.value) return;
    reviewBusy.value = true;
    try {
      const res = await window.oneark.dream.decideReview(input);
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || (locale.value === 'en-US' ? 'Review action failed' : '审批操作失败'), {
          tone: 'error',
        });
        return;
      }
      const data = res.data;
      await refreshWorkbench();
      await loadDreamState();
      if (data.updatedRelPath?.startsWith('01-personal/')) {
        await refreshMemory();
      }
      if (data.conflictReason) {
        showNotice(data.conflictReason, { tone: 'error' });
      } else if (input.action === 'accept' || input.action === 'edit_accept') {
        showNotice(
          locale.value === 'en-US'
            ? 'Proposal approved and applied'
            : data.updatedRelPath
              ? `已批准并安全更新：${data.updatedRelPath}`
              : data.appliedTaskId
                ? '已批准并创建待办任务'
                : '已批准提案',
        );
      } else if (input.action === 'reject') {
        showNotice(
          locale.value === 'en-US'
            ? 'Proposal rejected (will not reappear on replay)'
            : '已拒绝提案，后续重放不会反复弹出',
        );
      } else if (input.action === 'defer') {
        showNotice(locale.value === 'en-US' ? 'Proposal deferred' : '已暂缓该提案');
      } else if (input.action === 'reopen') {
        showNotice(locale.value === 'en-US' ? 'Moved back to pending' : '已恢复为待审核');
      }
    } finally {
      reviewBusy.value = false;
    }
  }

  async function handleRollbackReviewProposal(reviewId: string): Promise<void> {
    if (!window.oneark?.dream || reviewBusy.value) return;
    reviewBusy.value = true;
    try {
      const res = await window.oneark.dream.rollbackReview(reviewId);
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || (locale.value === 'en-US' ? 'Rollback failed' : '撤销回滚失败'), {
          tone: 'error',
        });
        return;
      }
      await refreshWorkbench();
      await loadDreamState();
      await refreshMemory();
      showNotice(
        locale.value === 'en-US' ? 'Change rolled back to snapshot' : '已撤销并恢复至审批前快照',
      );
    } finally {
      reviewBusy.value = false;
    }
  }

  async function handleAnswerPromptCard(
    questionId: string,
    answerText: string,
    dismiss = false,
  ): Promise<void> {
    if (!window.oneark?.dream || reviewBusy.value) return;
    reviewBusy.value = true;
    try {
      const res = await window.oneark.dream.answerPromptCard(questionId, answerText, dismiss);
      if (!res.isSuccess) {
        showNotice(res.errorMsg || '操作失败', { tone: 'error' });
        return;
      }
      await loadActivity();
      showNotice(
        dismiss
          ? locale.value === 'en-US'
            ? 'Prompt dismissed'
            : '已忽略该问题'
          : locale.value === 'en-US'
            ? 'Answer saved'
            : '已保存你的回答',
      );
    } finally {
      reviewBusy.value = false;
    }
  }

  async function handleUpdateCaptureDigestStatus(
    digestId: string,
    status: 'pending_review' | 'digested' | 'dismissed',
  ): Promise<void> {
    if (!window.oneark?.dream || reviewBusy.value) return;
    reviewBusy.value = true;
    try {
      const res = await window.oneark.dream.updateCaptureDigest(digestId, status);
      if (!res.isSuccess) {
        showNotice(res.errorMsg || '更新归纳状态失败', { tone: 'error' });
        return;
      }
      await loadCaptureDigests();
      showNotice(
        status === 'digested'
          ? locale.value === 'en-US'
            ? 'Marked as digested (original preserved)'
            : '已确认消化（原始碎片已完整保留）'
          : locale.value === 'en-US'
            ? 'Returned to pending triage'
            : '已退回待归纳列表',
      );
    } finally {
      reviewBusy.value = false;
    }
  }

  function resetDreamState(): void {
    digestLoad++;
    captureDigestsLoading.value = false;
    allReviews.value = [];
    activitySnapshot.value = null;
    captureDigests.value = [];
    selectedReviewId.value = null;
  }

  function filterReviewsByStatus(status: ReviewStatus | 'all'): WorkbenchReview[] {
    if (status === 'all') return allReviews.value;
    return allReviews.value.filter((r) => r.status === status);
  }

  return {
    allReviews,
    activitySnapshot,
    captureDigests,
    captureDigestsLoading,
    reviewsLoading,
    activityLoading,
    reviewBusy,
    selectedReviewId,
    pendingOrConflictCount,
    inboxPendingCount,
    loadReviews,
    loadActivity,
    loadCaptureDigests,
    loadDreamState,
    resetDreamState,
    filterReviewsByStatus,
    handleScanHandoffInbox,
    handleImportHandoff,
    handleDecideReviewProposal,
    handleRollbackReviewProposal,
    handleAnswerPromptCard,
    handleUpdateCaptureDigestStatus,
  };
}
