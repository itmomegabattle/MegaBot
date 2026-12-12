import assert from 'node:assert/strict';
import { coreFacultyTaskListView, coreFacultyTaskDetailView, queryCoreFacultyTasks, facultyTaskPublicUpdatedAt } from '../src/facultyTaskQuery.js';
import { applyFacultyTaskCommand, facultyTaskWorkflowView, FacultyTaskCommandError } from '../src/facultyTaskWorkflow.js';
import type { SimulationState, Task } from '../src/types.js';
const now = new Date('2026-10-28T12:00:00.000Z');
const state: SimulationState = { users: [
  { id: 'owner', role: 'organizer', registered: true, avatarSeed: 'o', realName: 'Автор', username: '@o' },
  { id: 'other', role: 'organizer', registered: true, avatarSeed: 'x', realName: 'Другой организатор', username: '@x' },
  { id: 'admin', role: 'admin', registered: true, avatarSeed: 'z', realName: 'Admin', username: '@z' },
  { id: 'member', role: 'faculty_helper', facultyId: 'f', registered: true, avatarSeed: 'm', realName: 'Участник', username: '@m' },
], faculties: [{ id: 'f', name: 'Факультет' }, { id: 'g', name: 'Другой факультет' }], tasks: [], meetings: [], messages: {}, availabilities: {},
settings: { facultyModule: { version: 1, roleCatalog: [{ id: 'sound', label: 'Звукарь', active: true, version: 1 }], applications: [], accessByUser: {
  member: { userId: 'member', facultyId: 'f', roleIds: ['sound'], primaryRoleId: 'sound', status: 'approved', source: 'admin', version: 1, decidedBy: 'admin', decidedAt: now.toISOString() },
} } } };
const task = (id: string): Task => ({ id, title: 'Задача ' + id, description: 'Общее описание', deadline: '2026-11-01', creatorId: 'owner', facultyId: 'f', assignedTo: ['member'], priority: 'normal', status: 'waiting', sow: 'Критерий', tips: [], createdAt: '2026-09-01T12:00:00.000Z', version: 1, facultyWorkflow: { schema: 1, phase: 'new', history: [] }, assigneeNotes: { member: { executor: 'PRIVATE NOTE' } }, completionComments: { member: 'PRIVATE LEGACY COMMENT' } });
state.tasks = Array.from({ length: 55 }, (_, i) => task('t' + String(i).padStart(2, '0')));
state.tasks.push({ ...task('hidden_core'), facultyId: undefined, facultyWorkflow: undefined }, { ...task('hidden_bad_faculty'), facultyId: 'missing' }, { ...task('legacy_all'), facultyWorkflow: undefined, facultyId: 'all' });
const first = coreFacultyTaskListView(state, 'owner', {}, now);
assert.equal(first.total, 56); assert.equal(first.tasks.length, 20); assert.equal(first.summary.active, 56);
const second = coreFacultyTaskListView(state, 'owner', { after: first.nextAfter! }, now);
const third = coreFacultyTaskListView(state, 'owner', { after: second.nextAfter! }, now);
assert.equal(new Set([...first.tasks, ...second.tasks, ...third.tasks].map(task => task.id)).size, 56); assert.equal(third.nextAfter, null);
assert.doesNotMatch(JSON.stringify(first), /PRIVATE|hidden_core|hidden_bad_faculty|telegram|assigneeNotes|facultyWorkflow|completionComments/);
for (const query of [{ unknown: 'x' }, { limit: '51' }, { q: [] }, { status: 'waiting' }, { overdue: 'true' }, { staleDays: '2' }, { from: '2026-02-30' }, { from: '2026-11-01', to: '2026-10-01' }, { after: first.nextAfter!, q: 'other' }]) assert.throws(() => coreFacultyTaskListView(state, 'owner', query, now), FacultyTaskCommandError);
assert.throws(() => coreFacultyTaskListView(state, 'member', {}, now), FacultyTaskCommandError);
assert.throws(() => coreFacultyTaskDetailView(state, 'owner', 'hidden_core', now), FacultyTaskCommandError);
assert.throws(() => coreFacultyTaskListView(state, 'owner', { after: first.nextAfter! }, new Date('2026-10-28T21:00:00.000Z')), FacultyTaskCommandError);
assert.equal(coreFacultyTaskListView(state, 'owner', { facultyId: 'g' }, now).summary.active, 0);
assert.equal(coreFacultyTaskListView(state, 'owner', { q: 't00', roleId: 'sound', assigneeId: 'member', authorId: 'owner', from: '2026-11-01', to: '2026-11-01' }, now).total, 1);
const reviewed = state.tasks[0];
applyFacultyTaskCommand(state, 'member', 'query-start-01', { type: 'start', taskId: reviewed.id, expectedVersion: 1 }, now);
applyFacultyTaskCommand(state, 'member', 'query-submit-01', { type: 'submit', taskId: reviewed.id, expectedVersion: 2, text: 'PRIVATE RESULT', link: 'https://example.com/private' }, now);
const observer = coreFacultyTaskDetailView(state, 'other', reviewed.id, now);
assert.deepEqual(observer.workflow.allowedActions, []); assert.equal(observer.workflow.resultRestricted, true);
assert.doesNotMatch(JSON.stringify(observer), /PRIVATE|example.com|drafts|discussion|telegramId|username/);
assert.equal(coreFacultyTaskDetailView(state, 'owner', reviewed.id, now).workflow.submission!.text, 'PRIVATE RESULT');
assert.equal(coreFacultyTaskDetailView(state, 'admin', reviewed.id, now).workflow.submission!.text, 'PRIVATE RESULT');
assert.throws(() => facultyTaskWorkflowView(state, 'other', reviewed.id, {}, true), FacultyTaskCommandError, 'old private workflow endpoint stays author/admin only');
assert.equal(coreFacultyTaskListView(state, 'owner', { status: 'review' }, now).total, 1);
assert.equal(coreFacultyTaskListView(state, 'owner', { status: 'review' }, now).summary.active, 56);
assert.equal(coreFacultyTaskListView(state, 'owner', { staleDays: '7' }, now).total, 55);
const publicTime = facultyTaskPublicUpdatedAt(reviewed);
(reviewed.facultyWorkflow as any).discussion = [{ at: '2099-01-01T00:00:00.000Z', text: 'PRIVATE' }];
assert.equal(facultyTaskPublicUpdatedAt(reviewed), publicTime, 'private discussions/drafts never change public updated filters or counts');
delete reviewed.facultyWorkflow!.discussion;
state.tasks[1].deadline = '2026-10-27'; state.tasks[2].deadline = '28.10';
assert.equal(coreFacultyTaskListView(state, 'owner', { overdue: '1' }, now).total, 1, 'unknown legacy year is not guessed');
applyFacultyTaskCommand(state, 'owner', 'query-accept-01', { type: 'accept', taskId: reviewed.id, expectedVersion: 3, expectedSubmissionVersion: 1 }, now);
assert.equal(coreFacultyTaskListView(state, 'owner', { view: 'completed' }, now).total, 1);
state.tasks[3].facultyId = 'g'; state.tasks[3].assignedTo = [];
assert.equal(coreFacultyTaskListView(state, 'owner', { unassigned: '1' }, now).total, 1);
const grouped = coreFacultyTaskListView(state, 'owner', { group: 'faculty', sort: 'updated', limit: '50' }, now);
assert.ok(grouped.tasks.every((row, i) => i === 0 || grouped.tasks[i - 1].faculty.id <= row.faculty.id));
const allBefore = state.tasks.length;
state.tasks.push({ ...task('before_first'), deadline: '2026-10-01' });
assert.equal(coreFacultyTaskListView(state, 'owner', { after: first.nextAfter! }, now).tasks.some(task => task.id === 'before_first'), false);
assert.equal(state.tasks.length, allBefore + 1, 'query does not mutate domain state');
state.settings!.facultyModule!.accessByUser.member.status = 'revoked';
assert.equal(coreFacultyTaskListView(state, 'owner', { roleId: 'sound' }, now).total, 0);
assert.ok(coreFacultyTaskListView(state, 'owner', { unassigned: '1' }, now).total > 50);
console.log('MF07: permitted server filters/summary/keyset55+legacy, query/day cursor binding, public update privacy, no guessed legacy year, current role/availability, observer metadata vs owner/admin result and private endpoint parity passed.');
