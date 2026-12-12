import { meetingPhase } from './meetingLifecycle.js';
import type { SimulationState, Task, User } from './types.js';

export type OrphanReference = {
  entity: 'availability' | 'event' | 'meeting' | 'message' | 'task';
  entityId: string;
  field: string;
  userId: string;
};

export type UserDeactivationImpact = {
  activeTaskIds: string[];
  retainedReviewTaskIds: string[];
  hostedScheduledMeetingIds: string[];
};

export function isUserActive(user?: User) {
  return Boolean(user && user.active !== false && !user.deactivatedAt);
}

export function restoreCoreUser(state: SimulationState, userId: string, expectedDeactivatedAt: string) {
  const user = state.users.find(candidate => candidate.id === userId);
  if (!user || !['admin', 'organizer'].includes(user.role)) return { ok: false as const, status: 404, error: 'Отключённый участник команды не найден' };
  if (isUserActive(user) || !expectedDeactivatedAt || user.deactivatedAt !== expectedDeactivatedAt) return { ok: false as const, status: 409, error: 'Состояние участника изменилось. Обнови список.' };
  if (!Number.isSafeInteger((user.telegramInviteVersion || 0) + 1)) return { ok: false as const, status: 409, error: 'Достигнут лимит версий приглашения' };
  user.active = true;
  user.registered = false;
  user.telegramInviteVersion = (user.telegramInviteVersion || 0) + 1;
  delete user.deactivatedAt; delete user.deactivatedBy;
  delete user.telegramInviteHash; delete user.telegramInviteExpiresAt;
  return { ok: true as const, user };
}

function isUnfinishedTask(task: Task) {
  return task.status !== 'completed' && task.status !== 'cancelled';
}

export function userDeactivationImpact(state: SimulationState, userId: string): UserDeactivationImpact {
  const now = new Date();
  return {
    activeTaskIds: state.tasks
      .filter((task) => task.facultyWorkflow === undefined && isUnfinishedTask(task) && (task.assignedTo || []).includes(userId))
      .map((task) => task.id),
    retainedReviewTaskIds: state.tasks
      .filter((task) => task.facultyWorkflow !== undefined && isUnfinishedTask(task) && (task.assignedTo || []).includes(userId))
      .map((task) => task.id),
    hostedScheduledMeetingIds: state.meetings
      .filter((meeting) => meeting.status === 'scheduled' && meeting.hostId === userId && meetingPhase(meeting, now) !== 'past')
      .map((meeting) => meeting.id),
  };
}

export function deactivateUser(
  state: SimulationState,
  userId: string,
  actorId: string,
  confirmedTaskRelease = false,
) {
  const user = state.users.find((candidate) => candidate.id === userId);
  if (!user) return { ok: false as const, status: 404, error: 'Участник не найден' };
  const facultyAccess = state.settings?.facultyModule?.accessByUser[userId];
  if (facultyAccess?.status === 'approved' && facultyAccess.version >= Number.MAX_SAFE_INTEGER) {
    return { ok: false as const, status: 409, error: 'Достигнут лимит версий допуска. Требуется проверка администратора.' };
  }
  const at = new Date().toISOString();
  const revokeFacultyAccess = () => {
    if (facultyAccess?.status !== 'approved') return;
    facultyAccess.status = 'revoked';
    facultyAccess.version++;
    facultyAccess.decidedBy = actorId;
    facultyAccess.decidedAt = at;
  };
  if (!isUserActive(user)) {
    revokeFacultyAccess();
    return { ok: true as const, user, impact: userDeactivationImpact(state, userId) };
  }

  if (user.role === 'admin') {
    const activeAdminCount = state.users.filter((candidate) => candidate.role === 'admin' && isUserActive(candidate)).length;
    if (activeAdminCount <= 1) {
      return { ok: false as const, status: 409, error: 'Нельзя деактивировать последнего активного администратора' };
    }
  }

  const impact = userDeactivationImpact(state, userId);
  if (impact.hostedScheduledMeetingIds.length) {
    return {
      ok: false as const,
      status: 409,
      error: 'Сначала назначьте другого организатора для будущих встреч',
      code: 'scheduled_meetings_require_reassignment',
      impact,
    };
  }
  if (impact.activeTaskIds.length && !confirmedTaskRelease) {
    return {
      ok: false as const,
      status: 409,
      error: 'У участника есть незавершённые задачи. Подтвердите возврат этих задач в работу.',
      code: 'active_tasks_require_confirmation',
      impact,
    };
  }

  if (confirmedTaskRelease) {
    state.tasks.forEach((task) => {
      // Review assignments identify historical submissions; access is revoked on
      // the user, without turning this task into an open legacy board item.
      if (task.facultyWorkflow !== undefined || !isUnfinishedTask(task) || !(task.assignedTo || []).includes(userId)) return;
      const remaining = (task.assignedTo || []).filter((id) => id !== userId);
      task.assignedTo = remaining.length ? remaining : null;
      if (!remaining.length) task.status = 'open';
      task.version = Number(task.version || 1) + 1;
    });
  }

  delete user.telegramInviteHash;
  delete user.telegramInviteExpiresAt;
  user.telegramInviteVersion = (user.telegramInviteVersion || 0) + 1;
  user.active = false;
  user.deactivatedAt = at;
  user.deactivatedBy = actorId;
  user.registered = false;
  revokeFacultyAccess();
  return { ok: true as const, user, impact };
}

