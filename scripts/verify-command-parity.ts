import assert from 'node:assert/strict';
import { chatNavigationTarget } from '../src/chatNavigation.js';
import { meetingScheduleError } from '../src/meetingScheduling.js';
import { completeTaskCommand, releaseTaskCommand, TaskCommandError } from '../src/taskCommands.js';
import type { Task } from '../src/types.js';
import { canReadFacultyTask, canReadFacultyTasks } from '../src/userAccess.js';
import type { SimulationState, User } from '../src/types.js';

const task = (status: Task['status'] = 'assigned'): Task => ({
  id: 'task', version: 1, title: 'Task', description: '', deadline: '31.12.30', assignedTo: ['member'], creatorId: 'admin',
  sow: '', tips: [], status, priority: 'normal', completionComments: {},
});

for (const status of ['cancelled', 'completed'] as const) {
  const candidate = task(status);
  assert.throws(() => releaseTaskCommand(candidate, 'member'), TaskCommandError);
  assert.equal(candidate.status, status);
  assert.deepEqual(candidate.assignedTo, ['member']);
  assert.throws(() => completeTaskCommand(candidate, 'member'), TaskCommandError);
  assert.equal(candidate.version, 1);
}

const released = task();
// Presence, including an invalid/future marker, must never select legacy transitions.
for (const marker of [{ schema: 1, phase: 'new', history: [] }, { schema: 2 }, null]) {
  for (const command of [releaseTaskCommand, completeTaskCommand]) {
    const candidate = { ...task(), facultyWorkflow: marker } as Task;
    const before = structuredClone(candidate);
    assert.throws(() => command(candidate, 'member'), (error: unknown) => error instanceof TaskCommandError && error.code === 'review_required');
    assert.deepEqual(candidate, before);
  }
}
assert.equal(releaseTaskCommand(released, 'member').becameOpen, true);
assert.equal(released.status, 'open');

const completed = task();
completeTaskCommand(completed, 'member', { timeSpentMinutes: 45, completionComment: 'Готово', now: new Date('2030-01-07T12:00:00.000Z') });
assert.equal(completed.status, 'completed');
assert.equal(completed.completedBy, 'member');
assert.equal(completed.completionComments?.member, 'Готово');

const settings = { availabilityActiveDays: [0], availabilityStartHour: 18, availabilityEndHour: 21 };
const now = new Date('2029-01-01T00:00:00.000Z');
assert.equal(meetingScheduleError('07.01.30', '18:00', 1, settings, 'meeting', now), '');
for (const kind of ['meeting', 'setup', 'vibe'] as const) {
  for (const date of ['07.01.30', '08.01.30', '09.01.30', '10.01.30', '11.01.30', '12.01.30', '13.01.30']) {
    for (const time of ['00:00', '03:15', '22:30', '23:59']) {
      assert.equal(meetingScheduleError(date, time, 1, settings, kind, now), '');
    }
  }
  assert.match(meetingScheduleError('01.01.28', '18:00', 1, settings, kind, now), /прошлом/);
  assert.match(meetingScheduleError('31.02.30', '18:00', 1, settings, kind, now), /дату/);
  for (const time of ['24:00', '23:60', 'invalid']) {
    assert.match(meetingScheduleError('08.01.30', time, 1, settings, kind, now), /время/);
  }
}
assert.match(meetingScheduleError('01.01.28', '18:00', 1, settings, 'meeting', now), /прошлом/);
assert.equal(meetingScheduleError('08.01.30', '03:15', 1, settings, 'vibe', now), '');

assert.equal(chatNavigationTarget('Меню'), 'profile');
assert.equal(chatNavigationTarget('/tasks@MegaBot'), 'tasks');
assert.equal(chatNavigationTarget('Встречи'), 'meetings');
assert.equal(chatNavigationTarget('обычный комментарий'), undefined);

const facultyUser = { id: 'member', role: 'faculty_helper', registered: true, active: true, facultyId: 'f' } as User;
const facultyState = { users: [facultyUser], faculties: [{ id: 'f', name: 'Faculty' }], settings: {} } as SimulationState;
const facultyTask = { ...task(), facultyId: 'f' };
assert.equal(canReadFacultyTask(facultyState, facultyUser, facultyTask), true);
assert.equal(canReadFacultyTask(facultyState, facultyUser, { ...facultyTask, facultyId: 'all' }), true);
for (const candidate of [{ ...facultyTask, facultyId: 'other' }, { ...facultyTask, facultyId: undefined }, { ...facultyTask, assignedTo: [] }]) {
  assert.equal(canReadFacultyTask(facultyState, facultyUser, candidate), false);
}
for (const candidate of [{ ...facultyUser, active: false }, { ...facultyUser, registered: false }, { ...facultyUser, facultyId: 'missing' }, { ...facultyUser, role: 'organizer' as const }]) {
  assert.equal(canReadFacultyTasks(facultyState, candidate), false);
}
facultyState.settings.facultyModule = { version: 1, roleCatalog: [], applications: [], accessByUser: {
  member: { userId: 'member', facultyId: 'f', status: 'revoked', roleIds: [], primaryRoleId: '', source: 'admin', version: 1, decidedBy: 'admin', decidedAt: '2026-10-25T00:00:00.000Z' },
} };
assert.equal(canReadFacultyTasks(facultyState, facultyUser), false);
facultyState.settings.facultyModule.accessByUser.member.status = 'approved';
assert.equal(canReadFacultyTasks(facultyState, facultyUser), true);
facultyState.settings.facultyModule.accessByUser.member.facultyId = 'other';
assert.equal(canReadFacultyTasks(facultyState, facultyUser), false);

console.log('Command parity verification passed: task transitions, meeting schedule and global navigation.');
