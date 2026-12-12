import assert from 'node:assert/strict';
import { deactivateUser, findOrphanUserReferences, isUserActive, purgeCoreUser, restoreCoreUser } from '../src/userLifecycle.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import type { SimulationState } from '../src/types.js';

const baseState = (): SimulationState => ({
  users: [
    { id: 'admin-1', username: '@admin1', realName: 'Admin One', role: 'admin', avatarSeed: 'a', registered: true },
    { id: 'admin-2', username: '@admin2', realName: 'Admin Two', role: 'admin', avatarSeed: 'b', registered: true },
    { id: 'member', username: '@member', realName: 'Member', role: 'organizer', avatarSeed: 'm', registered: true },
  ],
  faculties: [], facultyCompetencies: [], competencies: [], availabilities: {}, messages: {}, events: [],
  meetings: [{ id: 'past-meeting', title: 'History', type: 'custom', date: '01.01.25', time: '10:00', duration: 60, hostId: 'member', participants: ['member'], attendeeIds: ['member'], status: 'completed' }],
  tasks: [{
    id: 'active-task', version: 1, title: 'Active', description: '', deadline: '31.12.30', assignedTo: ['member'], creatorId: 'member',
    sow: '', tips: [], status: 'assigned', priority: 'normal', assigneeNotes: { member: { history: [{ id: 'comment', authorId: 'member', side: 'executor', text: 'Done', createdAt: '2026-09-28T00:00:00.000Z' }] } },
  }, {
    id: 'history-task', version: 1, title: 'History', description: '', deadline: '01.01.25', assignedTo: ['member'], creatorId: 'member',
    sow: '', tips: [], status: 'completed', priority: 'normal', completedBy: 'member', completionComments: { member: 'Ready' },
  }],
  settings: {},
});

{
  const state = baseState();
  const preview = deactivateUser(state, 'member', 'admin-1');
  assert.equal(preview.ok, false);
  assert.equal(preview.ok ? '' : preview.code, 'active_tasks_require_confirmation');
  assert.equal(isUserActive(state.users[2]), true);

  const result = deactivateUser(state, 'member', 'admin-1', true);
  assert.equal(result.ok, true);
  assert.equal(isUserActive(state.users[2]), false);
  assert.equal(state.users[2].registered, false);
  assert.equal(state.tasks[0].status, 'open');
  assert.equal(state.tasks[0].assignedTo, null);
  assert.deepEqual(state.tasks[1].assignedTo, ['member']);
  assert.equal(state.tasks[1].creatorId, 'member');
  assert.equal(state.meetings[0].hostId, 'member');
  assert.deepEqual(findOrphanUserReferences(state), []);
}

{
  const state = baseState();
  state.availabilities.member = { userId: 'member', slots: { 0: [10] }, updatedAt: '2026-09-28T00:00:00.000Z' };
  state.messages.member = [{ id: 'message', userId: 'member', sender: 'bot', text: 'History', timestamp: '2026-09-28T00:00:00.000Z' }];
  const result = purgeCoreUser(state, 'member', 'admin-1', true);
  assert.equal(result.ok, true);
  assert.equal(state.users.some((user) => user.id === 'member'), false);
  assert.equal(state.availabilities.member, undefined);
  assert.equal(state.messages.member, undefined);
  assert.equal(state.meetings.length, 0, 'historical meetings hosted by a removed person must not retain a dangling host');
  assert.equal(state.tasks[0].creatorId, undefined);
  assert.equal(state.tasks[0].assignedTo, null);
  assert.equal(state.tasks[1].creatorId, undefined);
  assert.equal(state.tasks[1].completedBy, undefined);
  assert.deepEqual(findOrphanUserReferences(state), []);
}

{
  const state = baseState();
  state.meetings.push({ id: 'future', title: 'Future', type: 'custom', date: '31.12.30', time: '10:00', duration: 60, hostId: 'member', participants: 'all', status: 'scheduled' });
  const result = deactivateUser(state, 'member', 'admin-1', true);
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'scheduled_meetings_require_reassignment');
}

{
  const state = baseState();
  state.users = state.users.filter((user) => user.id !== 'admin-2');
  const result = deactivateUser(state, 'admin-1', 'admin-1', true);
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /последнего/);
}

