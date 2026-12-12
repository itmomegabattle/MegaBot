import type { NotificationDelivery, SimulationState, Task } from './types.js';
import { canReadFacultyTask, userScope } from './userAccess.js';
import { createNotificationDelivery } from './notificationDelivery.js';
import { findUserByTelegramIdentity } from './telegramIdentity.js';

// Bounded pilot reserve: 80 people × 60 batches with return/resubmit + one deadline change = 20,400.
// Keep terminal records for delivery history/dedupe; do not evict unknown or sent records to admit work.
export const FACULTY_TASK_NOTIFICATION_LIMIT = 30_000;
export function facultyTaskNotificationCapacity(state: SimulationState) {
  const used = (state.settings?.notificationDeliveries || []).filter(item => item.category === 'faculty_task').length;
  return { used, limit: FACULTY_TASK_NOTIFICATION_LIMIT, remaining: Math.max(0, FACULTY_TASK_NOTIFICATION_LIMIT - used), warning: used >= FACULTY_TASK_NOTIFICATION_LIMIT * .75 };
}
export type FacultyTaskNotificationContext = {
  schema: 1; taskId: string; taskVersion: number; action: 'assigned' | 'submit' | 'accept' | 'return' | 'deadline'; recipientId: string; telegramId: string;
  accessVersion?: number; actorRevision?: number;
};
const PREFIX = 'faculty_task:v1:';
export const facultyTaskNotificationKey = (context: FacultyTaskNotificationContext) => PREFIX + encodeURIComponent(JSON.stringify(context));
export const facultyTaskNotificationText = (action: FacultyTaskNotificationContext['action']) => action === 'assigned'
  ? 'Назначена факультетская задача. Открой задачу в приложении.' : action === 'deadline'
  ? 'Срок факультетской задачи изменён. Актуальная дата доступна в карточке задачи.' : action === 'submit'
  ? 'Результат факультетской задачи ожидает проверки. Открой задачу в приложении.'
  : action === 'accept' ? 'Результат факультетской задачи принят. Открой задачу в приложении.'
    : 'Факультетская задача возвращена на доработку. Причина доступна в карточке задачи.';

export function readFacultyTaskNotificationContext(key: string): FacultyTaskNotificationContext | undefined {
  if (!key.startsWith(PREFIX) || key.length > 4096) return undefined;
  try {
    const value = JSON.parse(decodeURIComponent(key.slice(PREFIX.length)));
    if (!value || Array.isArray(value) || typeof value !== 'object'
      || Object.keys(value).sort().join(',') !== (['assigned', 'deadline'].includes(value.action)
        ? 'accessVersion,action,actorRevision,recipientId,schema,taskId,taskVersion,telegramId' : 'action,recipientId,schema,taskId,taskVersion,telegramId')
      || value.schema !== 1 || !['assigned', 'submit', 'accept', 'return', 'deadline'].includes(value.action)
      || ['assigned', 'deadline'].includes(value.action) && (!Number.isSafeInteger(value.accessVersion) || value.accessVersion < 1
        || !Number.isSafeInteger(value.actorRevision) || value.actorRevision < 0 || (value.action === 'assigned' ? value.taskVersion !== 1 : value.taskVersion < 2))
      || !Number.isSafeInteger(value.taskVersion) || value.taskVersion < 1
      || !['taskId', 'recipientId'].every(field => typeof value[field] === 'string' && value[field].length <= 128
        && /^[\p{L}\p{N}_.:-]+$/u.test(value[field]))
      || typeof value.telegramId !== 'string' || !/^[1-9]\d{0,29}$/.test(value.telegramId)) return undefined;
    return value;
  } catch { return undefined; }
}

