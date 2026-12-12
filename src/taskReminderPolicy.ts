import crypto from 'node:crypto';
import type { SimulationState, Task, TaskReminder, User } from './types.js';
import { canReadFacultyTask, userScope } from './userAccess.js';
import { isUserActive } from './userLifecycle.js';

export type TaskReminderContext = {
  schema: 1;
  taskId: string;
  taskVersion: number;
  reminderId: string | null;
  cycle: string;
  recipientId: string;
  telegramId: string;
};

const PREFIX = 'task_reminder:v2:';
export const taskReminderCycle = (task: Task, reminder: TaskReminder) => reminder.type === 'before_deadline'
  ? 'once' : (reminder.lastSentAt || task.createdAt || 'initial');

export function taskReminderContext(task: Task, reminder: TaskReminder | undefined, recipient: Pick<User, 'id' | 'telegramId'>): TaskReminderContext {
  return { schema: 1, taskId: task.id, taskVersion: Number(task.version || 1), reminderId: reminder?.id ?? null,
    cycle: reminder ? taskReminderCycle(task, reminder) : `manual:${crypto.randomUUID()}`,
    recipientId: recipient.id, telegramId: String(recipient.telegramId || '') };
}

// Keep the context in the existing persisted dedupe key; no second queue or
// optional storage field that an older reader could silently drop.
export function taskReminderDeliveryKey(context: TaskReminderContext) {
  return `${PREFIX}${encodeURIComponent(JSON.stringify(context))}`;
}

export function readTaskReminderContext(key: string): TaskReminderContext | undefined {
  if (!key.startsWith(PREFIX) || key.length > 4096) return undefined;
  try {
    const value = JSON.parse(decodeURIComponent(key.slice(PREFIX.length)));
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'cycle,recipientId,reminderId,schema,taskId,taskVersion,telegramId'
      || value.schema !== 1 || !Number.isSafeInteger(value.taskVersion) || value.taskVersion < 1
      || !['taskId', 'cycle', 'recipientId'].every(field => typeof value[field] === 'string'
        && value[field].length > 0 && value[field].length <= 200 && value[field].trim() === value[field]
        && !/[\u0000-\u001f\u007f]/.test(value[field]))
      || (value.reminderId === null ? !/^manual:[a-f0-9-]{36}$/.test(value.cycle)
        : typeof value.reminderId !== 'string' || !value.reminderId || value.reminderId.length > 200
          || value.reminderId.trim() !== value.reminderId || /[\u0000-\u001f\u007f]/.test(value.reminderId))
      || typeof value.telegramId !== 'string' || !/^\d{0,30}$/.test(value.telegramId)) return undefined;
    return value;
  } catch { return undefined; }
}

export function canDeliverTaskReminder(state: SimulationState, context: TaskReminderContext, chatId?: string | number) {
  const task = state.tasks.find(task => task.id === context.taskId);
  const user = state.users.find(user => user.id === context.recipientId);
  if (!task || task.facultyWorkflow !== undefined || task.status === 'cancelled' || (task.status === 'completed' && context.reminderId !== null)
    || Number(task.version || 1) !== context.taskVersion || !user?.registered || !isUserActive(user)
    || !userScope(user) || !(task.assignedTo || []).includes(user.id)
    || String(user.telegramId || '') !== context.telegramId
    || (chatId !== undefined && context.telegramId !== String(chatId))) return false;
  if (userScope(user) === 'faculty' && !canReadFacultyTask(state, user, task)) return false;
  if (context.reminderId === null) return /^manual:[a-f0-9-]{36}$/.test(context.cycle);
  const reminder = task.reminders?.find(reminder => reminder.id === context.reminderId);
  return Boolean(reminder && taskReminderCycle(task, reminder) === context.cycle
    && (reminder.type !== 'before_deadline' || !reminder.sentAt));
}

export function acknowledgeTaskReminders(state: SimulationState, outcomes: Array<{ context: TaskReminderContext; delivered: boolean }>, now: Date) {
  const groups = new Map<string, typeof outcomes>();
  const byTask = new Map<string, typeof outcomes>();
  for (const outcome of outcomes) {
    if (outcome.context.reminderId === null) continue;
    const { taskId, taskVersion, reminderId, cycle } = outcome.context;
    const key = JSON.stringify([taskId, taskVersion, reminderId, cycle]);
    groups.set(key, [...(groups.get(key) || []), outcome]);
    byTask.set(taskId, [...(byTask.get(taskId) || []), outcome]);
  }
  // Evaluate every cycle before changing any version: one task can have several
  // due reminders, and its own acknowledgement must not invalidate its siblings.
  // Do not advance the task version while a sibling cycle still has a pending
  // recipient: retries must retain the same keys for already-sent recipients.
  const readyTasks = new Set([...byTask.entries()]
    .filter(([, taskOutcomes]) => taskOutcomes.every(outcome => outcome.delivered && canDeliverTaskReminder(state, outcome.context)))
    .map(([taskId]) => taskId));
  const eligible = [...groups.values()].filter(group => readyTasks.has(group[0].context.taskId));
  const changed = new Set<Task>();
  for (const group of eligible) {
    const context = group[0].context;
    const task = state.tasks.find(task => task.id === context.taskId)!;
    const reminder = task.reminders!.find(reminder => reminder.id === context.reminderId)!;
    if (reminder.type === 'before_deadline') reminder.sentAt = now.toISOString();
    else reminder.lastSentAt = now.toISOString();
    changed.add(task);
  }
  for (const task of changed) task.version = Number(task.version || 1) + 1;
  return changed.size;
}