export function purgeCoreUser(
  state: SimulationState,
  userId: string,
  actorId: string,
  confirmedTaskRelease = false,
) {
  const candidate = state.users.find((user) => user.id === userId);
  if (!candidate || !['admin', 'organizer'].includes(candidate.role)) {
    return { ok: false as const, status: 404, error: 'Участник команды не найден' };
  }
  const result = deactivateUser(state, userId, actorId, confirmedTaskRelease);
  if (!result.ok) return result;

  const telegramId = result.user.telegramId;
  const removedUser = { ...result.user };
  state.users = state.users.filter((user) => user.id !== userId);
  delete state.availabilities[userId];
  delete state.messages[userId];
  (state.events || []).forEach((event) => {
    if (event.createdBy === userId) delete event.createdBy;
  });
  state.meetings = state.meetings
    .filter((meeting) => meeting.hostId !== userId)
    .map((meeting) => ({
      ...meeting,
      participants: meeting.participants === 'all' ? 'all' : meeting.participants.filter((id) => id !== userId),
      audienceUserIds: meeting.audienceUserIds?.filter((id) => id !== userId),
      attendeeIds: meeting.attendeeIds?.filter((id) => id !== userId),
      rsvpByUser: Object.fromEntries(Object.entries(meeting.rsvpByUser || {}).filter(([id]) => id !== userId)),
    }));
  state.tasks.forEach((task) => {
    const assignedTo = (task.assignedTo || []).filter((id) => id !== userId);
    if (assignedTo.length !== (task.assignedTo || []).length) {
      task.assignedTo = assignedTo.length ? assignedTo : null;
      if (isUnfinishedTask(task) && !assignedTo.length) task.status = 'open';
      task.version = Number(task.version || 1) + 1;
    }
    if (task.creatorId === userId) delete task.creatorId;
    if (task.completedBy === userId) delete task.completedBy;
    if (task.cancelledBy === userId) delete task.cancelledBy;
    if (task.assigneeNotes?.[userId]) delete task.assigneeNotes[userId];
    Object.values(task.assigneeNotes || {}).forEach((note) => {
      if (note.history) note.history = note.history.filter((comment) => comment.authorId !== userId);
    });
    if (task.completionComments?.[userId]) delete task.completionComments[userId];
  });
  const settings = state.settings;
  if (settings) {
    settings.notificationDeliveries = settings.notificationDeliveries?.filter((delivery) => (
      delivery.recipientId !== userId && (!telegramId || delivery.chatId !== telegramId)
    ));
    settings.idempotencyRecords = settings.idempotencyRecords?.filter((record) => record.actorId !== userId);
    if (settings.facultyModule) {
      delete settings.facultyModule.accessByUser[userId];
      settings.facultyModule.accessChanges = settings.facultyModule.accessChanges?.filter((change) => change.userId !== userId);
    }
  }
  return { ok: true as const, user: removedUser, impact: result.impact };
}

export function findOrphanUserReferences(state: SimulationState): OrphanReference[] {
  const userIds = new Set(state.users.map((user) => user.id));
  const orphans: OrphanReference[] = [];
  const add = (entity: OrphanReference['entity'], entityId: string, field: string, userId?: string) => {
    if (userId && !userIds.has(userId)) orphans.push({ entity, entityId, field, userId });
  };

  Object.entries(state.availabilities || {}).forEach(([userId]) => add('availability', userId, 'userId', userId));
  Object.entries(state.messages || {}).forEach(([userId, messages]) => {
    add('message', userId, 'ownerId', userId);
    messages.forEach((message) => add('message', message.id, 'userId', message.userId));
  });
  (state.events || []).forEach((event) => add('event', event.id, 'createdBy', event.createdBy));
  state.meetings.forEach((meeting) => {
    add('meeting', meeting.id, 'hostId', meeting.hostId);
    if (meeting.participants !== 'all') meeting.participants.forEach((id) => add('meeting', meeting.id, 'participants', id));
    (meeting.attendeeIds || []).forEach((id) => add('meeting', meeting.id, 'attendeeIds', id));
    Object.keys(meeting.rsvpByUser || {}).forEach((id) => add('meeting', meeting.id, 'rsvpByUser', id));
  });
  state.tasks.forEach((task) => {
    add('task', task.id, 'creatorId', task.creatorId);
    add('task', task.id, 'completedBy', task.completedBy);
    add('task', task.id, 'cancelledBy', task.cancelledBy);
    (task.assignedTo || []).forEach((id) => add('task', task.id, 'assignedTo', id));
    Object.entries(task.assigneeNotes || {}).forEach(([ownerId, note]) => {
      add('task', task.id, 'assigneeNotes', ownerId);
      (note.history || []).forEach((comment) => add('task', task.id, 'assigneeNotes.history.authorId', comment.authorId));
    });
    Object.keys(task.completionComments || {}).forEach((id) => add('task', task.id, 'completionComments', id));
  });
  return orphans;
}
