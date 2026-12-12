import { randomUUID } from 'node:crypto';
import type { FacultyTaskBatch, FacultyTaskSelector, SimulationState, Task } from './types.js';
import { FACULTY_STORAGE_LIMITS, validateFacultyModule, validateFacultyTaskBatchLinks } from './facultyModule.js';
import { FacultyTaskCommandError, validateFacultyTaskWorkflows } from './facultyTaskWorkflow.js';
import { canReadFacultyTasks, userScope } from './userAccess.js';
import { completeIdempotency, idempotencyBodyHash, reserveIdempotency } from './idempotency.js';
import { projectDateDeadlineInstant } from './projectTime.js';
import { queueFacultyTaskNotifications, readFacultyTaskNotificationContext } from './facultyTaskNotifications.js';
import { findUserByTelegramIdentity } from './telegramIdentity.js';

export type FacultyTaskBatchInput = {
  selector: FacultyTaskSelector;
  task: { title: string; description?: string; deadline: string; sow?: string; eventId?: string; priority?: Task['priority'] };
};
function check(value: unknown, status: number, message: string): asserts value {
  if (!value) throw new FacultyTaskCommandError(status, message);
}
function shape(value: unknown, required: string[], optional: string[] = []): Record<string, any> {
  check(value && typeof value === 'object' && !Array.isArray(value), 400, 'Проверь поля назначения.');
  const object = value as Record<string, any>;
  check(required.every(key => Object.hasOwn(object, key)) && Object.keys(object).every(key => [...required, ...optional].includes(key)), 400, 'Неизвестное поле назначения.');
  return object;
}
function ids(value: unknown, maximum: number): string[] {
  check(Array.isArray(value) && value.length > 0 && value.length <= maximum && new Set(value).size === value.length
    && value.every(id => typeof id === 'string' && id.length <= 128 && /^[\p{L}\p{N}_.:-]+$/u.test(id)
      && !['all', '__proto__', 'constructor', 'prototype'].includes(id)), 400, 'Проверь выбранные факультеты, роли и людей.');
  return [...value].sort();
}
function core(state: SimulationState, actorId: string) {
  const actor = state.users.find(user => user.id === actorId);
  check(actor && userScope(actor) === 'core', 403, 'Назначать задачи может организатор или администратор.');
  return actor;
}

