import type { Task } from './types.js';

export class TaskCommandError extends Error {
  constructor(public code: 'cancelled' | 'completed' | 'not_assigned' | 'review_required', message: string) {
    super(message);
  }
}

export function assertLegacyTaskCommand(task: Task) {
  if (task.facultyWorkflow !== undefined) {
    throw new TaskCommandError('review_required', 'Эта задача требует сдачи результата и проверки организатором. Открой карточку в приложении.');
  }
}

export type ReleaseTaskAssigneeResult = {
  changed: boolean;
  becameOpen: boolean;
  remainingAssigneeIds: string[];
};

export function releaseTaskAssignee(task: Task, userId: string): ReleaseTaskAssigneeResult {
  assertLegacyTaskCommand(task);
  const assignees = [...new Set((task.assignedTo || []).map(String).filter(Boolean))];
  if (!assignees.includes(userId)) {
    return { changed: false, becameOpen: task.status === 'open', remainingAssigneeIds: assignees };
  }
  const remainingAssigneeIds = assignees.filter((id) => id !== userId);
  task.assignedTo = remainingAssigneeIds.length ? remainingAssigneeIds : null;
  if (!remainingAssigneeIds.length) task.status = 'open';
  task.version = Number(task.version || 1) + 1;
  return { changed: true, becameOpen: !remainingAssigneeIds.length, remainingAssigneeIds };
}