export function canDeliverFacultyTaskNotification(state: SimulationState, context: FacultyTaskNotificationContext, chatId: string | number) {
  const task = state.tasks.find(item => item.id === context.taskId);
  const user = state.users.find(item => item.id === context.recipientId);
  // A deadline edit must not silently cancel the current result/review notice.
  const event = task?.facultyWorkflow?.history.filter(event => context.action === 'deadline' ? event.action === 'deadline' : event.action !== 'deadline').at(-1);
  if (!task || !user || task.status === 'cancelled' || !Number.isSafeInteger(task.version) || task.version! < context.taskVersion
    || String(user.telegramId || '') !== context.telegramId || String(chatId) !== context.telegramId) return false;
  if (context.action === 'assigned') {
    const access = state.settings?.facultyModule?.accessByUser[user.id];
    const batch = state.settings?.facultyModule?.taskBatches?.find(item => item.id === task.facultyWorkflow?.batchId);
    return Boolean(batch && batch.taskIds[task.facultyId!] === task.id && batch.targets[task.facultyId!]?.includes(user.id)
      && findUserByTelegramIdentity(state, context.telegramId)?.id === user.id
      && batch.membershipVersions[user.id] === context.accessVersion && access?.version === context.accessVersion && access.status === 'approved'
      && (user.telegramInviteVersion || 0) === context.actorRevision && canReadFacultyTask(state, user, task)
      && ['new', 'in_progress'].includes(task.facultyWorkflow!.phase));
  }
  if (context.action === 'deadline') {
    const access = state.settings?.facultyModule?.accessByUser[user.id];
    return Boolean(event?.version === context.taskVersion && event.toDeadline === task.deadline && task.status !== 'completed'
      && findUserByTelegramIdentity(state, context.telegramId)?.id === user.id && canReadFacultyTask(state, user, task)
      && access?.status === 'approved' && access.version === context.accessVersion && (user.telegramInviteVersion || 0) === context.actorRevision);
  }
  if (event?.version !== context.taskVersion || event.action !== context.action) return false;
  return context.action === 'submit'
    ? task.facultyWorkflow?.phase === 'review' && userScope(user) === 'core' && (user.role === 'admin' || task.creatorId === user.id)
    : canReadFacultyTask(state, user, task)
      && task.facultyWorkflow?.phase === (context.action === 'accept' ? 'completed' : 'in_progress');
}

// Keep the durable sent record for dedupe/history. Only its known Telegram message is removed.
export function facultyTaskNoticeCleanup(state: SimulationState, delivery: NotificationDelivery, nowMs = Date.now()): 'delete' | 'expired' | undefined {
  if (delivery.category !== 'faculty_task' || delivery.status !== 'sent' || delivery.telegramDeletedAt || delivery.telegramDeleteAbandonedAt
    || !Number.isSafeInteger(delivery.telegramMessageId) || delivery.telegramMessageId! <= 0) return;
  const context = readFacultyTaskNotificationContext(delivery.dedupeKey);
  const sentMs = Date.parse(delivery.sentAt || '');
  if (!context || context.telegramId !== delivery.chatId || !Number.isFinite(sentMs) || sentMs > nowMs) return;
  const age = nowMs - sentMs;
  if (age >= 48 * 60 * 60_000) return 'expired';
  if (delivery.telegramDeleteRetryAt && Date.parse(delivery.telegramDeleteRetryAt) > nowMs) return;
  if (age >= 47 * 60 * 60_000 || !canDeliverFacultyTaskNotification(state, context, delivery.chatId)) return 'delete';
}

// Called on the command's private draft, before receipt/publish. No network here.
export function queueFacultyTaskNotifications(state: SimulationState, task: Task, now: Date, assignment?: 'assigned') {
  const action = assignment || task.facultyWorkflow!.history.at(-1)!.action;
  if (action === 'start') return true;
  const recipients = state.users.filter(user => action === 'submit'
    ? userScope(user) === 'core' && (user.id === task.creatorId || user.role === 'admin')
    : canReadFacultyTask(state, user, task));
  const contexts = recipients.map(user => ({ schema: 1 as const, taskId: task.id, taskVersion: task.version!,
    action: action as FacultyTaskNotificationContext['action'], recipientId: user.id, telegramId: String(user.telegramId || ''),
    ...(['assigned', 'deadline'].includes(action) ? { accessVersion: state.settings?.facultyModule?.accessByUser[user.id]?.version, actorRevision: user.telegramInviteVersion || 0 } : {}) }))
    .filter(context => readFacultyTaskNotificationContext(facultyTaskNotificationKey(context)) && canDeliverFacultyTaskNotification(state, context, context.telegramId));
  const deliveries = state.settings.notificationDeliveries ||= [];
  if (facultyTaskNotificationCapacity(state).used + contexts.length > FACULTY_TASK_NOTIFICATION_LIMIT) return false;
  for (const context of contexts) deliveries.push(createNotificationDelivery({
    category: 'faculty_task', dedupeKey: facultyTaskNotificationKey(context), recipientId: context.recipientId, chatId: context.telegramId,
    text: facultyTaskNotificationText(context.action),
  }, now));
  return true;
}
