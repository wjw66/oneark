import type { DataDb } from '../../storage/data-db';
import { StorageError } from '../../storage/errors';
import type { CommandContext, TodoCreateInput, TodoPatch } from '../../../contracts';

export const taskOperations = [
  'create-todo',
  'update-todo',
  'toggle-todo',
  'defer-todo',
  'delete-todo',
  'restore-todo',
  'purge-deleted-todo',
  'empty-deleted-todos',
  'promote-subtask',
  'add-subtask',
  'toggle-subtask',
  'delete-subtask',
  'reorder-subtasks',
  'attach-todo-as-subtask',
  'create-parent',
] as const;
export type TaskOperation = (typeof taskOperations)[number];
interface TaskInput extends Partial<TodoCreateInput> {
  taskId?: string;
  subtaskId?: string;
  sourceTaskId?: string;
  parentTaskId?: string;
  orderedSubtaskIds?: string[];
  patch?: TodoPatch;
  keepSubtasks?: boolean;
  preset?: '15m' | '1h' | 'tomorrow' | 'next_week';
}

export function executeTask(db: DataDb, ctx: CommandContext, op: TaskOperation, input: TaskInput = {}) {
  return db.execute(ctx, op, input, () => {
    const id = String(input.taskId ?? input.subtaskId ?? input.sourceTaskId ?? '');
    const current = id ? db.getTodoById(id, { includeDeleted: true }) : null;
    if (ctx.expectedVersion !== undefined && current?.version !== ctx.expectedVersion)
      throw new StorageError('STALE_TASK', '待办已变化，请刷新后比对。');
    switch (op) {
      case 'create-todo':
        return db.createTodo({ ...input, title: String(input.title ?? '') });
      case 'update-todo':
        if (
          !input.patch ||
          (input.patch.status && !['active', 'done', 'cancelled'].includes(input.patch.status))
        )
          throw new StorageError('INVALID_PATCH', '待办字段无效');
        return db.updateTodo(id, input.patch);
      case 'toggle-todo':
        return db.toggleTodo(id);
      case 'defer-todo': {
        if (!input.preset || !['15m', '1h', 'tomorrow', 'next_week'].includes(input.preset))
          throw new StorageError('INVALID_DEFER_PRESET', '延期选项无效');
        return db.deferTodo(id, input.preset);
      }
      case 'delete-todo':
        return db.deleteTodo(id, { keepSubtasks: !!input.keepSubtasks });
      case 'restore-todo':
        return db.restoreTodo(id);
      case 'purge-deleted-todo':
        db.purgeDeletedTodo(id);
        return { purged: true };
      case 'empty-deleted-todos':
        return { purgedCount: db.emptyDeletedTodos() };
      case 'promote-subtask':
        return db.promoteSubtaskToTodo(id);
      case 'add-subtask':
        return db.addSubtask(id, String(input.title ?? ''));
      case 'toggle-subtask':
        return db.toggleSubtask(id);
      case 'delete-subtask':
        return db.deleteSubtask(id);
      case 'reorder-subtasks':
        if (!Array.isArray(input.orderedSubtaskIds)) {
          throw new StorageError('INVALID_PATCH', '子任务排序列表无效');
        }
        return db.reorderSubtasks(
          id,
          input.orderedSubtaskIds.map((subId) => String(subId)),
        );
      case 'attach-todo-as-subtask':
        return db.attachTodoAsSubtask(String(input.parentTaskId ?? ''), id);
      case 'create-parent': {
        if (!current || current.deletedAt) throw new StorageError('TODO_NOT_FOUND', '原任务已不存在');
        const parent = db.createTodo({
          title: String(input.title ?? ''),
          priority: current.priority,
          projectId: current.projectId,
          projectName: current.projectName,
        });
        return db.attachTodoAsSubtask(parent.taskId, id);
      }
      default:
        throw new StorageError('UNKNOWN_COMMAND', '不支持的任务操作');
    }
  });
}
