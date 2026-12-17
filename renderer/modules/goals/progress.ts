import type { GoalOverview, WorkbenchTodo } from '../../../contracts';

export interface GoalProgress {
  tasksDone: number;
  tasksTotal: number;
  milestonesDone: number;
  milestonesTotal: number;
}

export function goalTasks(todos: WorkbenchTodo[]) {
  return todos.flatMap((todo) => [
    { taskId: todo.taskId, title: todo.title, status: todo.status, done: todo.done },
    ...todo.subtasks.map((subtask) => ({
      taskId: subtask.subtaskId,
      title: subtask.title,
      status: subtask.status,
      done: subtask.done,
    })),
  ]);
}

export function goalProgress(overview: GoalOverview, todos: WorkbenchTodo[]) {
  const progress = new Map<string, GoalProgress>();
  for (const goal of overview.goals) {
    progress.set(goal.goalId, { tasksDone: 0, tasksTotal: 0, milestonesDone: 0, milestonesTotal: 0 });
  }
  const tasks = new Map(goalTasks(todos).map((task) => [task.taskId, task]));
  for (const link of overview.tasks) {
    const count = progress.get(link.goalId);
    const task = tasks.get(link.taskId);
    if (!count || !task || task.status === 'cancelled') continue;
    count.tasksTotal++;
    if (task.done) count.tasksDone++;
  }
  for (const milestone of overview.milestones) {
    const count = milestone.goalId ? progress.get(milestone.goalId) : undefined;
    if (!count || milestone.status === 'cancelled') continue;
    count.milestonesTotal++;
    if (milestone.status === 'achieved') count.milestonesDone++;
  }
  return progress;
}
