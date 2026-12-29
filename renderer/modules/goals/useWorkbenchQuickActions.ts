import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type {
  LocaleCode,
  TodoCreateInput,
  TodoPriority,
  WorkbenchDoc,
  WorkbenchReflection,
  WorkbenchSnapshot,
  WorkbenchTodo,
  WorkspaceHealth,
} from '../../../contracts';
import type { Favorite } from '../../../contracts/favorites';
import type { ModalKind, PageEntry, PrimaryView } from '../../app/navigation';
import { matchesFavoriteDoc, type useFavorites } from '../favorites/useFavorites';
import { goalProgress } from './progress';

export function useWorkbenchQuickActions(options: {
  locale: ComputedRef<LocaleCode>;
  workspace: ComputedRef<WorkspaceHealth | null>;
  isReadOnlyVault: ComputedRef<boolean>;
  sampleDay: ComputedRef<string>;
  snapshot: Ref<WorkbenchSnapshot | null>;
  docs: ComputedRef<WorkbenchDoc[]>;
  todos: ComputedRef<WorkbenchTodo[]>;
  projectSuggestions: ComputedRef<string[]>;
  reflection: ComputedRef<WorkbenchReflection | null>;
  favorites: ReturnType<typeof useFavorites>;
  activePrimaryView: Ref<PrimaryView>;
  currentPage: ComputedRef<PageEntry | null>;
  modalKind: Ref<ModalKind>;
  selectedTaskId: Ref<string | null>;
  selectedGoalId: Ref<string | undefined>;
  selectedReviewId: Ref<string | null>;
  questionDraft: Ref<string>;
  newCaptureRequestId: () => string;
  handleCreateTodoDirect: (input: TodoCreateInput) => Promise<void>;
  openDoc: (doc: WorkbenchDoc) => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
  openModal: (kind: ModalKind, targetId?: string) => void;
  closeModal: (saved?: boolean) => void;
  switchPrimaryView: (view: PrimaryView, focusId?: string) => void;
  loadAll: () => Promise<void>;
  applyQuickCaptureDocs?: (docs: WorkbenchDoc[]) => void;
  showNotice: (
    text: string,
    opts?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
  tr: (key: string, params?: Record<string, string | number>) => string;
}) {
  const {
    locale,
    workspace,
    isReadOnlyVault,
    sampleDay,
    snapshot,
    docs,
    todos,
    projectSuggestions,
    reflection,
    favorites,
    activePrimaryView,
    currentPage,
    modalKind,
    selectedTaskId,
    selectedGoalId,
    selectedReviewId,
    questionDraft,
    newCaptureRequestId,
    handleCreateTodoDirect,
    openDoc,
    openExternalUrl,
    openModal,
    closeModal,
    switchPrimaryView,
    loadAll,
    applyQuickCaptureDocs,
    showNotice,
    tr,
  } = options;

  const goalOverview = computed(() => snapshot.value?.goalOverview);
  const focusedGoals = computed(() => {
    const overview = goalOverview.value;
    if (!overview) return [];
    const progress = goalProgress(overview, todos.value);
    return overview.focusedGoalIds.flatMap((id) => {
      const goal = overview.goals.find((row) => row.goalId === id);
      return goal ? [{ ...goal, ...progress.get(id)! }] : [];
    });
  });

  async function refreshGoals(expectedWorkspaceId: string): Promise<void> {
    if (!window.oneark || expectedWorkspaceId !== workspace.value?.workspaceId) return;
    const res = await window.oneark.workbench.goalOverview();
    if (expectedWorkspaceId !== workspace.value?.workspaceId || !snapshot.value) return;
    if (res.isSuccess && res.data) {
      snapshot.value = { ...snapshot.value, goalOverview: res.data };
    } else {
      showNotice(res.errorMsg || tr('goals.loadError'), { tone: 'error' });
    }
  }

  function selectGoal(goalId: string): void {
    selectedGoalId.value = goalId;
    if (currentPage.value?.kind === 'goal') currentPage.value.goalId = goalId;
  }

  const favoriteUrlDraft = ref('');
  const favoriteTitleDraft = ref('');
  const favoriteFolderDraft = ref<string | null>(null);

  function openFavoriteLink(folderId: string | null = null): void {
    favoriteFolderDraft.value = folderId;
    openModal('favoriteLink');
  }

  async function submitFavoriteLink(): Promise<void> {
    if (await favorites.saveLink(favoriteUrlDraft.value, favoriteTitleDraft.value, favoriteFolderDraft.value)) {
      favoriteUrlDraft.value = '';
      favoriteTitleDraft.value = '';
      if (modalKind.value === 'favoriteLink') closeModal(true);
    }
  }

  function openFavorite(item: Favorite): void {
    if (item.kind === 'url') {
      void openExternalUrl(item.url);
      return;
    }
    const doc =
      docs.value.find((candidate) => candidate.assetId === item.assetId) ??
      docs.value.find((candidate) => matchesFavoriteDoc(item, candidate));
    if (doc) void openDoc(doc);
    else {
      showNotice(
        locale.value === 'en-US' ? 'File is unavailable in this workspace.' : '当前知识库找不到这份文件',
        { tone: 'error' },
      );
    }
  }

  const queueingFavorite = ref(false);
  async function queueFavoriteCapture(item: Favorite, purpose: string): Promise<void> {
    const bridge = window.oneark?.workbench;
    const workspaceId = workspace.value?.workspaceId;
    if (!bridge || !workspaceId || queueingFavorite.value || isReadOnlyVault.value) return;
    const en = locale.value === 'en-US';
    queueingFavorite.value = true;
    try {
      const doc =
        item.kind === 'document'
          ? (docs.value.find((candidate) => candidate.assetId === item.assetId) ??
            docs.value.find((candidate) => matchesFavoriteDoc(item, candidate)))
          : undefined;
      if (item.kind === 'document' && !doc) {
        throw Error(en ? 'The source document is unavailable.' : '收藏的原文已找不到。');
      }
      const text = [
        doc ? '# ' + item.title : '',
        doc ? (en ? 'Source file: ' : '来源文件：') + doc.relPath : '',
        purpose ? (en ? 'Folder purpose: ' : '分类用途：') + purpose : '',
        item.note ? (en ? 'Use this source to: ' : '资料用途：') + item.note : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const input =
        item.kind === 'url'
          ? { kind: 'link' as const, url: item.url, title: item.title, text }
          : { kind: 'text' as const, title: item.title, text };
      const seed = new TextEncoder().encode(JSON.stringify([item.id, input]));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', seed));
      if (workspaceId !== workspace.value?.workspaceId) return;
      const requestId = 'favorite_' + [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const result = await bridge.createQuickCapture({ ...input, requestId });
      if (workspaceId !== workspace.value?.workspaceId) return;
      if (!result.isSuccess || !result.data) {
        throw Error(result.errorMsg || (en ? 'Could not queue source.' : '加入待归纳失败。'));
      }
      if (applyQuickCaptureDocs) {
        applyQuickCaptureDocs(result.data.docs);
      } else {
        await loadAll();
      }
      showNotice(
        result.data.deduplicated
          ? en
            ? 'This source has already been submitted.'
            : '这份资料已提交过归纳。'
          : en
            ? 'Added to Quick Notes for review.'
            : '已加入随手记的待归纳队列。',
      );
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : en ? 'Could not queue source.' : '加入待归纳失败。',
        { tone: 'error' },
      );
    } finally {
      queueingFavorite.value = false;
    }
  }

  const taskTitleDraft = ref('');
  const taskPriorityDraft = ref<TodoPriority>('P2');
  const taskStartDraft = ref('');
  const taskDueDraft = ref('');
  const taskProjectDraft = ref('');
  const taskTagsDraft = ref('');
  const taskDescDraft = ref('');

  const allModalProjectOptions = computed<string[]>(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const todo of todos.value) {
      if (todo.projectName && !seen.has(todo.projectName.toLowerCase())) {
        seen.add(todo.projectName.toLowerCase());
        out.push(todo.projectName);
      }
    }
    for (const name of projectSuggestions.value) {
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        out.push(name);
      }
    }
    return out;
  });

  async function handleConvertCaptureToTodo(doc: WorkbenchDoc): Promise<void> {
    const content = doc.body || doc.capturePreview || '';
    const descParts = [
      content !== doc.title ? content.slice(0, 400) : '',
      doc.captureUrl ? `链接：${doc.captureUrl}` : '',
      `来自随手记：${doc.relPath}`,
    ].filter(Boolean);
    await handleCreateTodoDirect({
      title: doc.title.slice(0, 80),
      priority: 'P2',
      description: descParts.join('\n\n'),
    });
  }

  let newTaskRequest = newCaptureRequestId();
  async function submitNewTodo(): Promise<void> {
    const title = taskTitleDraft.value.trim();
    if (!title || !window.oneark) {
      showNotice(locale.value === 'en-US' ? 'Title is required.' : '请输入待办标题。', { tone: 'error' });
      return;
    }
    const start = taskStartDraft.value;
    const due = taskDueDraft.value;
    const projectName = taskProjectDraft.value.trim();
    const tags = taskTagsDraft.value
      .split(/[,，\s]+/)
      .map((s) => s.replace(/^#+/, '').trim())
      .filter(Boolean);
    const res = await window.oneark.workbench.createTodo(
      {
        title,
        priority: taskPriorityDraft.value,
        startDate: start,
        dueDate: due,
        projectName,
        description: taskDescDraft.value.trim(),
        tags,
      },
      newTaskRequest,
    );
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to create task', { tone: 'error' });
      return;
    }
    const created = res.data;
    const createdId = created.taskId;
    newTaskRequest = newCaptureRequestId();
    taskTitleDraft.value = '';
    taskPriorityDraft.value = 'P2';
    taskStartDraft.value = '';
    taskDueDraft.value = '';
    taskProjectDraft.value = '';
    taskTagsDraft.value = '';
    taskDescDraft.value = '';
    closeModal(true);
    if (snapshot.value) {
      const exists = snapshot.value.todos.some((item) => item.taskId === createdId);
      snapshot.value = {
        ...snapshot.value,
        todos: exists
          ? snapshot.value.todos.map((item) => (item.taskId === createdId ? created : item))
          : [created, ...snapshot.value.todos],
      };
    } else {
      await loadAll();
    }
    if (activePrimaryView.value === 'tasks') {
      selectedTaskId.value = createdId;
    }
    if (due && due > sampleDay.value && activePrimaryView.value !== 'tasks') {
      showNotice(locale.value === 'en-US' ? `Scheduled for ${due}` : `已添加至 ${due}`, {
        actionLabel: locale.value === 'en-US' ? 'All Tasks' : '查看全部待办',
        onAction: () => switchPrimaryView('tasks', createdId),
      });
    } else {
      showNotice(locale.value === 'en-US' ? 'Task added' : '已添加待办');
    }
  }

  async function submitReflection(): Promise<void> {
    const text = questionDraft.value.trim();
    if (!text || !window.oneark) {
      showNotice(locale.value === 'en-US' ? 'Please enter your reflection.' : '请输入你的理解。', {
        tone: 'error',
      });
      return;
    }
    const res = await window.oneark.workbench.saveReflection(text);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to save reflection', { tone: 'error' });
      return;
    }
    closeModal(true);
    if (snapshot.value && res.data) {
      snapshot.value = {
        ...snapshot.value,
        reflection: res.data,
      };
    } else {
      await loadAll();
    }
    showNotice(locale.value === 'en-US' ? 'Reflection saved' : '已保存回顾理解');
  }

  async function handleDecideReview(decision: 'accepted' | 'rejected'): Promise<void> {
    if (!selectedReviewId.value || !window.oneark) return;
    const res = await window.oneark.workbench.decideReview(selectedReviewId.value, decision);
    if (!res.isSuccess) {
      showNotice(res.errorMsg || 'Failed to submit decision', { tone: 'error' });
      return;
    }
    closeModal(true);
    await loadAll();
    showNotice(
      decision === 'accepted'
        ? locale.value === 'en-US'
          ? 'Proposal approved'
          : '已采纳提案'
        : locale.value === 'en-US'
          ? 'Proposal rejected'
          : '已拒绝提案',
    );
  }

  function hasUnsavedTaskOrQuestionDraft(kind: ModalKind): boolean {
    if (kind === 'newTask') {
      return (
        taskTitleDraft.value.trim().length > 0 ||
        taskStartDraft.value.length > 0 ||
        taskDueDraft.value.length > 0 ||
        taskProjectDraft.value.trim().length > 0 ||
        taskTagsDraft.value.trim().length > 0 ||
        taskDescDraft.value.trim().length > 0
      );
    }
    if (kind === 'question') {
      return questionDraft.value.trim() !== (reflection.value?.answerText ?? '');
    }
    return false;
  }

  function resetFavoriteDrafts(): void {
    favoriteUrlDraft.value = '';
    favoriteTitleDraft.value = '';
    favoriteFolderDraft.value = null;
  }

  return {
    goalOverview,
    focusedGoals,
    refreshGoals,
    selectGoal,
    favoriteUrlDraft,
    favoriteTitleDraft,
    favoriteFolderDraft,
    openFavoriteLink,
    submitFavoriteLink,
    openFavorite,
    queueingFavorite,
    queueFavoriteCapture,
    taskTitleDraft,
    taskPriorityDraft,
    taskStartDraft,
    taskDueDraft,
    taskProjectDraft,
    taskTagsDraft,
    taskDescDraft,
    allModalProjectOptions,
    handleConvertCaptureToTodo,
    submitNewTodo,
    submitReflection,
    handleDecideReview,
    hasUnsavedTaskOrQuestionDraft,
    resetFavoriteDrafts,
  };
}
