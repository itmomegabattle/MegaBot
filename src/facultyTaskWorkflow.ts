import type { SimulationState, Task } from './types.js';
import { canReadCoreFacultyTask, canReadFacultyTask, userScope } from './userAccess.js';
import { completeIdempotency, idempotencyBodyHash, reserveIdempotency } from './idempotency.js';
import { StorageFormatError } from './facultyModule.js';
import { queueFacultyTaskNotifications } from './facultyTaskNotifications.js';
import type { FacultyTaskBotContext } from './facultyTaskBot.js';
import { projectClock, projectDateDeadlineInstant } from './projectTime.js';

export type FacultyTaskPhase = 'new' | 'in_progress' | 'review' | 'completed';
export const FACULTY_TASK_STORAGE_LIMITS = { history: 1000, bytes: 8 * 1024 * 1024 } as const;
export type FacultyTaskCommand =
  | { type: 'start'; taskId: string; expectedVersion: number }
  | { type: 'submit'; taskId: string; expectedVersion: number; text: string; link?: string }
  | { type: 'accept'; taskId: string; expectedVersion: number; expectedSubmissionVersion: number }
  | { type: 'return'; taskId: string; expectedVersion: number; expectedSubmissionVersion: number; reason: string }
  | { type: 'deadline'; taskId: string; expectedVersion: number; deadline: string };
export interface FacultyTaskWorkflow {
  schema: 1;
  batchId?: string;
  phase: FacultyTaskPhase;
  submission?: { version: number; text: string; link?: string; submittedBy: string; submittedAt: string };
  history: Array<{ version: number; action: FacultyTaskCommand['type']; actorId: string; at: string; submissionVersion?: number; text?: string; link?: string; fromDeadline?: string; toDeadline?: string }>;
  drafts?: Record<string, { version: number; context: FacultyTaskBotContext; updatedAt: string; text?: string; link?: string; reason?: string }>;
  discussion?: Array<{ id: string; version: number; actorId: string; participantId: string; at: string; text: string }>;
}
// Explicit MF06 batches create this workflow; markerless legacy tasks are never migrated implicitly.
export type ReviewedFacultyTask = Task;
export class FacultyTaskCommandError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Scope/filter before counting and keyset paging; no hidden Task reaches the client. */
export function facultyTaskListView(state: SimulationState, actorId: string, query: Record<string, unknown> = {}, now = new Date()) {
  const actor = state.users.find(user => user.id === actorId);
  requireValue(actor && userScope(actor) === 'faculty', 403, 'Подтверди доступ заново.');
  requireValue(Number.isFinite(now.getTime()) && Object.keys(query).every(key => ['q', 'status', 'view', 'limit', 'after'].includes(key))
    && (query.q === undefined || typeof query.q === 'string' && query.q.length <= 120)
    && (query.status === undefined || typeof query.status === 'string' && ['all', 'action', 'overdue', 'new', 'in_progress', 'review', 'completed', 'cancelled'].includes(query.status))
    && (query.view === undefined || typeof query.view === 'string' && ['active', 'completed'].includes(query.view))
    && (query.limit === undefined || typeof query.limit === 'string' && /^\d{1,2}$/.test(query.limit)), 400, 'Проверь фильтры задач.');
  const limit = Number(query.limit ?? 20);
  requireValue(limit >= 1 && limit <= 50, 400, 'Проверь размер страницы.');
  const today = projectClock(now).dateKey;
  let after: [string, number, number, string] | null = null;
  if (query.after !== undefined) {
    requireValue(typeof query.after === 'string' && query.after.length <= 1024 && /^[A-Za-z0-9_-]+$/.test(query.after), 400, 'Обнови список задач.');
    try { after = JSON.parse(Buffer.from(query.after, 'base64url').toString('utf8')); } catch { throw new FacultyTaskCommandError(400, 'Обнови список задач.'); }
    requireValue(Array.isArray(after) && after.length === 4 && after[0] === today && Number.isInteger(after[1]) && after[1] >= 0 && after[1] <= 5 && Number.isSafeInteger(after[2]) && typeof after[3] === 'string' && after[3].length <= 128, 400, 'Обнови список задач: страница устарела.');
  }
  const deadline = (task: Task) => projectDateDeadlineInstant(task.deadline, now)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const closed = (task: Task) => ['completed', 'cancelled'].includes(task.status);
  const phase = (task: Task) => task.status === 'cancelled' ? 'cancelled' : task.facultyWorkflow?.phase || (['assigned', 'waiting', 'open'].includes(task.status) ? 'new' : task.status);
  const actionable = (task: Task) => !closed(task) && phase(task) !== 'review';
  const overdue = (task: Task) => actionable(task) && deadline(task) < now.getTime();
  const rank = (task: Task) => closed(task) ? 5 : phase(task) === 'review' ? 4 : overdue(task) ? 0
    : deadline(task) === Number.MAX_SAFE_INTEGER ? 3 : projectClock(new Date(deadline(task))).dateKey === today ? 1 : 2;
  const groupLabels = ['Просрочено', 'Сегодня', 'Позже', 'Без срока', 'На проверке', 'Завершённые'];
  const compare = (a: [number, number, string], b: [number, number, string]) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
  const keys = new Map<Task, [number, number, string]>();
  const key = (task: Task): [number, number, string] => {
    if (!keys.has(task)) keys.set(task, [rank(task), deadline(task), task.id]);
    return keys.get(task)!;
  };
  const search = String(query.q || '').trim().toLocaleLowerCase('ru-RU');
  const scoped = state.tasks.filter(task => canReadFacultyTask(state, actor, task) && (!search || task.title.toLocaleLowerCase('ru-RU').includes(search)));
  // Summary spans this permitted search, before view/status/page; review is not an urgent assignee action.
  const summary = { action: scoped.filter(actionable).length, review: scoped.filter(task => !closed(task) && phase(task) === 'review').length, overdue: scoped.filter(overdue).length };
  const tasks = scoped.filter(task => (!query.view || closed(task) === (query.view === 'completed'))
    && (!query.status || query.status === 'all' || (query.status === 'action' ? actionable(task) : query.status === 'overdue' ? overdue(task) : phase(task) === query.status)))
    .sort((a, b) => compare(key(a), key(b)));
  const remaining = tasks.filter(task => !after || compare(key(task), [after[1], after[2], after[3]]) > 0);
  const page = remaining.slice(0, limit);
  const last = page.at(-1);
  return { tasks: page.map(task => ({ ...task, deadlineGroup: groupLabels[key(task)[0]] })), total: tasks.length, summary,
    nextAfter: remaining.length > limit && last ? Buffer.from(JSON.stringify([today, ...key(last)])).toString('base64url') : null };
}

