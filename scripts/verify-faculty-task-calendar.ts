import assert from 'node:assert/strict';
import { coreFacultyTaskCalendarView, coreFacultyTaskListView, facultyTaskDeadline } from '../src/facultyTaskQuery.js';
import { applyFacultyTaskCommand, facultyTaskWorkflowView, validateFacultyTaskWorkflow, FacultyTaskCommandError } from '../src/facultyTaskWorkflow.js';
import { canDeliverFacultyTaskNotification, readFacultyTaskNotificationContext } from '../src/facultyTaskNotifications.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { StorageFormatError } from '../src/facultyModule.js';
import { createFacultyTaskBotContext, applyFacultyTaskBotContext } from '../src/facultyTaskBot.js';
import type { SimulationState, Task } from '../src/types.js';
const now = new Date('2026-10-28T20:59:59.999Z');
const state: SimulationState = { users: [
  { id: 'owner', role: 'organizer', registered: true, avatarSeed: 'o', realName: 'Автор', username: '@o', telegramId: '801' },
  { id: 'other', role: 'organizer', registered: true, avatarSeed: 'x', realName: 'Другой организатор', username: '@x' },
  { id: 'admin', role: 'admin', registered: true, avatarSeed: 'z', realName: 'Admin', username: '@z' },
  { id: 'member', role: 'faculty_helper', facultyId: 'f', registered: true, avatarSeed: 'm', realName: 'Участник', username: '@m', telegramId: '802' },
], faculties: [{ id: 'f', name: 'Факультет' }], tasks: [], meetings: [], messages: {}, availabilities: {},
settings: { facultyModule: { version: 1, roleCatalog: [{ id: 'sound', label: 'Звукарь', active: true, version: 1 }], applications: [], accessByUser: {
  member: { userId: 'member', facultyId: 'f', roleIds: ['sound'], primaryRoleId: 'sound', status: 'approved', source: 'admin', version: 1, decidedBy: 'admin', decidedAt: now.toISOString() },
} } } };
const task = (id: string): Task => ({ id, title: 'Календарь ' + id, description: 'Описание', deadline: '2026-10-28', creatorId: 'owner', facultyId: 'f', assignedTo: ['member'], priority: 'normal', status: 'waiting', sow: '', tips: [], createdAt: now.toISOString(), version: 1, facultyWorkflow: { schema: 1, phase: 'new', history: [] }, assigneeNotes: { member: { executor: 'PRIVATE NOTE' } } });
state.tasks = Array.from({ length: 55 }, (_, i) => task('t' + i));
state.tasks.push({ ...task('undated'), deadline: '' }, { ...task('ambiguous'), deadline: '28.10' }, { ...task('outside'), deadline: '2026-11-01' }, { ...task('hidden'), facultyId: undefined, facultyWorkflow: undefined });
const before = structuredClone(state);
const calendar = coreFacultyTaskCalendarView(state, 'other', { month: '2026-10', day: '2026-10-28' }, now);
assert.equal(calendar.total, 58); assert.equal(calendar.calendar.dayTotal, 55); assert.equal(calendar.calendar.days.length, 31);
assert.equal(calendar.calendar.days[27].total, 55); assert.equal(calendar.calendar.days[27].tasks.length, 3);
assert.equal(calendar.calendar.unscheduledTotal, 2); assert.equal(calendar.calendar.outsideTotal, 1);
assert.equal(calendar.calendar.days.reduce((total, day) => total + day.total, 0) + calendar.calendar.unscheduledTotal + calendar.calendar.outsideTotal, calendar.total);
assert.deepEqual(calendar.summary, coreFacultyTaskListView(state, 'other', {}, now).summary);
assert.equal(calendar.summary.overdue, 0); assert.equal(facultyTaskDeadline(state.tasks[0], now), now.getTime());
assert.equal(coreFacultyTaskCalendarView(state, 'owner', {}, new Date(now.getTime() + 1)).summary.overdue, 55, 'date-only expires after end of MSK day');
assert.doesNotMatch(JSON.stringify(calendar), /PRIVATE|hidden|telegramId|username|facultyWorkflow|drafts|discussion/);
const second = coreFacultyTaskCalendarView(state, 'owner', { month: '2026-10', day: '2026-10-28', after: coreFacultyTaskCalendarView(state, 'owner', { day: '2026-10-28' }, now).nextAfter! }, now);
assert.equal(second.tasks.length, 20);
assert.equal(coreFacultyTaskCalendarView(state, 'owner', { month: '2028-02' }, now).calendar.days.length, 29);
assert.equal(coreFacultyTaskCalendarView(state, 'owner', { month: '2027-02' }, now).calendar.days.length, 28);
for (const query of [{ month: '2026-13' }, { month: '2026-02', day: '2026-02-30' }, { month: '2026-02', day: '2026-03-01' }, { month: ['2026-10'] }, { month: '0000-01' }, { from: '2026-10-30', to: '2026-10-01' }, { unknown: 'x' }, { limit: '51' }, { day: '2026-10-29', after: calendar.nextAfter! }]) assert.throws(() => coreFacultyTaskCalendarView(state, 'other', query, now), FacultyTaskCommandError);
assert.equal(coreFacultyTaskCalendarView(state, 'owner', { month: '2200-01' }, now).calendar.days.length, 31);
assert.throws(() => coreFacultyTaskCalendarView(state, 'member', {}, now), FacultyTaskCommandError);
for (const includeUnscheduled of ['', '1']) {
  const query = { from: '2026-10-01', to: '2026-10-31', includeUnscheduled, roleId: 'sound', q: 'Календарь' };
  const month = coreFacultyTaskCalendarView(state, 'owner', query, now), list = coreFacultyTaskListView(state, 'owner', query, now);
  assert.equal(month.total, list.total); assert.deepEqual(month.summary, list.summary); assert.equal(month.calendar.unscheduledTotal, includeUnscheduled ? 2 : 0);
}
assert.deepEqual(state, before, 'calendar reads cannot save or mutate');
const command = { type: 'deadline' as const, taskId: 't0', expectedVersion: 1, deadline: '2026-11-05' };
for (const actor of ['member', 'other']) assert.throws(() => applyFacultyTaskCommand(state, actor, 'deadline-denied', command, now), FacultyTaskCommandError);
assert.deepEqual(state, before);
for (const deadline of ['05.11', '2026-02-30', '', '2026-11-05T00:00:00Z']) assert.throws(() => applyFacultyTaskCommand(state, 'owner', 'deadline-invalid', { ...command, deadline }, now), FacultyTaskCommandError);
const result = applyFacultyTaskCommand(state, 'owner', 'deadline-change', command, now);
assert.equal(result.result.version, 2); assert.equal(state.tasks[0].status, 'waiting'); assert.equal(state.tasks[0].facultyWorkflow!.phase, 'new');
const saved = structuredClone(state);
assert.equal(applyFacultyTaskCommand(state, 'owner', 'deadline-change', command, now).replayed, true); assert.deepEqual(state, saved);
assert.throws(() => applyFacultyTaskCommand(state, 'owner', 'deadline-change', { ...command, deadline: '2026-11-06' }, now), FacultyTaskCommandError);
assert.throws(() => applyFacultyTaskCommand(state, 'owner', 'deadline-cas-old', command, now), FacultyTaskCommandError);
assert.equal(coreFacultyTaskCalendarView(state, 'owner', { month: '2026-11', day: '2026-11-05' }, now).calendar.dayTotal, 1);
const notice = readFacultyTaskNotificationContext(state.settings!.notificationDeliveries!.at(-1)!.dedupeKey)!;
assert.equal(notice.action, 'deadline'); assert.ok(canDeliverFacultyTaskNotification(state, notice, '802'));
applyFacultyTaskCommand(state, 'member', 'calendar-start', { type: 'start', taskId: 't0', expectedVersion: 2 }, now);
applyFacultyTaskCommand(state, 'member', 'calendar-submit', { type: 'submit', taskId: 't0', expectedVersion: 3, text: 'PRIVATE RESULT' }, now);
const submit = readFacultyTaskNotificationContext(state.settings!.notificationDeliveries!.at(-1)!.dedupeKey)!;
applyFacultyTaskCommand(state, 'admin', 'calendar-deadline-review', { ...command, expectedVersion: 4, deadline: '2026-11-06' }, now);
assert.equal(canDeliverFacultyTaskNotification(state, notice, '802'), false, 'new deadline supersedes old deadline notice');
assert.ok(canDeliverFacultyTaskNotification(state, submit, '801'), 'deadline does not cancel current submission notification');
const publicHistory = facultyTaskWorkflowView(state, 'other', 't0', {}, true, true);
assert.equal(publicHistory.mode, 'review');
if (publicHistory.mode === 'review') assert.equal(publicHistory.history.at(-1)!.toDeadline, '2026-11-06');
assert.doesNotMatch(JSON.stringify(facultyTaskWorkflowView(state, 'other', 't0', {}, true, true)), /PRIVATE/);
assert.deepEqual(sanitizeSimulationState(state).tasks[0].facultyWorkflow, state.tasks[0].facultyWorkflow);
for (const mutate of [(task: Task) => { task.deadline = '2026-11-07'; }, (task: Task) => { task.facultyWorkflow!.history.at(-1)!.fromDeadline = 'wrong'; }, (task: Task) => { task.facultyWorkflow!.history.at(-1)!.submissionVersion = 1; }]) {
  const invalid = structuredClone(state.tasks[0]); mutate(invalid); assert.throws(() => validateFacultyTaskWorkflow(invalid), StorageFormatError);
}
applyFacultyTaskCommand(state, 'owner', 'calendar-accept', { type: 'accept', taskId: 't0', expectedVersion: 5, expectedSubmissionVersion: 1 }, now);
assert.throws(() => applyFacultyTaskCommand(state, 'owner', 'calendar-closed', { ...command, expectedVersion: 6 }, now), FacultyTaskCommandError);
const latest = structuredClone(state); state.users[0].active = false;
assert.throws(() => applyFacultyTaskCommand(state, 'owner', 'deadline-change', command, now), FacultyTaskCommandError, 'current authorization precedes replay');
assert.deepEqual(state.tasks, latest.tasks);
const oldButton = createFacultyTaskBotContext(state, '802', '802', 't1', 'start', now);
applyFacultyTaskCommand(state, 'admin', 'calendar-stale-bot', { ...command, taskId: 't1' }, now);
assert.throws(() => applyFacultyTaskBotContext(state, oldButton, '802', '802', oldButton.nonce, {}, now), FacultyTaskCommandError, 'deadline version invalidates old bot action');
console.log('MF08 calendar passed: shared query/list parity, bounded months/leap/day paging/privacy/MSK/unknown legacy year; atomic deadline/history/receipt/outbox, owner/admin/CAS/replay/current access, notification phase independence and strict chain validation.');