/** Recompute current approval/catalog membership, never trust the preview's target IDs. */
export function previewFacultyTaskBatch(state: SimulationState, actorId: string, input: FacultyTaskBatchInput, now = new Date()) {
  const actor = core(state, actorId);
  shape(input, ['selector', 'task']);
  const rawSelector = shape(input.selector, ['faculties', 'audience'], ['roleIds', 'userIds']);
  const task = shape(input.task, ['title', 'deadline'], ['description', 'sow', 'eventId', 'priority']);
  for (const [field, maximum] of [['title', 160], ['description', 4000], ['sow', 8000]] as const) {
    check(task[field] === undefined && field !== 'title' || typeof task[field] === 'string' && task[field].trim().length <= maximum
      && (field !== 'title' || task[field].trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(task[field]), 400, 'Проверь название и описание задачи.');
  }
  check(typeof task.deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(task.deadline)
    && Number.isFinite(now.getTime()) && (projectDateDeadlineInstant(task.deadline, now)?.getTime() ?? 0) >= now.getTime(), 400, 'Выбери текущую или будущую дату, МСК.');
  check(task.eventId === undefined || typeof task.eventId === 'string' && state.events?.some(event => event.id === task.eventId && event.status === 'active'), 400, 'Мероприятие недоступно.');
  check(task.priority === undefined || ['normal', 'important', 'critical'].includes(task.priority), 400, 'Проверь приоритет задачи.');
  const module = validateFacultyModule(state.settings?.facultyModule);
  check(module, 409, 'Сначала настрой каталог ролей и допуски участников.');
  const faculties = [...(state.faculties || [])].filter(faculty => faculty.id !== 'all').sort((a, b) => a.id.localeCompare(b.id));
  const selected = rawSelector.faculties === 'all' ? faculties.map(faculty => faculty.id) : ids(rawSelector.faculties, 100);
  check(selected.length > 0 && selected.length <= 100 && selected.every(id => faculties.some(faculty => faculty.id === id)), 409, 'Каталог факультетов изменился. Обнови выбор.');
  check(['all', 'roles', 'responsible'].includes(rawSelector.audience), 400, 'Выбери аудиторию задачи.');
  const roleIds = rawSelector.audience === 'roles' ? ids(rawSelector.roleIds, 256) : undefined;
  check(roleIds || rawSelector.roleIds === undefined, 400, 'Роли не относятся к выбранному режиму.');
  check(!roleIds || roleIds.every(id => module.roleCatalog.some(role => role.id === id && role.active)), 409, 'Каталог ролей изменился. Обнови выбор.');
  const subset = rawSelector.userIds === undefined ? undefined : ids(rawSelector.userIds, 10000);
  const selector: FacultyTaskSelector = { faculties: rawSelector.faculties === 'all' ? 'all' : selected, audience: rawSelector.audience,
    ...(roleIds ? { roleIds } : {}), ...(subset ? { userIds: subset } : {}) };
  const eligible = state.users.filter(user => {
    const access = module.accessByUser[user.id];
    const matches = selector.audience === 'all' || (selector.audience === 'responsible' ? user.role === 'faculty_responsible' : roleIds!.some(id => access?.roleIds.includes(id)));
    return access?.status === 'approved' && canReadFacultyTasks(state, user) && selected.includes(user.facultyId!) && matches;
  }).sort((a, b) => a.id.localeCompare(b.id));
  check(!subset || subset.every(id => eligible.some(user => user.id === id)), 409, 'Выбранный человек больше не входит в аудиторию.');
  const targets = eligible.filter(user => !subset || subset.includes(user.id));
  check(targets.length <= 10000, 429, 'Слишком много исполнителей.');
  const rows = selected.map(id => ({ facultyId: id, facultyName: faculties.find(faculty => faculty.id === id)!.name,
    members: targets.filter(user => user.facultyId === id).map(user => ({ id: user.id, label: user.realName, telegramBound: findUserByTelegramIdentity(state, String(user.telegramId || ''))?.id === user.id })) }));
  const normalized: FacultyTaskBatchInput = { selector, task: { title: task.title.trim(), deadline: task.deadline, priority: task.priority || 'normal',
    ...(task.description?.trim() ? { description: task.description.trim() } : {}), ...(task.sow?.trim() ? { sow: task.sow.trim() } : {}), ...(task.eventId ? { eventId: task.eventId } : {}) } };
  const fingerprint = idempotencyBodyHash({ input: normalized, actor: [actor.id, actor.telegramInviteVersion || 0], faculties,
    roles: module.roleCatalog, members: eligible.map(user => [user.id, user.realName, user.facultyId, user.role, user.telegramId || '', user.telegramInviteVersion || 0, module.accessByUser[user.id]]) });
  return { fingerprint, rows, totalRecipients: targets.length, emptyFacultyIds: rows.filter(row => !row.members.length).map(row => row.facultyId), input: normalized };
}

export function createFacultyTaskBatch(state: SimulationState, actorId: string, key: string,
  input: FacultyTaskBatchInput & { expectedFingerprint: string; confirmEmpty?: boolean }, now = new Date()) {
  core(state, actorId);
  shape(input, ['selector', 'task', 'expectedFingerprint'], ['confirmEmpty']);
  check(typeof key === 'string' && /^[\w:.-]{8,200}$/.test(key), 400, 'Нужен ключ повторного запроса.');
  check(typeof input.expectedFingerprint === 'string' && /^[a-f0-9]{64}$/.test(input.expectedFingerprint)
    && (input.confirmEmpty === undefined || typeof input.confirmEmpty === 'boolean'), 400, 'Сначала проверь предпросмотр назначения.');
  validateFacultyModule(state.settings?.facultyModule);
  validateFacultyTaskWorkflows(state.tasks);
  validateFacultyTaskBatchLinks(state);
  const draft = structuredClone(state);
  const receipt = reserveIdempotency(draft, { actorId, key, operation: 'mf:task:batch-create', bodyHash: idempotencyBodyHash(input) }, now);
  check(receipt.kind !== 'conflict' && receipt.kind !== 'processing', 409, 'Ключ уже использован для другого назначения.');
  check(receipt.kind !== 'full', 429, 'Достигнут лимит запросов.');
  if (receipt.kind === 'replay') return { result: structuredClone(receipt.record.responseBody) as ReturnType<typeof facultyTaskBatchStatus>, replayed: true };
  const preview = previewFacultyTaskBatch(draft, actorId, { selector: input.selector, task: input.task }, now);
  check(preview.fingerprint === input.expectedFingerprint, 409, 'Аудитория или каталог изменились. Проверь новый предпросмотр.');
  check(preview.totalRecipients > 0, 409, 'Нет одобренных исполнителей. Задачи не созданы.');
  check(!preview.emptyFacultyIds.length || input.confirmEmpty === true, 409, 'Подтверди факультеты без исполнителей. Задачи там не создаются.');
  const module = draft.settings!.facultyModule!;
  const batches = module.taskBatches ||= [];
  check(batches.length < FACULTY_STORAGE_LIMITS.taskBatches, 429, 'Достигнут лимит групп поручений.');
  const batch: FacultyTaskBatch = { id: randomUUID(), createdBy: actorId, createdAt: now.toISOString(), fingerprint: preview.fingerprint,
    selector: preview.input.selector, targets: {}, taskIds: {}, membershipVersions: {} };
  batches.push(batch);
  for (const row of preview.rows) {
    const assignedTo = row.members.map(user => user.id);
    batch.targets[row.facultyId] = assignedTo;
    batch.taskIds[row.facultyId] = '';
    for (const user of assignedTo) batch.membershipVersions[user] = module.accessByUser[user].version;
    if (!assignedTo.length) continue;
    const task: Task = { id: randomUUID(), version: 1, title: preview.input.task.title, description: preview.input.task.description || '',
      sow: preview.input.task.sow || '', deadline: preview.input.task.deadline, ...(preview.input.task.eventId ? { eventId: preview.input.task.eventId } : {}),
      facultyId: row.facultyId, assignedTo, assignmentMode: 'shared', priority: preview.input.task.priority!, tips: [], creatorId: actorId, createdAt: batch.createdAt,
      status: 'waiting', facultyWorkflow: { schema: 1, batchId: batch.id, phase: 'new', history: [] } };
    batch.taskIds[row.facultyId] = task.id;
    draft.tasks.push(task);
    check(queueFacultyTaskNotifications(draft, task, now, 'assigned'), 429, 'Очередь уведомлений заполнена. Ничего не назначено.');
  }
  validateFacultyModule(module);
  validateFacultyTaskWorkflows(draft.tasks);
  validateFacultyTaskBatchLinks(draft);
  const result = facultyTaskBatchStatus(draft, actorId, batch.id);
  check(completeIdempotency(draft, actorId, key, 200, result, now), 409, 'Не удалось сохранить подтверждение.');
  Object.assign(state, draft);
  return { result, replayed: false };
}

export function facultyTaskBatchStatus(state: SimulationState, actorId: string, batchId: string) {
  const actor = core(state, actorId);
  const batch = state.settings?.facultyModule?.taskBatches?.find(item => item.id === batchId);
  check(batch && (actor.role === 'admin' || batch.createdBy === actorId), 404, 'Поручение не найдено.');
  const deliveries = (state.settings?.notificationDeliveries || []).filter(item => item.category === 'faculty_task');
  return { batchId: batch.id, persisted: true, rows: Object.entries(batch.taskIds).map(([facultyId, taskId]) => {
    const task = state.tasks.find(item => item.id === taskId);
    const notices = deliveries.filter(item => { const context = readFacultyTaskNotificationContext(item.dedupeKey); return context?.taskId === taskId && context.action === 'assigned'; });
    const notification = { queued: 0, sent: 0, retry: 0, failed: 0, unbound: batch.targets[facultyId].length - notices.length };
    for (const notice of notices) {
      if (notice.status === 'sent') notification.sent++;
      else if (notice.status === 'retry') notification.retry++;
      else if (['planned', 'sending'].includes(notice.status)) notification.queued++;
      else notification.failed++;
    }
    return { facultyId, taskId: taskId || null, recipients: batch.targets[facultyId].length, phase: task?.facultyWorkflow?.phase || null, notification };
  }) };
}