/** Common result/history DTO, separate from legacy private assignee notes. */
export function facultyTaskWorkflowView(state: SimulationState, actorId: string, taskId: string, query: Record<string, unknown> = {}, reviewer = false, coreOverview = false) {
  const actor = state.users.find(user => user.id === actorId);
  const task = state.tasks.find(item => item.id === taskId);
  requireValue(actor && userScope(actor), 403, 'Подтверди доступ заново.');
  requireValue(task && (coreOverview ? canReadCoreFacultyTask(state, actor, task) : reviewer
    ? userScope(actor) === 'core' && (actor.role === 'admin' || task.creatorId === actor.id)
    : canReadFacultyTask(state, actor, task)), 404, 'Задача не найдена.');
  requireValue(Object.keys(query).every(key => ['limit', 'after'].includes(key))
    && (query.limit === undefined || typeof query.limit === 'string' && /^\d{1,2}$/.test(query.limit))
    && (query.after === undefined || typeof query.after === 'string' && /^\d{1,16}$/.test(query.after)), 400, 'Проверь параметры истории.');
  const limit = Number(query.limit ?? 20);
  const after = Number(query.after ?? 0);
  requireValue(Number.isInteger(limit) && limit >= 1 && limit <= 50 && Number.isSafeInteger(after) && after >= 0 && after <= Number(task.version || 1), 400, 'Проверь страницу истории.');
  const workflow = validateFacultyTaskWorkflow(task);
  if (!workflow) return { taskId: task.id, taskVersion: task.version || 1, mode: 'legacy' as const } as {
    taskId: string; taskVersion: number; mode: 'legacy'; allowedActions?: string[]; submission?: never; resultRestricted?: never;
  };
  const mayReview = userScope(actor) === 'core' && (actor.role === 'admin' || task.creatorId === actor.id);
  const privateResult = !coreOverview || mayReview;
  const label = (id: string) => {
    if (id === actorId) return 'Вы';
    const user = state.users.find(item => item.id === id);
    return user && (canReadFacultyTask(state, user, task) || userScope(user) === 'core' && (user.role === 'admin' || user.id === task.creatorId))
      ? user.realName : 'Участник задачи';
  };
  const remaining = workflow.history.filter(event => event.version > after);
  const page = remaining.slice(0, limit);
  return { taskId: task.id, taskVersion: task.version!, mode: 'review' as const, phase: workflow.phase, shared: true,
    authorLabel: label(task.creatorId), criterion: task.sow || '',
    status: task.status,
    allowedActions: coreOverview && !mayReview ? [] : ['comment', ...(task.status === 'cancelled' ? [] : reviewer ? [...(workflow.phase !== 'completed' ? ['deadline'] : []), ...(workflow.phase === 'review' ? ['accept', 'return'] : [])] : workflow.phase === 'new' ? ['start'] : workflow.phase === 'in_progress' ? ['submit'] : [])],
    ...(coreOverview && !privateResult ? { resultRestricted: true } : {}),
    submission: workflow.submission ? { version: workflow.submission.version, ...(privateResult ? { text: workflow.submission.text } : {}),
      ...(privateResult && workflow.submission.link ? { link: workflow.submission.link } : {}), submittedAt: workflow.submission.submittedAt,
      submittedByLabel: label(workflow.submission.submittedBy) } : null,
    history: page.map(event => ({ version: event.version, action: event.action, at: event.at, actorLabel: label(event.actorId),
      ...(event.action === 'deadline' ? { fromDeadline: event.fromDeadline, toDeadline: event.toDeadline } : {}),
      ...(event.submissionVersion !== undefined ? { submissionVersion: event.submissionVersion } : {}),
      ...(privateResult && event.text !== undefined ? { text: event.text } : {}), ...(privateResult && event.link !== undefined ? { link: event.link } : {}) })),
    nextAfter: remaining.length > limit ? String(page.at(-1)!.version) : null };
}
function requireValue(value: unknown, status: number, message: string): asserts value {
  if (!value) throw new FacultyTaskCommandError(status, message);
}
function cleanText(value: unknown, maximum: number) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maximum
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), 400, 'Проверь текст результата или комментария.');
  return value.trim();
}
function cleanLink(value: unknown) {
  if (value === undefined || value === '') return undefined;
  requireValue(typeof value === 'string' && value.length <= 2048 && value.trim() === value, 400, 'Проверь ссылку.');
  let url: URL;
  try { url = new URL(value); } catch { throw new FacultyTaskCommandError(400, 'Проверь ссылку.'); }
  requireValue(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    && !/[\u0000-\u0020\u007f]/.test(value), 400, 'Разрешены только обычные HTTP/HTTPS ссылки без пароля.');
  return value;
}

