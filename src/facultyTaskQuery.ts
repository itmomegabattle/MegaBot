import type { SimulationState, Task } from './types.js';
import { canReadCoreFacultyTask, canReadFacultyTask, userScope } from './userAccess.js';
import { FacultyTaskCommandError, facultyTaskWorkflowView } from './facultyTaskWorkflow.js';
import { projectClock, projectDateDeadlineInstant } from './projectTime.js';
import { idempotencyBodyHash } from './idempotency.js';

export const facultyTaskPhase = (task: Task) => task.status === 'cancelled' ? 'cancelled' : task.facultyWorkflow?.phase
  || (['open', 'waiting', 'assigned'].includes(task.status) ? 'new' : task.status);
export const facultyTaskClosed = (task: Task) => ['completed', 'cancelled'].includes(task.status);
export function facultyTaskDeadline(task: Task, now: Date) {
  // A missing legacy year is unknown, not the current year.
  return /^(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{2}(\d{2})?)$/.test(task.deadline || '')
    ? projectDateDeadlineInstant(task.deadline, now)?.getTime() ?? null : null;
}
export function facultyTaskPublicUpdatedAt(task: Task) {
  return [task.createdAt, task.completedAt, task.cancelledAt, ...(task.facultyWorkflow?.history.map(event => event.at) || [])]
    .filter((at): at is string => typeof at === 'string' && /^\d{4}-\d\d-\d\dT/.test(at) && Number.isFinite(Date.parse(at)))
    .sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) || null;
}
function check(value: unknown, message = 'Проверь фильтры задач.', status = 400): asserts value {
  if (!value) throw new FacultyTaskCommandError(status, message);
}
const validId = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 128
  && /^[\p{L}\p{N}_.:-]+$/u.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const compare = (a: [string, number, string], b: [string, number, string]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);

