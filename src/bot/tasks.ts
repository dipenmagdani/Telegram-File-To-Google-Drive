export type TaskInfo = {
  id: string;
  chatId: number;
  isCancelled: boolean;
  abortControllers: AbortController[];
};

const taskIdToTask = new Map<string, TaskInfo>();

export function createTask(chatId: number): TaskInfo {
  const id = `${chatId}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const task: TaskInfo = {
    id,
    chatId,
    isCancelled: false,
    abortControllers: [],
  };
  taskIdToTask.set(id, task);
  return task;
}

export function getTask(taskId: string): TaskInfo | undefined {
  return taskIdToTask.get(taskId);
}

export function registerAbortController(
  taskId: string,
  controller: AbortController
) {
  const task = taskIdToTask.get(taskId);
  if (!task) return;
  task.abortControllers.push(controller);
}

export function cancelTask(taskId: string): boolean {
  const task = taskIdToTask.get(taskId);
  if (!task) return false;
  if (task.isCancelled) return true;
  task.isCancelled = true;
  for (const ac of task.abortControllers) {
    try {
      ac.abort();
    } catch {}
  }
  return true;
}

export function isTaskCancelled(taskId: string): boolean {
  const task = taskIdToTask.get(taskId);
  return !!task?.isCancelled;
}

export function clearTask(taskId: string) {
  taskIdToTask.delete(taskId);
}