/** Lossless opt-in reader. Missing metadata is legacy; malformed metadata is never legacy. */
export function validateFacultyTaskWorkflow(task: Task & { facultyWorkflow?: unknown }): FacultyTaskWorkflow | undefined {
  if (task.facultyWorkflow === undefined) return undefined;
  const check = (value: unknown): void => { if (!value) throw new StorageFormatError('Invalid or unsupported faculty task workflow'); };
  const shape = (value: unknown, required: string[], optional: string[] = []) => {
    check(value && typeof value === 'object' && !Array.isArray(value));
    const item = value as Record<string, any>;
    check(required.every(key => Object.hasOwn(item, key)) && Object.keys(item).every(key => required.includes(key) || optional.includes(key)));
    return item;
  };
  const id = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 128
    && /^[\p{L}\p{N}_.:-]+$/u.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
  const instant = (value: unknown): value is string => typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  try {
    const workflow = shape(task.facultyWorkflow, ['schema', 'phase', 'history'], ['submission', 'drafts', 'discussion', 'batchId']);
    if (workflow.batchId !== undefined) check(id(workflow.batchId));
    check(workflow.schema === 1 && id(task.id) && id(task.facultyId) && task.facultyId !== 'all'
      && Number.isSafeInteger(task.version) && task.version! > 0
      && Array.isArray(task.assignedTo) && task.assignedTo.length > 0
      && task.assignedTo.every(id) && new Set(task.assignedTo).size === task.assignedTo.length);
    check(Array.isArray(workflow.history) && workflow.history.length <= FACULTY_TASK_STORAGE_LIMITS.history
      && Buffer.byteLength(JSON.stringify(workflow), 'utf8') <= FACULTY_TASK_STORAGE_LIMITS.bytes);
    if (workflow.discussion !== undefined) {
      check(Array.isArray(workflow.discussion) && workflow.discussion.length <= 500);
      let version = 0; let at = '';
      const ids = new Set<string>();
      for (const raw of workflow.discussion) {
        const message = shape(raw, ['id', 'version', 'actorId', 'participantId', 'at', 'text']);
        check(id(message.id) && !ids.has(message.id) && id(message.actorId) && id(message.participantId) && task.assignedTo.includes(message.participantId)
          && Number.isSafeInteger(message.version) && message.version > Math.max(1, version) && message.version <= task.version!
          && !workflow.history.some((event: { version: number }) => event.version === message.version)
          && instant(message.at) && message.at >= at && cleanText(message.text, 2000) === message.text);
        ids.add(message.id); version = message.version; at = message.at;
      }
    }
    if (workflow.drafts !== undefined) {
      check(workflow.drafts && typeof workflow.drafts === 'object' && !Array.isArray(workflow.drafts) && Object.keys(workflow.drafts).length <= 50);
      for (const [actorId, raw] of Object.entries(workflow.drafts)) {
        check(id(actorId));
        const draft = shape(raw, ['version', 'context', 'updatedAt'], ['text', 'link', 'reason']);
        const context = shape(draft.context, ['nonce', 'actorId', 'telegramId', 'actorRevision', 'accessVersion', 'taskId', 'expectedVersion', 'action', 'expiresAt'], ['expectedSubmissionVersion']);
        check(Number.isSafeInteger(draft.version) && draft.version > 0 && instant(draft.updatedAt)
          && context.actorId === actorId && context.taskId === task.id && typeof context.nonce === 'string' && /^[a-f0-9]{32}$/.test(context.nonce)
          && typeof context.telegramId === 'string' && /^[1-9]\d{0,15}$/.test(context.telegramId) && Number.isSafeInteger(Number(context.telegramId))
          && ['actorRevision', 'accessVersion'].every(key => Number.isSafeInteger(context[key]) && context[key] >= 0)
          && Number.isSafeInteger(context.expectedVersion) && context.expectedVersion > 0 && context.expectedVersion <= task.version!
          && ['submit', 'return'].includes(context.action) && instant(context.expiresAt));
        check(context.action === 'return'
          ? Number.isSafeInteger(context.expectedSubmissionVersion) && context.expectedSubmissionVersion > 0 && draft.text === undefined && draft.link === undefined
          : context.expectedSubmissionVersion === undefined && draft.reason === undefined);
        if (draft.text !== undefined) check(cleanText(draft.text, 4000) === draft.text);
        if (draft.link !== undefined) check(Boolean(draft.link) && cleanLink(draft.link) === draft.link);
        if (draft.reason !== undefined) check(cleanText(draft.reason, 1000) === draft.reason);
      }
    }
    let phase: FacultyTaskPhase = 'new';
    let version = 1;
    let at = '';
    let submission: FacultyTaskWorkflow['submission'];
    let deadline: string | undefined;
    for (const raw of workflow.history) {
      const common = ['version', 'action', 'actorId', 'at'];
      check(raw && ['start', 'submit', 'accept', 'return', 'deadline'].includes(raw.action));
      const event = shape(raw, [...common,
        ...(raw.action === 'submit' || raw.action === 'return' ? ['text'] : []),
        ...(!['start', 'deadline'].includes(raw.action) ? ['submissionVersion'] : []),
        ...(raw.action === 'deadline' ? ['fromDeadline', 'toDeadline'] : [])], raw.action === 'submit' ? ['link'] : []);
      check(Number.isSafeInteger(event.version) && event.version > version && event.version <= task.version!
        && id(event.actorId) && instant(event.at) && event.at >= at);
      if (event.action === 'deadline') {
        check(phase !== 'completed' && typeof event.fromDeadline === 'string' && event.fromDeadline.length <= 128
          && (deadline === undefined || event.fromDeadline === deadline) && event.fromDeadline !== event.toDeadline
          && typeof event.toDeadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(event.toDeadline)
          && Boolean(projectDateDeadlineInstant(event.toDeadline)));
        deadline = event.toDeadline;
      } else if (event.action === 'start') {
        check(phase === 'new');
        phase = 'in_progress';
      } else if (event.action === 'submit') {
        check(phase === 'in_progress' && Number.isSafeInteger(event.submissionVersion)
          && event.submissionVersion === (submission?.version || 0) + 1 && cleanText(event.text, 4000) === event.text);
        if (event.link !== undefined) check(Boolean(event.link) && cleanLink(event.link) === event.link);
        submission = { version: event.submissionVersion, text: event.text, ...(event.link ? { link: event.link } : {}), submittedBy: event.actorId, submittedAt: event.at };
        phase = 'review';
      } else {
        check(phase === 'review' && submission && event.submissionVersion === submission.version);
        if (event.action === 'return') check(cleanText(event.text, 1000) === event.text);
        phase = event.action === 'accept' ? 'completed' : 'in_progress';
      }
      version = event.version; at = event.at;
    }
    check(workflow.phase === phase);
    if (deadline !== undefined) check(task.deadline === deadline);
    if (submission) {
      const stored = shape(workflow.submission, ['version', 'text', 'submittedBy', 'submittedAt'], ['link']);
      check(stored.version === submission.version && stored.text === submission.text && stored.link === submission.link
        && stored.submittedBy === submission.submittedBy && stored.submittedAt === submission.submittedAt);
    } else check(workflow.submission === undefined);
    if (task.status === 'cancelled') check(phase !== 'completed' && instant(task.cancelledAt) && task.cancelledAt >= at && id(task.cancelledBy));
    else check(phase === 'new' ? ['waiting', 'assigned'].includes(task.status)
      : task.status === (phase === 'completed' ? 'completed' : 'in_progress'));
    if (phase === 'completed') check(task.completedAt === at && task.completedBy === submission!.submittedBy);
    else check(!task.completedAt && !task.completedBy);
    return structuredClone(task.facultyWorkflow) as FacultyTaskWorkflow;
  } catch (error) {
    if (error instanceof StorageFormatError) throw error;
    throw new StorageFormatError('Invalid or unsupported faculty task workflow');
  }
}