/** Shared permitted query, used before summaries, projection and paging. Calendar reuses this selection. */
export function queryCoreFacultyTasks(state: SimulationState, actorId: string, query: Record<string, unknown> = {}, now = new Date()) {
  const actor = state.users.find(user => user.id === actorId);
  check(actor && userScope(actor) === 'core', 'Подтверди доступ заново.', 403);
  const allowed = ['q', 'facultyId', 'roleId', 'assigneeId', 'authorId', 'from', 'to', 'includeUnscheduled', 'day', 'view', 'status', 'overdue', 'unassigned', 'staleDays', 'sort', 'group', 'limit', 'after'];
  check(Number.isFinite(now.getTime()) && Object.keys(query).every(key => allowed.includes(key)) && Object.values(query).every(value => typeof value === 'string'));
  const filters = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== '')) as Record<string, string>;
  check(!filters.q || filters.q.length <= 120);
  for (const field of ['facultyId', 'roleId', 'assigneeId', 'authorId']) check(!filters[field] || validId(filters[field]));
  check(!filters.view || ['active', 'completed', 'all'].includes(filters.view));
  check(!filters.status || ['all', 'new', 'in_progress', 'review', 'completed', 'cancelled'].includes(filters.status));
  check(!filters.overdue || filters.overdue === '1'); check(!filters.unassigned || filters.unassigned === '1');
  check(!filters.includeUnscheduled || filters.includeUnscheduled === '1');
  check(!filters.staleDays || ['7', '14', '30'].includes(filters.staleDays));
  check(!filters.sort || ['deadline', 'updated'].includes(filters.sort)); check(!filters.group || ['none', 'faculty'].includes(filters.group));
  check(!filters.limit || /^\d{1,2}$/.test(filters.limit));
  const limit = Number(filters.limit || 20); check(limit >= 1 && limit <= 50);
  const date = (value?: string) => { if (!value) return null; check(/^\d{4}-\d{2}-\d{2}$/.test(value)); const parsed = projectDateDeadlineInstant(value, now); check(parsed); return parsed.getTime(); };
  const from = date(filters.from), to = date(filters.to); check(from === null || to === null || from <= to);
  if (filters.day && filters.day !== 'unscheduled') date(filters.day);
  const scoped = state.tasks.filter(task => canReadCoreFacultyTask(state, actor, task));
  const users = new Map(state.users.map(user => [user.id, user]));
  const assignees = (task: Task) => (Array.isArray(task.assignedTo) ? task.assignedTo : []);
  const available = (task: Task) => assignees(task).filter(id => { const user = users.get(id); return user && canReadFacultyTask(state, user, task); });
  const search = (filters.q || '').trim().toLocaleLowerCase('ru-RU');
  const overdue = (task: Task) => !facultyTaskClosed(task) && facultyTaskPhase(task) !== 'review'
    && facultyTaskDeadline(task, now) !== null && facultyTaskDeadline(task, now)! < now.getTime();
  const base = scoped.filter(task => (!search || task.title.toLocaleLowerCase('ru-RU').includes(search))
    && (!filters.facultyId || task.facultyId === filters.facultyId)
    && (!filters.roleId || available(task).some(id => state.settings?.facultyModule?.accessByUser[id]?.roleIds.includes(filters.roleId)))
    && (!filters.assigneeId || assignees(task).includes(filters.assigneeId)) && (!filters.authorId || task.creatorId === filters.authorId)
    && (facultyTaskDeadline(task, now) === null ? from === null && to === null || filters.includeUnscheduled === '1'
      : (from === null || facultyTaskDeadline(task, now)! >= from - 86400000 + 1) && (to === null || facultyTaskDeadline(task, now)! <= to))
    && (!filters.unassigned || available(task).length === 0)
    && (!filters.staleDays || Boolean(facultyTaskPublicUpdatedAt(task)) && Date.parse(facultyTaskPublicUpdatedAt(task)!) <= now.getTime() - Number(filters.staleDays) * 86400000));
  const summary = { active: base.filter(task => !facultyTaskClosed(task)).length,
    review: base.filter(task => !facultyTaskClosed(task) && facultyTaskPhase(task) === 'review').length, overdue: base.filter(overdue).length };
  const view = filters.view || 'active';
  const tasks = base.filter(task => (view === 'all' || facultyTaskClosed(task) === (view === 'completed'))
    && (!filters.status || filters.status === 'all' || facultyTaskPhase(task) === filters.status) && (!filters.overdue || overdue(task))
    && (!filters.day || (filters.day === 'unscheduled' ? facultyTaskDeadline(task, now) === null
      : facultyTaskDeadline(task, now) !== null && projectClock(new Date(facultyTaskDeadline(task, now)!)).dateKey === filters.day)));
  const signature = idempotencyBodyHash({ actorId, ...Object.fromEntries(Object.entries(filters).filter(([key]) => !['after', 'limit'].includes(key))) });
  const today = projectClock(now).dateKey;
  const key = (task: Task): [string, number, string] => [filters.group === 'faculty' ? task.facultyId! : '', filters.sort === 'updated'
    ? -(facultyTaskPublicUpdatedAt(task) ? Date.parse(facultyTaskPublicUpdatedAt(task)!) : 0) : facultyTaskDeadline(task, now) ?? Number.MAX_SAFE_INTEGER, task.id];
  let after: [string, number, string] | null = null;
  if (filters.after) {
    check(filters.after.length <= 2048 && /^[A-Za-z0-9_-]+$/.test(filters.after), 'Обнови список задач.');
    let cursor: any; try { cursor = JSON.parse(Buffer.from(filters.after, 'base64url').toString('utf8')); } catch { check(false, 'Обнови список задач.'); }
    check(Array.isArray(cursor) && cursor.length === 6 && cursor[0] === 1 && cursor[1] === today && cursor[2] === signature
      && typeof cursor[3] === 'string' && cursor[3].length <= 128 && Number.isSafeInteger(cursor[4]) && validId(cursor[5]), 'Страница устарела. Обнови список задач.');
    after = [cursor[3], cursor[4], cursor[5]];
  }
  tasks.sort((a, b) => compare(key(a), key(b)));
  const remaining = tasks.filter(task => !after || compare(key(task), after) > 0);
  const page = remaining.slice(0, limit);
  const person = (id: string) => ({ id, label: users.get(id)?.realName || 'Участник задачи' });
  const people = (ids: string[], selected: string | undefined, allowedIds: string[]) => {
    const unique = [...new Set(ids)].sort(); const page = unique.slice(0, 200);
    if (selected && allowedIds.includes(selected) && !page.includes(selected)) page.push(selected);
    return page.map(person);
  };
  const options = { faculties: [{ id: 'all', label: 'Прежние общие задачи' }, ...(state.faculties || []).filter(faculty => faculty.id !== 'all').map(faculty => ({ id: faculty.id, label: faculty.name }))],
    roles: (state.settings?.facultyModule?.roleCatalog || []).map(role => ({ id: role.id, label: role.label + (role.active ? '' : ' (архив)') })),
    assignees: people(base.flatMap(assignees), filters.assigneeId, scoped.flatMap(assignees)), authors: people(base.map(task => task.creatorId).filter((id): id is string => Boolean(id)), filters.authorId, scoped.map(task => task.creatorId).filter((id): id is string => Boolean(id))),
    peopleLimited: new Set(base.flatMap(assignees)).size > 200 || new Set(base.map(task => task.creatorId)).size > 200 };
  return { state, actor, now, tasks, page, total: tasks.length, summary, options,
    nextAfter: remaining.length > limit ? Buffer.from(JSON.stringify([1, today, signature, ...key(page.at(-1)!)])).toString('base64url') : null };
}