{
  const state = baseState();
  state.availabilities.member = { userId: 'member', slots: { 0: [10] }, updatedAt: '2026-09-28T00:00:00.000Z' };
  state.messages.member = [{ id: 'message', userId: 'member', sender: 'bot', text: 'History', timestamp: '2026-09-28T00:00:00.000Z' }];
  state.users = state.users.filter((user) => user.id !== 'member');
  const orphans = findOrphanUserReferences(state);
  assert.deepEqual(new Set(orphans.map((item) => `${item.entity}.${item.field}`)), new Set([
    'availability.userId', 'message.ownerId', 'message.userId', 'meeting.hostId', 'meeting.participants', 'meeting.attendeeIds', 'task.assignedTo', 'task.creatorId',
    'task.assigneeNotes', 'task.assigneeNotes.history.authorId', 'task.completedBy', 'task.completionComments',
  ]));
}

{
  const state = baseState();
  state.users[2].role = 'faculty_helper';
  state.users[2].facultyId = 'f';
  state.faculties = [{ id: 'f', name: 'Факультет' }];
  state.settings!.facultyModule = { version: 1, roleCatalog: [{ id: 'r', label: 'Световик', active: true, version: 1 }], applications: [],
    accessByUser: { member: { userId: 'member', facultyId: 'f', roleIds: ['r'], primaryRoleId: 'r', status: 'approved', source: 'admin', version: 1, decidedBy: 'admin-1', decidedAt: '2026-01-01T00:00:00.000Z' } } };
  const before = structuredClone(state);
  assert.equal(deactivateUser(state, 'member', 'admin-1').ok, false);
  assert.deepEqual(state, before, 'unconfirmed task release must not revoke access');
  assert.equal(deactivateUser(state, 'member', 'admin-1', true).ok, true);
  const access = state.settings!.facultyModule!.accessByUser.member;
  assert.equal(access.status, 'revoked');
  assert.equal(access.version, 2);
  assert.equal(access.decidedBy, 'admin-1');
  assert.equal(access.decidedAt, state.users[2].deactivatedAt);
  assert.deepEqual(access.roleIds, ['r']);
  const once = structuredClone(access);
  assert.equal(deactivateUser(state, 'member', 'admin-2', true).ok, true);
  assert.deepEqual(access, once, 'repeated deactivation must not rewrite revision/actor/time');
  assert.deepEqual(sanitizeSimulationState(JSON.parse(JSON.stringify(state))).settings!.facultyModule!.accessByUser.member, once);
  const overflow = structuredClone(before);
  overflow.settings!.facultyModule!.accessByUser.member.version = Number.MAX_SAFE_INTEGER;
  const overflowBefore = structuredClone(overflow);
  assert.equal(deactivateUser(overflow, 'member', 'admin-1', true).ok, false);
  assert.deepEqual(overflow, overflowBefore, 'revision overflow must reject before releasing tasks or changing user');
  const stale = structuredClone(before);
  stale.users[2].active = false;
  assert.equal(deactivateUser(stale, 'member', 'admin-2').ok, true);
  assert.equal(stale.settings!.facultyModule!.accessByUser.member.status, 'revoked');
  assert.equal(stale.settings!.facultyModule!.accessByUser.member.version, 2);
  assert.deepEqual(stale.tasks, before.tasks, 'repairing inactive access metadata must not release tasks again');
}
{
  const state = baseState();
  assert.equal(deactivateUser(state, 'member', 'admin-1', true).ok, true);
  const user = state.users[2]; const at = user.deactivatedAt!;
  const history = structuredClone({ tasks: state.tasks, meetings: state.meetings });
  const before = structuredClone(state);
  assert.equal(restoreCoreUser(state, 'member', 'stale').ok, false); assert.deepEqual(state, before);
  assert.equal(restoreCoreUser(state, 'member', at).ok, true);
  assert.equal(user.id, 'member'); assert.equal(isUserActive(user), true); assert.equal(user.registered, false);
  assert.equal(user.telegramInviteVersion, 2); assert.equal(user.telegramInviteHash, undefined);
  assert.deepEqual({ tasks: state.tasks, meetings: state.meetings }, history);
  const restored = structuredClone(state);
  assert.equal(restoreCoreUser(state, 'member', at).ok, false); assert.deepEqual(state, restored);
}
console.log('user lifecycle verification passed: deactivation, explicit CAS restore without old sessions/invites, faculty revocation and history preservation');