export function validateFacultyTaskWorkflows(tasks: Task[] = []) {
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(task.id, (counts.get(task.id) || 0) + 1);
  for (const task of tasks) {
    if (task.facultyWorkflow !== undefined && counts.get(task.id) !== 1) throw new StorageFormatError('Ambiguous faculty workflow task ID');
    validateFacultyTaskWorkflow(task);
  }
}

/** Stale full-state saves cannot own reviewed tasks or their command receipts. */
export function preserveFacultyTaskWorkflowsOnStaleSave(current: SimulationState, incoming: SimulationState) {
  if (Number(current.settings?.databaseRevision || 0) <= Number(incoming.settings?.databaseRevision || 0)) return;
  validateFacultyTaskWorkflows(current.tasks);
  const receipts = (current.settings?.idempotencyRecords || []).filter(record => record.operation.startsWith('mf:task:'));
  const protectedIds = new Set([...current.tasks, ...incoming.tasks].filter(task => task.facultyWorkflow !== undefined).map(task => task.id));
  for (const receipt of receipts) {
    const taskId = (receipt.responseBody as { taskId?: unknown } | undefined)?.taskId;
    if (typeof taskId === 'string') protectedIds.add(taskId);
  }
  const currentTasks = new Map(current.tasks.map(task => [task.id, task]));
  const merged = incoming.tasks.filter(task => !protectedIds.has(task.id) || currentTasks.has(task.id))
    .map(task => protectedIds.has(task.id) ? structuredClone(currentTasks.get(task.id)!) : task);
  const present = new Set(merged.map(task => task.id));
  for (const task of current.tasks) if (protectedIds.has(task.id) && !present.has(task.id)) merged.push(structuredClone(task));
  validateFacultyTaskWorkflows(merged);
  const keys = new Set(receipts.map(record => JSON.stringify([record.actorId, record.key])));
  const mergedReceipts = [
    ...(incoming.settings?.idempotencyRecords || []).filter(record => !record.operation.startsWith('mf:task:') && !keys.has(JSON.stringify([record.actorId, record.key]))),
    ...structuredClone(receipts),
  ];
  incoming.tasks = merged;
  incoming.settings ||= {};
  incoming.settings.idempotencyRecords = mergedReceipts;
  incoming.settings.notificationDeliveries = [
    ...(incoming.settings.notificationDeliveries || []).filter(item => item.category !== 'faculty_task'),
    ...structuredClone((current.settings.notificationDeliveries || []).filter(item => item.category === 'faculty_task')),
  ];
}