function coreTaskProjection(state: SimulationState, task: Task, actorId: string, now: Date) {
  const actor = state.users.find(user => user.id === actorId)!;
  const assignees = (task.assignedTo || []).map(id => { const user = state.users.find(user => user.id === id); return { id, name: user?.realName || 'Участник задачи', available: Boolean(user && canReadFacultyTask(state, user, task)) }; });
  return { id: task.id, version: task.version || 1, title: task.title, deadline: task.deadline, status: task.status, phase: facultyTaskPhase(task),
    faculty: { id: task.facultyId!, label: task.facultyId === 'all' ? 'Все факультеты · прежняя общая задача' : state.faculties?.find(faculty => faculty.id === task.facultyId)?.name || 'Факультет' },
    assignees, author: { id: task.creatorId || '', label: state.users.find(user => user.id === task.creatorId)?.realName || 'Автор не указан' },
    lastChangedAt: facultyTaskPublicUpdatedAt(task), overdue: !facultyTaskClosed(task) && facultyTaskPhase(task) !== 'review' && facultyTaskDeadline(task, now) !== null && facultyTaskDeadline(task, now)! < now.getTime(),
    canReview: actor.role === 'admin' || task.creatorId === actorId, legacy: !task.facultyWorkflow };
}
export function coreFacultyTaskListView(state: SimulationState, actorId: string, query: Record<string, unknown> = {}, now = new Date()) {
  const selection = queryCoreFacultyTasks(state, actorId, query, now);
  return { tasks: selection.page.map(task => coreTaskProjection(state, task, actorId, now)), total: selection.total,
    summary: selection.summary, options: selection.options, nextAfter: selection.nextAfter, serverDay: projectClock(now).dateKey };
}
/** One bounded month of counts/previews, plus a paged day/undated bucket from the same predicate. */
export function coreFacultyTaskCalendarView(state: SimulationState, actorId: string, query: Record<string, unknown> = {}, now = new Date()) {
  const today = projectClock(now).dateKey;
  const { month = today.slice(0, 7), day: requestedDay, ...filters } = query;
  const day = requestedDay ?? (month === today.slice(0, 7) ? today : `${month}-01`);
  check(typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && Boolean(projectDateDeadlineInstant(month + '-01', now)), 'Выбери существующий месяц.');
  check(typeof day === 'string' && (day === 'unscheduled' || day.startsWith(month + '-') && Boolean(projectDateDeadlineInstant(day, now)) && /^\d{4}-\d{2}-\d{2}$/.test(day)), 'Выбери день этого месяца.');
  const { after: _after, ...wholeQuery } = filters;
  const whole = queryCoreFacultyTasks(state, actorId, wholeQuery, now);
  const selected = coreFacultyTaskListView(state, actorId, { ...filters, day }, now);
  const buckets = new Map<string, Task[]>(); let outside = 0; let unscheduled = 0;
  for (const task of whole.tasks) {
    const deadline = facultyTaskDeadline(task, now);
    if (deadline === null) { unscheduled++; continue; }
    const key = projectClock(new Date(deadline)).dateKey;
    if (!key.startsWith(month + '-')) { outside++; continue; }
    const bucket = buckets.get(key) || []; bucket.push(task); buckets.set(key, bucket);
  }
  const count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return { ...selected, total: whole.total, summary: whole.summary, options: whole.options,
    calendar: { month, selectedDay: day, dayTotal: selected.total, unscheduledTotal: unscheduled, outsideTotal: outside,
      days: Array.from({ length: count }, (_, index) => { const day = `${month}-${String(index + 1).padStart(2, '0')}`; const tasks = buckets.get(day) || [];
        return { day, total: tasks.length, tasks: tasks.slice(0, 3).map(task => coreTaskProjection(state, task, actorId, now)) }; }) } };
}
export function coreFacultyTaskDetailView(state: SimulationState, actorId: string, taskId: string, now = new Date()) {
  const actor = state.users.find(user => user.id === actorId); const task = state.tasks.find(task => task.id === taskId);
  check(actor && userScope(actor) === 'core', 'Подтверди доступ заново.', 403);
  check(task && canReadCoreFacultyTask(state, actor, task), 'Задача не найдена.', 404);
  const projected = coreTaskProjection(state, task, actorId, now);
  return { task: { ...projected, description: task.description, sow: task.sow || '' },
    workflow: { ...facultyTaskWorkflowView(state, actorId, taskId, {}, true, true), authorLabel: projected.author.label,
      criterion: task.sow || '', ...(task.createdAt && /^\d{4}-\d\d-\d\dT/.test(task.createdAt) && Number.isFinite(Date.parse(task.createdAt)) ? { assignedAt: task.createdAt } : {}) } };
}
