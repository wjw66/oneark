import type { WorkbenchTodo, TodoSubtask } from '../../../contracts';

export function findTask(tasks: WorkbenchTodo[], id: string | null) {
  if (!id) return null;
  const task = tasks.find((item) => item.taskId === id);
  if (task) return task;
  for (const parent of tasks) {
    const sub = parent.subtasks.find((item) => item.subtaskId === id);
    if (sub) return subtaskToWorkbenchTodo(sub, parent);
  }
  return null;
}

function subtaskToWorkbenchTodo(sub: TodoSubtask, parent: WorkbenchTodo): WorkbenchTodo {
  const status = sub.status ?? (sub.done ? 'done' : 'active');
  return {
    taskId: sub.subtaskId,
    version: sub.version,
    projectId: sub.projectId,
    parentId: parent.taskId,
    parentTitle: parent.title,
    title: sub.title,
    subtitle: sub.dueDate || sub.startDate || '',
    done: status === 'done',
    status,
    priority: sub.priority ?? parent.priority ?? 'P2',
    description: sub.description ?? '',
    startDate: sub.startDate ?? '',
    dueDate: sub.dueDate ?? '',
    projectName: sub.projectName ?? parent.projectName ?? '',
    tags: sub.tags ?? [],
    reminderAt: sub.reminderAt ?? '',
    reminderNotifiedFor: sub.reminderNotifiedFor ?? '',
    completedAt: sub.completedAt ?? '',
    cancelledAt: sub.cancelledAt ?? '',
    deletedAt: sub.deletedAt ?? '',
    createdAt: sub.createdAt ?? '',
    updatedAt: sub.updatedAt ?? '',
    subtasks: [],
  };
}