export function facultyTaskDiscussionView(state: SimulationState, actorId: string, taskId: string, query: Record<string, unknown> = {}, reviewer = false) {
  const actor = state.users.find(user => user.id === actorId);
  const task = state.tasks.find(item => item.id === taskId);
  requireValue(actor && task && (reviewer ? userScope(actor) === 'core' && (actor.role === 'admin' || task.creatorId === actorId) : canReadFacultyTask(state, actor, task)), 404, 'Задача не найдена.');
  requireValue(Object.keys(query).every(key => ['participantId', 'limit', 'after'].includes(key)) && (reviewer || query.participantId === undefined), 400, 'Проверь параметры обсуждения.');
  const participantId = reviewer ? query.participantId : actorId;
  const participant = state.users.find(user => user.id === participantId);
  requireValue(typeof participantId === 'string' && participant && canReadFacultyTask(state, participant, task), 404, 'Обсуждение не найдено.');
  requireValue((query.limit === undefined || typeof query.limit === 'string' && /^\d{1,2}$/.test(query.limit))
    && (query.after === undefined || typeof query.after === 'string' && /^\d{1,16}$/.test(query.after)), 400, 'Проверь страницу обсуждения.');
  const limit = Number(query.limit ?? 20); const after = Number(query.after ?? 0);
  requireValue(limit >= 1 && limit <= 50 && Number.isSafeInteger(after) && after >= 0 && after <= Number(task.version || 1), 400, 'Проверь страницу обсуждения.');
  const workflow = validateFacultyTaskWorkflow(task);
  const remaining = (workflow?.discussion || []).filter(message => message.participantId === participantId && message.version > after);
  const page = remaining.slice(0, limit);
  return { taskId, taskVersion: Number(task.version || 1), mode: workflow ? 'review' : 'legacy',
    messages: page.map(message => ({ id: message.id, version: message.version, at: message.at, text: message.text,
      actorLabel: message.actorId === actorId ? 'Вы' : message.actorId === participantId ? participant.realName : 'Организатор' })),
    nextAfter: remaining.length > limit ? String(page.at(-1)!.version) : null };
}

