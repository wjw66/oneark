import { findTask } from '../../modules/tasks/selectors';
import { type Ref, computed, ref } from 'vue';
import type {
  LocaleCode,
  ReminderFiredPayload,
  TodoCreateInput,
  TodoDeferPreset,
  TodoPatch,
  WorkbenchSnapshot,
  WorkbenchTodo,
} from '../../../contracts';

import type { ModalKind } from '../../app/navigation';

interface Options {
  snapshot: Ref<WorkbenchSnapshot | null>;
  todos: Readonly<Ref<WorkbenchTodo[]>>;
  selectedTaskId: Ref<string | null>;
  activeReminders: Ref<ReminderFiredPayload[]>;
  modalKind: Ref<ModalKind>;
  loadAll: () => Promise<void>;
  searchOpen: Ref<boolean>;
  runSearch: () => Promise<void>;
  openModal: (kind: ModalKind, id?: string) => void;
  closeModal: (saved?: boolean) => void;
  locale: Readonly<Ref<LocaleCode>>;
  tr: (key: string, params?: Record<string, string | number>) => string;
  showNotice: (
    text: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void },
  ) => void;
}

export function useTasks({
  snapshot,
  todos,
  selectedTaskId,
  activeReminders,
  modalKind,
  loadAll,
  searchOpen,
  runSearch,
  openModal,
  closeModal,
  locale,
  tr,
  showNotice,
}: Options) {
  const pendingDeleteTodoId = ref<string | null>(null);
  const deleteBusy = ref(false);

  const deletedTodos = computed(() => snapshot.value?.deletedTodos ?? []);
  function findAnyTodoById(taskId: string) {
    return findTask(todos.value, taskId);
  }

  const pendingDeleteTodo = computed<WorkbenchTodo | null>(() => {
    const id = pendingDeleteTodoId.value;
    if (!id) return null;
    if (modalKind.value === 'purgeTodoConfirm') {
      return deletedTodos.value.find((item) => item.taskId === id) ?? null;
    }
    return findAnyTodoById(id);
  });

  function replaceTodoInSnapshot(updated: WorkbenchTodo): void {
    if (!snapshot.value) return;
    if (updated.parentId) {
      const updatedSub = {
        subtaskId: updated.taskId,
        version: updated.version,
        projectId: updated.projectId,
        taskId: updated.parentId,
        title: updated.title,
        done: updated.done,
        sortOrder: 0,
        status: updated.status,
        priority: updated.priority,
        description: updated.description,
        startDate: updated.startDate,
        dueDate: updated.dueDate,
        projectName: updated.projectName,
        tags: updated.tags,
        reminderAt: updated.reminderAt,
        reminderNotifiedFor: updated.reminderNotifiedFor,
        completedAt: updated.completedAt,
        cancelledAt: updated.cancelledAt,
        deletedAt: updated.deletedAt,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      };
      snapshot.value = {
        ...snapshot.value,
        todos: snapshot.value.todos.map((parent) => {
          if (parent.taskId !== updated.parentId) return parent;
          return {
            ...parent,
            subtasks: (parent.subtasks ?? []).map((s) =>
              s.subtaskId === updated.taskId ? { ...updatedSub, sortOrder: s.sortOrder } : s,
            ),
          };
        }),
      };
      return;
    }
    const exists = snapshot.value.todos.some((item) => item.taskId === updated.taskId);
    snapshot.value = {
      ...snapshot.value,
      todos: exists
        ? snapshot.value.todos.map((item) => (item.taskId === updated.taskId ? updated : item))
        : [updated, ...snapshot.value.todos],
    };
  }

  async function handleCreateTodoDirect(input: TodoCreateInput): Promise<void> {
    if (!window.oneark) return;
    const plainInput: TodoCreateInput = {
      title: String(input.title ?? ''),
      priority: input.priority ?? 'P2',
      startDate: input.startDate ? String(input.startDate) : '',
      dueDate: input.dueDate ? String(input.dueDate) : '',
      projectName: input.projectName ? String(input.projectName) : '',
      description: input.description ? String(input.description) : '',
      tags: Array.isArray(input.tags) ? input.tags.map((tg) => String(tg)) : [],
      reminderAt: input.reminderAt ? String(input.reminderAt) : '',
    };
    const res = await window.oneark.workbench.createTodo(plainInput);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to create task', { tone: 'error' });
      return;
    }
    replaceTodoInSnapshot(res.data);
    selectedTaskId.value = res.data.taskId;
    showNotice(locale.value === 'en-US' ? 'Task added' : '已添加待办');
  }

  async function handleUpdateTodo(taskId: string, patch: TodoPatch): Promise<void> {
    if (!window.oneark) return;
    const plainPatch: TodoPatch = {
      ...(patch.title !== undefined ? { title: String(patch.title) } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.startDate !== undefined ? { startDate: String(patch.startDate) } : {}),
      ...(patch.dueDate !== undefined ? { dueDate: String(patch.dueDate) } : {}),
      ...(patch.projectName !== undefined ? { projectName: String(patch.projectName) } : {}),
      ...(patch.description !== undefined ? { description: String(patch.description) } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags.map((tg) => String(tg)) } : {}),
      ...(patch.reminderAt !== undefined ? { reminderAt: String(patch.reminderAt) } : {}),
    };
    const res = await window.oneark.workbench.updateTodo(taskId, plainPatch);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to update task', { tone: 'error' });
      return;
    }
    replaceTodoInSnapshot(res.data);
    if (patch.status === 'cancelled') {
      activeReminders.value = activeReminders.value.filter((r) => r.taskId !== taskId);
      showNotice(locale.value === 'en-US' ? 'Task cancelled' : '已取消该任务', {
        actionLabel: locale.value === 'en-US' ? 'Undo' : '撤销',
        onAction: () => void handleUpdateTodo(taskId, { status: 'active' }),
      });
    } else if (patch.status === 'done') {
      activeReminders.value = activeReminders.value.filter((r) => r.taskId !== taskId);
    }
    if (searchOpen.value) void runSearch();
  }

  async function handleDeferTodo(taskId: string, preset: TodoDeferPreset): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.deferTodo(taskId, preset);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to defer task', { tone: 'error' });
      return;
    }
    replaceTodoInSnapshot(res.data);
    activeReminders.value = activeReminders.value.filter((r) => r.taskId !== taskId);
    showNotice(locale.value === 'en-US' ? 'Task deferred' : '已延期');
  }

  function handleDeleteTodo(taskId: string): void {
    const target = findAnyTodoById(taskId);
    if (!target) return;
    pendingDeleteTodoId.value = taskId;
    openModal('deleteTodoConfirm');
  }

  async function confirmDeleteTodo(keepSubtasks = false): Promise<void> {
    const taskId = pendingDeleteTodoId.value;
    if (!taskId || !window.oneark || deleteBusy.value) return;
    deleteBusy.value = true;
    try {
      const res = await window.oneark.workbench.deleteTodo(taskId, { keepSubtasks });
      if (!res.isSuccess || !res.data) {
        showNotice(res.errorMsg || 'Failed to delete task', { tone: 'error' });
        return;
      }
      const { deleted, promotedTodos } = res.data;
      if (snapshot.value) {
        const nextTodos = deleted.parentId
          ? snapshot.value.todos.map((parent) =>
              parent.taskId === deleted.parentId
                ? { ...parent, subtasks: (parent.subtasks ?? []).filter((s) => s.subtaskId !== taskId) }
                : parent,
            )
          : [...promotedTodos, ...snapshot.value.todos.filter((item) => item.taskId !== taskId)];
        snapshot.value = {
          ...snapshot.value,
          todos: nextTodos,
          deletedTodos: [deleted, ...snapshot.value.deletedTodos.filter((item) => item.taskId !== taskId)],
        };
      }
      activeReminders.value = activeReminders.value.filter((r) => r.taskId !== taskId);
      if (selectedTaskId.value === taskId) {
        selectedTaskId.value = deleted.parentId || promotedTodos[0]?.taskId || null;
      }
      pendingDeleteTodoId.value = null;
      closeModal(true);

      const msg = keepSubtasks
        ? tr('todos.deletedKeepSubsNotice', { n: promotedTodos.length })
        : deleted.subtasks.length > 0
          ? tr('todos.deletedWithSubsNotice', { title: deleted.title, n: deleted.subtasks.length })
          : tr('todos.deletedSingleNotice', { title: deleted.title });
      showNotice(msg, {
        actionLabel: tr('btn.undo'),
        onAction: () => void handleRestoreTodo(deleted.taskId),
      });
    } finally {
      deleteBusy.value = false;
    }
  }

  async function handleRestoreTodo(taskId: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.restoreTodo(taskId);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to restore task', { tone: 'error' });
      return;
    }
    const restored = res.data;
    if (snapshot.value) {
      const restoredSubIds = new Set((restored.subtasks ?? []).map((s) => s.subtaskId));
      const nextDeleted = snapshot.value.deletedTodos.filter(
        (item) => item.taskId !== restored.taskId && !restoredSubIds.has(item.taskId),
      );
      if (restored.parentId) {
        const restoredSub = {
          subtaskId: restored.taskId,
          version: restored.version,
          projectId: restored.projectId,
          taskId: restored.parentId,
          title: restored.title,
          done: restored.done,
          sortOrder: 0,
          status: restored.status,
          priority: restored.priority,
          description: restored.description,
          startDate: restored.startDate,
          dueDate: restored.dueDate,
          projectName: restored.projectName,
          tags: restored.tags,
          reminderAt: restored.reminderAt,
          reminderNotifiedFor: restored.reminderNotifiedFor,
          completedAt: restored.completedAt,
          cancelledAt: restored.cancelledAt,
          deletedAt: '',
          createdAt: restored.createdAt,
          updatedAt: restored.updatedAt,
        };
        snapshot.value = {
          ...snapshot.value,
          deletedTodos: nextDeleted,
          todos: snapshot.value.todos.map((parent) => {
            if (parent.taskId !== restored.parentId) return parent;
            const subs = parent.subtasks ?? [];
            const exists = subs.some((s) => s.subtaskId === restored.taskId);
            const maxSort = subs.reduce((acc, s) => Math.max(acc, s.sortOrder), 0);
            return {
              ...parent,
              subtasks: exists
                ? subs.map((s) => (s.subtaskId === restored.taskId ? { ...restoredSub, sortOrder: s.sortOrder } : s))
                : [...subs, { ...restoredSub, sortOrder: maxSort + 10 }],
            };
          }),
        };
      } else {
        const exists = snapshot.value.todos.some((item) => item.taskId === restored.taskId);
        snapshot.value = {
          ...snapshot.value,
          deletedTodos: nextDeleted,
          todos: exists
            ? snapshot.value.todos.map((item) => (item.taskId === restored.taskId ? restored : item))
            : [restored, ...snapshot.value.todos],
        };
      }
    } else {
      await loadAll();
    }
    selectedTaskId.value = restored.taskId;
    showNotice(tr('todos.restoredNotice', { title: restored.title }));
  }

  function requestPurgeTodo(taskId: string): void {
    const target = deletedTodos.value.find((item) => item.taskId === taskId);
    if (!target) return;
    pendingDeleteTodoId.value = taskId;
    openModal('purgeTodoConfirm');
  }

  async function confirmPurgeTodo(): Promise<void> {
    const taskId = pendingDeleteTodoId.value;
    if (!taskId || !window.oneark || deleteBusy.value) return;
    deleteBusy.value = true;
    try {
      const res = await window.oneark.workbench.purgeDeletedTodo(taskId);
      if (!res.isSuccess) {
        showNotice(res.errorMsg || 'Failed to permanently delete task', { tone: 'error' });
        return;
      }
      if (snapshot.value) {
        snapshot.value = {
          ...snapshot.value,
          deletedTodos: snapshot.value.deletedTodos.filter((item) => item.taskId !== taskId),
        };
      }
      pendingDeleteTodoId.value = null;
      closeModal(true);
      showNotice(tr('todos.purgedNotice'));
    } finally {
      deleteBusy.value = false;
    }
  }

  function requestEmptyTrash(): void {
    if (!deletedTodos.value.length) return;
    openModal('emptyTrashConfirm');
  }

  async function confirmEmptyTrash(): Promise<void> {
    if (!window.oneark || deleteBusy.value) return;
    deleteBusy.value = true;
    try {
      const res = await window.oneark.workbench.emptyDeletedTodos();
      if (!res.isSuccess) {
        showNotice(res.errorMsg || 'Failed to empty trash', { tone: 'error' });
        return;
      }
      if (snapshot.value) {
        snapshot.value = {
          ...snapshot.value,
          deletedTodos: [],
        };
      }
      closeModal(true);
      showNotice(tr('todos.trashEmptiedNotice', { n: res.data?.purgedCount ?? 0 }));
    } finally {
      deleteBusy.value = false;
    }
  }

  async function handleCreateParentTodo(sourceTaskId: string, parentTitle: string): Promise<void> {
    const title = parentTitle.trim();
    if (!title || !window.oneark) return;
    const result = await window.oneark.workbench.createParent(sourceTaskId, title);
    if (!result.isSuccess || !result.data) {
      showNotice(result.errorMsg || 'Failed to create parent task', { tone: 'error' });
      return;
    }
    const { parent, removedTaskId } = result.data;
    if (snapshot.value) {
      const filtered = snapshot.value.todos
        .filter((item) => item.taskId !== removedTaskId && item.taskId !== parent.taskId)
        .map((item) =>
          (item.subtasks ?? []).some((s) => s.subtaskId === removedTaskId)
            ? { ...item, subtasks: (item.subtasks ?? []).filter((s) => s.subtaskId !== removedTaskId) }
            : item,
        );
      snapshot.value = {
        ...snapshot.value,
        todos: [parent, ...filtered],
      };
    } else {
      await loadAll();
    }
    selectedTaskId.value = parent.taskId;
  }

  async function handlePromoteSubtask(subtaskId: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.promoteSubtask(subtaskId);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to promote subtask', { tone: 'error' });
      return;
    }
    const { parent, created } = res.data;
    if (snapshot.value) {
      snapshot.value = {
        ...snapshot.value,
        todos: [
          created,
          ...snapshot.value.todos.map((item) => (item.taskId === parent.taskId ? parent : item)),
        ],
      };
    }
    selectedTaskId.value = created.taskId;
    showNotice(tr('todos.promotedNotice', { title: created.title }));
  }

  async function handleAddSubtask(taskId: string, title: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.addSubtask(taskId, title);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to add subtask', { tone: 'error' });
      return;
    }
    replaceTodoInSnapshot(res.data);
  }

  async function handleToggleSubtask(subtaskId: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.toggleSubtask(subtaskId);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to toggle subtask', { tone: 'error' });
      return;
    }
    replaceTodoInSnapshot(res.data);
  }

  async function handleDeleteSubtask(subtaskId: string): Promise<void> {
    if (!window.oneark) return;
    const sub = findAnyTodoById(subtaskId);
    const res = await window.oneark.workbench.deleteSubtask(subtaskId);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to delete subtask', { tone: 'error' });
      return;
    }
    if (snapshot.value) {
      replaceTodoInSnapshot(res.data);
      if (sub) {
        const deletedChild: WorkbenchTodo = {
          ...sub,
          parentId: res.data.taskId,
          parentTitle: res.data.title,
          deletedAt: new Date().toISOString(),
          subtasks: [],
        };
        snapshot.value = {
          ...snapshot.value,
          deletedTodos: [
            deletedChild,
            ...snapshot.value.deletedTodos.filter((item) => item.taskId !== subtaskId),
          ],
        };
      }
    } else {
      await loadAll();
    }
    if (selectedTaskId.value === subtaskId) {
      selectedTaskId.value = res.data.taskId;
    }
    showNotice(tr('todos.deletedSingleNotice', { title: sub?.title || tr('todos.subtasksLabel') }), {
      actionLabel: tr('btn.undo'),
      onAction: () => void handleRestoreTodo(subtaskId),
    });
  }

  async function handleReorderSubtasks(taskId: string, orderedSubtaskIds: string[]): Promise<void> {
    if (!window.oneark || !Array.isArray(orderedSubtaskIds) || orderedSubtaskIds.length < 2) return;
    const plainIds = orderedSubtaskIds.map((id) => String(id));
    const currentParent = snapshot.value?.todos.find((item) => item.taskId === taskId) ?? null;
    const previousSubtasks = currentParent ? [...(currentParent.subtasks ?? [])] : null;

    // Kick off IPC first so preload captures pre-mutation expectedVersion, then apply 0ms optimistic reorder
    const reqPromise = window.oneark.workbench.reorderSubtasks(taskId, plainIds);

    if (snapshot.value && currentParent && previousSubtasks && previousSubtasks.length > 1) {
      const byId = new Map(previousSubtasks.map((s) => [s.subtaskId, s]));
      const seen = new Set<string>();
      const optimistic = [];
      for (const id of plainIds) {
        const hit = byId.get(id);
        if (hit && !seen.has(id)) {
          seen.add(id);
          optimistic.push(hit);
        }
      }
      for (const s of previousSubtasks) {
        if (!seen.has(s.subtaskId)) {
          seen.add(s.subtaskId);
          optimistic.push(s);
        }
      }
      const nextSubs = optimistic.map((s, idx) => ({ ...s, sortOrder: (idx + 1) * 10 }));
      snapshot.value = {
        ...snapshot.value,
        todos: snapshot.value.todos.map((item) =>
          item.taskId === taskId ? { ...item, subtasks: nextSubs } : item,
        ),
      };
    }

    const res = await reqPromise;
    if (!res.isSuccess || !res.data) {
      if (snapshot.value && previousSubtasks) {
        snapshot.value = {
          ...snapshot.value,
          todos: snapshot.value.todos.map((item) =>
            item.taskId === taskId ? { ...item, subtasks: previousSubtasks } : item,
          ),
        };
      }
      showNotice(res.errorMsg || 'Failed to reorder subtasks', { tone: 'error' });
      return;
    }
    replaceTodoInSnapshot(res.data);
  }

  async function handleAttachTodoAsSubtask(parentTaskId: string, sourceTaskId: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.attachTodoAsSubtask(parentTaskId, sourceTaskId);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to attach existing task', { tone: 'error' });
      return;
    }
    const { parent, removedTaskId } = res.data;
    if (snapshot.value) {
      snapshot.value = {
        ...snapshot.value,
        todos: snapshot.value.todos
          .filter((item) => item.taskId !== removedTaskId)
          .map((item) => {
            if (item.taskId === parent.taskId) return parent;
            if ((item.subtasks ?? []).some((s) => s.subtaskId === removedTaskId)) {
              return {
                ...item,
                subtasks: (item.subtasks ?? []).filter((s) => s.subtaskId !== removedTaskId),
              };
            }
            return item;
          }),
      };
    }
    activeReminders.value = activeReminders.value.filter((r) => r.taskId !== removedTaskId);
    if (selectedTaskId.value === removedTaskId) {
      selectedTaskId.value = parent.taskId;
    }
    showNotice(tr('todos.attachedParentNotice', { parent: parent.title }));
  }

  async function handleToggleTodo(taskId: string): Promise<void> {
    if (!window.oneark) return;
    const res = await window.oneark.workbench.toggleTodo(taskId);
    if (!res.isSuccess || !res.data) {
      showNotice(res.errorMsg || 'Failed to toggle task', { tone: 'error' });
      return;
    }
    const updated = res.data;
    replaceTodoInSnapshot(updated);
    if (updated.status === 'done') {
      activeReminders.value = activeReminders.value.filter((r) => r.taskId !== taskId);
    }
    if (modalKind.value === 'taskDetail') {
      closeModal();
    }
    if (searchOpen.value) {
      void runSearch();
    }
  }
  return {
    deleteBusy,
    deletedTodos,
    pendingDeleteTodo,
    handleCreateTodoDirect,
    handleUpdateTodo,
    handleDeferTodo,
    handleDeleteTodo,
    confirmDeleteTodo,
    handleRestoreTodo,
    requestPurgeTodo,
    confirmPurgeTodo,
    requestEmptyTrash,
    confirmEmptyTrash,
    handleCreateParentTodo,
    handlePromoteSubtask,
    handleAddSubtask,
    handleToggleSubtask,
    handleDeleteSubtask,
    handleReorderSubtasks,
    handleAttachTodoAsSubtask,
    handleToggleTodo,
  };
}