export function applyFacultyTaskComment(state: SimulationState, actorId: string, key: string,
  command: { taskId: string; expectedVersion: number; text: string; participantId?: string }, reviewer = false, now = new Date()) {
  requireValue(command && typeof command === 'object' && !Array.isArray(command)
    && Object.keys(command).every(field => ['taskId', 'expectedVersion', 'text', ...(reviewer ? ['participantId'] : [])].includes(field)), 400, 'Неизвестное поле комментария.');
  requireValue(typeof command.taskId === 'string' && command.taskId.length > 0 && command.taskId.length <= 128
    && Number.isSafeInteger(command.expectedVersion) && command.expectedVersion > 0, 400, 'Нужна версия задачи.');
  const view = facultyTaskDiscussionView(state, actorId, command.taskId, reviewer ? { participantId: command.participantId } : {}, reviewer);
  requireValue(view.mode === 'review', 409, 'Для этой задачи действует прежнее обсуждение.');
  requireValue(typeof key === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(key), 400, 'Нужен ключ повторного запроса.');
  const text = cleanText(command.text, 2000);
  const draft = structuredClone(state);
  const reservation = reserveIdempotency(draft, { actorId, key, operation: 'mf:task:comment', bodyHash: idempotencyBodyHash({ command, reviewer }) }, now);
  requireValue(!['conflict', 'processing', 'full'].includes(reservation.kind), reservation.kind === 'full' ? 429 : 409, 'Запрос уже выполняется или ключ использован.');
  if (reservation.kind === 'replay') return { result: structuredClone(reservation.record.responseBody), replayed: true };
  const task = draft.tasks.find(task => task.id === command.taskId)!;
  requireValue(Number.isSafeInteger(command.expectedVersion) && command.expectedVersion === task.version && task.version! < Number.MAX_SAFE_INTEGER, 409, 'Задача обновилась. Обнови карточку.');
  const discussion = task.facultyWorkflow!.discussion ||= [];
  requireValue(discussion.length < 500 && Number.isFinite(now.getTime()) && (!discussion.length || discussion.at(-1)!.at <= now.toISOString()), 429, 'Обсуждение пока недоступно.');
  task.version!++;
  const id = `comment_${task.version}`;
  discussion.push({ id, version: task.version!, actorId, participantId: reviewer ? command.participantId! : actorId, at: now.toISOString(), text });
  requireValue(Buffer.byteLength(JSON.stringify(task.facultyWorkflow), 'utf8') <= FACULTY_TASK_STORAGE_LIMITS.bytes, 429, 'Достигнут лимит данных задачи.');
  validateFacultyTaskWorkflow(task);
  const result = { taskId: task.id, version: task.version, commentId: id };
  requireValue(completeIdempotency(draft, actorId, key, 200, result, now), 409, 'Не удалось подтвердить комментарий.');
  Object.assign(state, draft);
  return { result, replayed: false };
}

export function applyFacultyTaskCommand(state: SimulationState, actorId: string, key: string, command: FacultyTaskCommand, now = new Date()) {
  const fields = { start: [], submit: ['text', 'link'], accept: ['expectedSubmissionVersion'], return: ['expectedSubmissionVersion', 'reason'], deadline: ['deadline'] };
  requireValue(command && typeof command === 'object' && Object.hasOwn(fields, command.type)
    && Object.keys(command).every(field => ['type', 'taskId', 'expectedVersion', ...fields[command.type]].includes(field)), 400, 'Неизвестная команда или поле.');
  requireValue(typeof key === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(key), 400, 'Нужен корректный ключ повторного запроса.');
  requireValue(typeof command.taskId === 'string' && command.taskId.length > 0 && command.taskId.length <= 128
    && Number.isSafeInteger(command.expectedVersion) && command.expectedVersion > 0, 400, 'Нужна версия задачи.');
  requireValue(Number.isFinite(now.getTime()), 400, 'Некорректное время команды.');
  const actor = state.users.find(user => user.id === actorId);
  const task = state.tasks.find(item => item.id === command.taskId) as ReviewedFacultyTask | undefined;
  const participantAction = command.type === 'start' || command.type === 'submit';
  const scope = actor && userScope(actor);
  requireValue(actor && scope, 403, 'Подтверди доступ заново.');
  requireValue(task && task.facultyId && task.facultyId !== 'all'
    && state.faculties?.some(faculty => faculty.id === task.facultyId), 404, 'Задача не найдена.');
  if (participantAction) requireValue(canReadFacultyTask(state, actor, task), 404, 'Задача не найдена.');
  else requireValue(scope === 'core' && (actor.role === 'admin' || task.creatorId === actor.id), 403, 'Принять результат может автор задачи или администратор.');
  requireValue(task.facultyWorkflow?.schema === 1, 409, 'Для этой задачи действует прежний порядок выполнения.');
  validateFacultyTaskWorkflows(state.tasks);
  // Authorization precedes replay: an old receipt cannot restore revoked membership.
  const draft = structuredClone(state);
  const reservation = reserveIdempotency(draft, { actorId, key, operation: `mf:task:${command.type}`, bodyHash: idempotencyBodyHash(command) }, now);
  requireValue(reservation.kind !== 'conflict' && reservation.kind !== 'processing', 409, 'Ключ уже использован или запрос ещё выполняется.');
  requireValue(reservation.kind !== 'full', 429, 'Достигнут лимит запросов.');
  if (reservation.kind === 'replay') return { result: structuredClone(reservation.record.responseBody) as { taskId: string; version: number; phase: FacultyTaskPhase; notificationQueued?: boolean }, replayed: true };
  const updated = draft.tasks.find(item => item.id === task.id) as ReviewedFacultyTask;
  const workflow = updated.facultyWorkflow!;
  requireValue(Number.isSafeInteger(updated.version) && updated.version === command.expectedVersion
    && updated.version < Number.MAX_SAFE_INTEGER, 409, 'Задача обновилась. Проверь изменения перед повтором.');
  requireValue(updated.status !== 'cancelled' && updated.status !== 'completed' && workflow.phase !== 'completed', 409, 'Задача уже закрыта.');
  requireValue(Array.isArray(workflow.history) && workflow.history.length < FACULTY_TASK_STORAGE_LIMITS.history, 429, 'Достигнут лимит истории задачи.');
  const at = now.toISOString();
  const previous = workflow.history.at(-1);
  requireValue(!previous || previous.at <= at, 409, 'Время команды предшествует последнему изменению.');
  const event: FacultyTaskWorkflow['history'][number] = { version: updated.version + 1, action: command.type, actorId, at };
  if (command.type === 'deadline') {
    requireValue(typeof command.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(command.deadline)
      && Boolean(projectDateDeadlineInstant(command.deadline, now)), 400, 'Выбери существующую дату срока.');
    requireValue(command.deadline !== updated.deadline, 409, 'Этот срок уже установлен.');
    event.fromDeadline = updated.deadline;
    event.toDeadline = command.deadline;
    updated.deadline = command.deadline;
  } else if (command.type === 'start') {
    requireValue(workflow.phase === 'new' && ['waiting', 'assigned'].includes(updated.status), 409, 'Задача уже начата.');
    workflow.phase = 'in_progress';
  } else if (command.type === 'submit') {
    requireValue(workflow.phase === 'in_progress' && updated.status === 'in_progress', 409, 'Сначала начни работу над задачей.');
    const text = cleanText(command.text, 4000);
    const link = cleanLink(command.link);
    const revision = (workflow.submission?.version || 0) + 1;
    requireValue(Number.isSafeInteger(revision) && revision > 0, 409, 'Достигнут лимит версий результата.');
    workflow.submission = { version: revision, text, ...(link ? { link } : {}), submittedBy: actorId, submittedAt: at };
    workflow.phase = 'review';
    Object.assign(event, { submissionVersion: revision, text, ...(link ? { link } : {}) });
  } else {
    requireValue(workflow.phase === 'review' && updated.status === 'in_progress' && workflow.submission
      && Number.isSafeInteger(command.expectedSubmissionVersion) && command.expectedSubmissionVersion === workflow.submission.version, 409, 'Результат изменился или уже проверен.');
    event.submissionVersion = workflow.submission.version;
    if (command.type === 'return') {
      event.text = cleanText(command.reason, 1000);
      workflow.phase = 'in_progress';
    } else {
      workflow.phase = 'completed';
      updated.completedAt = at;
      updated.completedBy = workflow.submission.submittedBy;
    }
  }
  if (command.type !== 'deadline') updated.status = workflow.phase === 'completed' ? 'completed' : 'in_progress';
  updated.assignmentMode = 'shared';
  updated.version = event.version;
  workflow.history.push(event);
  if (key === `mfbot:${workflow.drafts?.[actorId]?.context.nonce}`) delete workflow.drafts![actorId];
  requireValue(Buffer.byteLength(JSON.stringify(workflow), 'utf8') <= FACULTY_TASK_STORAGE_LIMITS.bytes, 429, 'Достигнут лимит данных задачи.');
  validateFacultyTaskWorkflow(updated);
  const deliveryCount = draft.settings.notificationDeliveries?.length || 0;
  requireValue(queueFacultyTaskNotifications(draft, updated, now), 429, 'Очередь уведомлений о задачах заполнена.');
  const result = { taskId: updated.id, version: updated.version, phase: workflow.phase,
    ...(command.type === 'start' ? {} : { notificationQueued: (draft.settings.notificationDeliveries?.length || 0) > deliveryCount }) };
  requireValue(completeIdempotency(draft, actorId, key, 200, result, now), 409, 'Не удалось подтвердить результат команды.');
  Object.assign(state, draft);
  return { result, replayed: false };
}
