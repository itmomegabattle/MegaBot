import assert from 'node:assert/strict';
import { applyFacultyCommand, FACULTY_DECISION_REPLY_LIMIT, FacultyCommandError, type FacultyActor, type FacultyCommand } from '../src/facultyRegistration.js';
import { createNotificationDelivery } from '../src/notificationDelivery.js';
import { FACULTY_STORAGE_LIMITS, validateFacultyModule } from '../src/facultyModule.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import type { SimulationState } from '../src/types.js';

const now = new Date('2026-10-22T09:00:00.000Z');
const admin: FacultyActor = { kind: 'member', userId: 'u_admin' };
const member: FacultyActor = { kind: 'member', userId: 'u_member' };
const applicant: FacultyActor = { kind: 'telegram', telegramId: '300' };
let keySequence = 0;
const nextKey = () => `faculty-test-${++keySequence}`;
const initial = (): SimulationState => ({
  users: [
    { id: 'u_admin', username: '@admin', realName: 'Admin', avatarSeed: 'a', telegramId: '100', role: 'admin', registered: true },
    { id: 'u_member', username: '@member', realName: 'Member', avatarSeed: 'm', telegramId: '200', role: 'organizer', registered: true, competencies: ['Звукарь'], primaryCompetency: 'Звукарь' },
    { id: 'u_invited', username: '@invited', realName: 'Core invite', avatarSeed: 'i', role: 'organizer', registered: false },
    { id: 'u_legacy', username: '@legacy', realName: 'Faculty', avatarSeed: 'f', telegramId: '400', role: 'faculty_responsible', registered: true, facultyId: 'fac_a', competencies: ['Звукарь', 'Архивная роль'], primaryCompetency: 'Звукарь' },
  ],
  faculties: [{ id: 'fac_a', name: 'Первый' }, { id: 'fac_b', name: 'Второй' }], facultyCompetencies: ['Звукарь', 'Световик'],
  competencies: [], tasks: [], meetings: [], messages: {}, availabilities: {}, settings: {},
});
let state = initial();
function run(actor: FacultyActor, command: FacultyCommand, key = nextKey(), time = now) {
  return applyFacultyCommand(state, actor, key, command, time);
}
function fails(actor: FacultyActor, command: FacultyCommand, status: number, key = nextKey(), time = now) {
  const before = structuredClone(state);
  assert.throws(() => run(actor, command, key, time), (error) => error instanceof FacultyCommandError && error.status === status);
  assert.deepEqual(state, before, 'failed command must not change users, applications, roles or receipts');
}
fails(member, { type: 'catalog.initialize' }, 403);
fails(applicant, { type: 'catalog.initialize' }, 403);
fails(admin, { type: 'application.start' }, 403);
fails({ kind: 'telegram', telegramId: '1e3' }, { type: 'application.start' }, 403);
fails(applicant, { type: 'application.start' }, 409);
const legacyUsers = structuredClone(state.users);
run(admin, { type: 'catalog.initialize' });
assert.deepEqual(state.users, legacyUsers, 'catalog migration must not approve or modify legacy users');
assert.deepEqual(state.settings!.facultyModule!.accessByUser, {});
const sound = state.settings!.facultyModule!.roleCatalog[0].id;
const light = state.settings!.facultyModule!.roleCatalog[1].id;
const catalogIds = state.settings!.facultyModule!.roleCatalog.map((role) => role.id);
run(admin, { type: 'catalog.initialize' });
assert.deepEqual(state.settings!.facultyModule!.roleCatalog.map((role) => role.id), catalogIds);
fails(member, { type: 'role.create', label: 'Admin' }, 403);
fails(admin, { type: 'role.create', label: 'ЗВУКАРЬ' }, 409);
fails(admin, { type: 'role.create', label: 'Bad\nrole' }, 400);
fails(admin, { type: 'role.create' } as any, 400);
fails(admin, { type: 'role.create', label: null } as any, 400);
fails(admin, { type: 'role.create', label: 'Архивная роль' }, 409);
fails(admin, { type: 'role.update', roleId: sound, expectedVersion: 1, label: 'Архивная роль' }, 409);
fails(admin, { type: 'role.update', roleId: sound, expectedVersion: 1, label: 'АРХИВНАЯ РОЛЬ' }, 409);
const dangerousLabel = run(admin, { type: 'role.create', label: 'Администратор' }).result.roleId!;
fails(admin, { type: 'role.update', roleId: sound, expectedVersion: 0, label: 'Sound' }, 409);
const startKey = nextKey();
const started = run(applicant, { type: 'application.start', username: 'new_person' }, startKey);
assert.equal(started.result.step, 'name');
assert.equal(state.users.length, legacyUsers.length, 'draft must not create a User');
assert.equal(run(applicant, { type: 'application.start', username: 'new_person' }, startKey).replayed, true);
fails(applicant, { type: 'application.start', username: 'other_person' }, 409, startKey);
fails({ kind: 'telegram', telegramId: '500' }, { type: 'application.start', username: 'invited' }, 409);
fails({ kind: 'telegram', telegramId: '100' }, { type: 'application.start', username: 'new_admin_name' }, 409);
assert.deepEqual(state.users, legacyUsers, 'public application must never claim core invites by username');
fails(applicant, { type: 'application.edit', expectedVersion: 1, field: 'realName', value: 'OneName' }, 400);
fails(applicant, { type: 'application.edit', expectedVersion: 1, field: 'realName', value: '-- --' }, 400);
fails(applicant, { type: 'application.edit', expectedVersion: 1, field: 'facultyId', value: 'fac_a' }, 409);
run(applicant, { type: 'application.edit', expectedVersion: 1, field: 'realName', value: '  Иванов Иван Иванович  ' });
fails(applicant, { type: 'application.edit', expectedVersion: 1, field: 'facultyId', value: 'fac_a' }, 409);
fails(applicant, { type: 'application.edit', expectedVersion: 2, field: 'facultyId', value: 'all' }, 409);
fails(applicant, { type: 'application.edit', expectedVersion: 2, field: 'facultyId', value: 'missing' }, 409);
run(applicant, { type: 'application.edit', expectedVersion: 2, field: 'facultyId', value: 'fac_a' });
fails(applicant, { type: 'application.edit', expectedVersion: 3, field: 'role' as any, value: 'admin' }, 400);
fails(applicant, { type: 'application.edit', expectedVersion: 3, field: 'primaryRoleId', value: 'unknown' }, 409);
run(applicant, { type: 'application.edit', expectedVersion: 3, field: 'primaryRoleId', value: dangerousLabel });
state = sanitizeSimulationState(JSON.parse(JSON.stringify(state)));
assert.equal(state.settings!.facultyModule!.applications[0].step, 'confirm', 'saved draft must resume its actual step');
const submitKey = nextKey();
const submitted = run(applicant, { type: 'application.submit', expectedVersion: 4 }, submitKey);
assert.equal(submitted.result.status, 'pending');
assert.equal(state.users.length, legacyUsers.length);
fails(applicant, { type: 'application.edit', expectedVersion: 5, field: 'realName', value: 'Другой Иван' }, 409);
const applicationId = submitted.result.applicationId!;
fails(member, { type: 'application.decision', applicationId, expectedVersion: 5, decision: 'approve' }, 403);
fails(applicant, { type: 'application.decision', applicationId, expectedVersion: 5, decision: 'approve' }, 403);
fails(admin, { type: 'application.decision', applicationId, expectedVersion: 4, decision: 'approve' }, 409);
fails(admin, { type: 'application.decision', applicationId, expectedVersion: 5, decision: 'reject' }, 400);
const approveKey = nextKey();
const approveCommand: FacultyCommand = { type: 'application.decision', applicationId, expectedVersion: 5, decision: 'approve', additionalRoleIds: [sound, sound] };
const beforeDecisionLimit = structuredClone(state);
state.settings!.notificationDeliveries = Array.from({ length: FACULTY_DECISION_REPLY_LIMIT }, (_, index) => createNotificationDelivery({
  category: 'faculty_registration_decision', chatId: '300', text: 'Тест', dedupeKey: `limit-decision-${index}`,
}, now));
fails(admin, approveCommand, 429);
state = beforeDecisionLimit;
const approved = run(admin, approveCommand, approveKey);
const userId = approved.result.userId!;
const user = state.users.find((item) => item.id === userId)!;
assert.equal(user.role, 'faculty_helper', 'functional Администратор must never grant admin or organizer');
assert.equal(user.telegramId, '300');
assert.equal(state.settings!.notificationDeliveries!.filter(item => item.category === 'faculty_registration_decision').length, 1);
assert.equal(state.settings!.notificationDeliveries!.at(-1)!.recipientId, userId);
assert.deepEqual(user.competencies, ['Администратор', 'Звукарь']);
assert.equal(user.primaryCompetency, 'Администратор');
assert.deepEqual(state.settings!.facultyModule!.accessByUser[userId].roleIds, [dangerousLabel, sound]);
const committed = JSON.stringify(state);
assert.deepEqual(run(admin, approveCommand, approveKey).result, approved.result);
assert.equal(JSON.stringify(state), committed, 'exact replay must not create another user or history event');
state = sanitizeSimulationState(JSON.parse(committed));
assert.deepEqual(run(admin, approveCommand, approveKey).result, approved.result, 'commit-before-response retry must recover durable result');
assert.equal(run(applicant, { type: 'application.submit', expectedVersion: 4 }, submitKey).replayed, true);
fails(admin, { ...approveCommand, decision: 'reject', reason: 'Другой ответ' }, 409, approveKey);
fails(admin, approveCommand, 409);
const previousAdminRole = state.users[0].role;
state.users[0].role = 'organizer';
fails(admin, approveCommand, 403, approveKey);
state.users[0].role = previousAdminRole;

// Rename/archive preserves stable links and legacy extra roles, never edits core competencies.
const beforeMembershipTests = structuredClone(state);
const membership: FacultyCommand = { type: 'membership.update', userId, expectedVersion: 1, facultyId: 'fac_b', roleIds: [light, sound], primaryRoleId: light };
fails(member, membership, 403);
fails(applicant, membership, 403);
fails(admin, { ...membership, expectedVersion: 0 }, 409);
fails(admin, { ...membership, facultyId: 'all' }, 409);
fails(admin, { ...membership, roleIds: [light, light] }, 400);
fails(admin, { ...membership, roleIds: ['missing'], primaryRoleId: 'missing' }, 409);
const membershipKey = nextKey();
run(admin, membership, membershipKey);
const changedUser = state.users.find(item => item.id === userId)!;
assert.equal(changedUser.facultyId, 'fac_b');
assert.equal(changedUser.role, 'faculty_helper');
assert.equal(changedUser.telegramId, '300');
assert.deepEqual(changedUser.competencies, ['Световик', 'Звукарь']);
assert.equal(changedUser.primaryCompetency, 'Световик');
assert.equal(state.settings!.facultyModule!.accessByUser[userId].version, 2);
assert.deepEqual(state.tasks, beforeMembershipTests.tasks);
assert.deepEqual(state.settings!.facultyModule!.applications, beforeMembershipTests.settings!.facultyModule!.applications);
state = sanitizeSimulationState(JSON.parse(JSON.stringify(state)));
const afterMembership = structuredClone(state);
assert.equal(run(admin, membership, membershipKey).replayed, true);
assert.deepEqual(state, afterMembership);
run(admin, { type: 'role.update', roleId: light, expectedVersion: 1, active: false });
run(admin, { ...membership, expectedVersion: 2 }); // Existing archived primary survives an unrelated edit.
fails(admin, { ...membership, expectedVersion: 3, roleIds: [sound], primaryRoleId: light }, 400);
run(admin, { ...membership, expectedVersion: 3, roleIds: [sound], primaryRoleId: sound });
fails(admin, { ...membership, expectedVersion: 4 }, 409); // Archived membership cannot be reintroduced.
state.settings!.facultyModule!.accessByUser[userId].status = 'revoked';
fails(admin, { ...membership, expectedVersion: 4, roleIds: [sound], primaryRoleId: sound }, 409);
state = structuredClone(beforeMembershipTests);
state.settings!.facultyModule!.accessByUser[userId].version = Number.MAX_SAFE_INTEGER;
fails(admin, { ...membership, expectedVersion: Number.MAX_SAFE_INTEGER }, 409);
state = beforeMembershipTests;
run(admin, { type: 'role.update', roleId: sound, expectedVersion: 1, label: 'Звукооператор' });
assert.equal(state.users.find((item) => item.id === 'u_member')!.primaryCompetency, 'Звукарь');
assert.deepEqual(state.users.find((item) => item.id === 'u_legacy')!.competencies, ['Звукооператор', 'Архивная роль']);
assert.equal(state.settings!.facultyModule!.accessByUser[userId].roleIds[1], sound);
const usersBeforeArchive = structuredClone(state.users);
run(admin, { type: 'role.update', roleId: sound, expectedVersion: 2, active: false });
assert.deepEqual(state.users, usersBeforeArchive, 'archiving a role must not rewrite any member fields');
assert.ok(!state.facultyCompetencies!.includes('Звукооператор'));
assert.ok(state.users.find((item) => item.id === userId)!.competencies!.includes('Звукооператор'));
fails(admin, { type: 'role.create', label: 'Звукооператор' }, 409);

const second: FacultyActor = { kind: 'telegram', telegramId: '600' };
run(second, { type: 'application.start' });
run(second, { type: 'application.edit', expectedVersion: 1, field: 'realName', value: 'Петров Пётр' });
run(second, { type: 'application.edit', expectedVersion: 2, field: 'facultyId', value: 'fac_b' });
fails(second, { type: 'application.edit', expectedVersion: 3, field: 'primaryRoleId', value: sound }, 409);
run(second, { type: 'application.edit', expectedVersion: 3, field: 'primaryRoleId', value: light });
const secondSubmitted = run(second, { type: 'application.submit', expectedVersion: 4 }).result;
run(second, { type: 'application.cancel', expectedVersion: 5 });
fails(admin, { type: 'application.decision', applicationId: secondSubmitted.applicationId!, expectedVersion: 5, decision: 'approve' }, 409);
fails(second, { type: 'application.start' }, 409);
run(second, { type: 'application.start', expectedVersion: 6 });
assert.equal(state.settings!.facultyModule!.applications.length, 2, 'restart must reuse the identity and preserve previous history');
const restarted = state.settings!.facultyModule!.applications[1];
assert.ok(restarted.history.some((event) => event.action === 'cancel'));
assert.equal(restarted.realName, undefined);
fails(second, { type: 'application.edit', expectedVersion: 7, field: 'realName', value: 'Петров Пётр' }, 409, nextKey(), new Date('2026-10-30T09:00:00.000Z'));

// Collision and stale catalog checks are repeated at approval, not only at draft entry.
state = initial();
run(admin, { type: 'catalog.initialize' });
const roleId = state.settings!.facultyModule!.roleCatalog[0].id;
run(applicant, { type: 'application.start', username: 'collision' });
run(applicant, { type: 'application.edit', expectedVersion: 1, field: 'realName', value: 'Сидоров Сидор' });
run(applicant, { type: 'application.edit', expectedVersion: 2, field: 'facultyId', value: 'fac_a' });
run(applicant, { type: 'application.edit', expectedVersion: 3, field: 'primaryRoleId', value: roleId });
const pending = run(applicant, { type: 'application.submit', expectedVersion: 4 }).result;
const decision: FacultyCommand = { type: 'application.decision', applicationId: pending.applicationId!, expectedVersion: 5, decision: 'approve' };
fails(admin, { ...decision, role: 'admin' } as any, 400);
fails(admin, { ...decision, additionalRoleIds: 'admin' } as any, 400);
state.users.push({ ...state.users[1], id: 'collision', username: '@collision', telegramId: '999' });
fails(admin, decision, 409);
state.users.pop();
state.users.push({ ...state.users[1], id: 'collision', telegramId: '300', active: false });
fails(admin, decision, 409);
state.users.pop();
run(admin, { type: 'role.update', roleId, expectedVersion: 1, active: false });
fails(admin, decision, 409);
run(admin, { type: 'application.decision', applicationId: pending.applicationId!, expectedVersion: 5, decision: 'reject', reason: 'Уточни роль на факультете.' });
assert.equal(state.users.length, 4);
assert.equal(state.settings!.facultyModule!.applications[0].decision!.reason, 'Уточни роль на факультете.');
run(applicant, { type: 'application.start', expectedVersion: 6, username: 'collision' });
assert.ok(state.settings!.facultyModule!.applications[0].history.some((event) => event.reason === 'Уточни роль на факультете.'));
validateFacultyModule(state.settings!.facultyModule);

// Strict command fields and bounded resources reject before any commit.
fails(admin, { type: 'role.create', label: 'Test', permissions: ['admin'] } as any, 400);
fails(admin, { type: '__proto__' } as any, 400);
fails(admin, { type: 'role.create', label: 'Test' }, 400, 'short');
const roleCount = state.settings!.facultyModule!.roleCatalog.length;
while (state.settings!.facultyModule!.roleCatalog.length < FACULTY_STORAGE_LIMITS.roles) {
  const index = state.settings!.facultyModule!.roleCatalog.length;
  state.settings!.facultyModule!.roleCatalog.push({ id: `limit_${index}`, label: `Limit ${index}`, active: true, version: 1 });
}
fails(admin, { type: 'role.create', label: 'One too many' }, 429);
state.settings!.facultyModule!.roleCatalog.length = roleCount;
const retainedApplications = state.settings!.facultyModule!.applications;
state.settings!.facultyModule!.applications = Array.from({ length: FACULTY_STORAGE_LIMITS.applications }, (_, index) => ({
  id: `limit_app_${index}`, telegramId: String(10000 + index), status: 'draft', step: 'name', version: 1,
  createdAt: now.toISOString(), updatedAt: now.toISOString(), expiresAt: '2026-10-29T09:00:00.000Z',
  history: [{ action: 'start', actorId: `telegram:${10000 + index}`, at: now.toISOString(), version: 1 }],
}));
fails({ kind: 'telegram', telegramId: '900000' }, { type: 'application.start' }, 429);
state.settings!.facultyModule!.applications = retainedApplications;
const bounded = retainedApplications[0];
bounded.version = FACULTY_STORAGE_LIMITS.history;
bounded.history = Array.from({ length: FACULTY_STORAGE_LIMITS.history }, (_, index) => ({ action: 'edit', actorId: 'telegram:300', at: now.toISOString(), version: index + 1 }));
fails(applicant, { type: 'application.edit', expectedVersion: bounded.version, field: 'realName', value: 'Новый Участник' }, 429);
state.settings!.idempotencyRecords = Array.from({ length: 5000 }, (_, index) => ({ actorId: 'other', key: String(index), operation: 'test', bodyHash: '0'.repeat(64), status: 'completed', createdAt: now.toISOString() }));
fails(admin, { type: 'role.create', label: 'Test' }, 429);
console.log('Faculty registration domain passed: admin-only roles/decisions, durable draft steps, pending without User, immutable numeric identity, username/core collision denial, safe functional roles, archive/rename, version races, cancellation, bounded resources and atomic replay after restart.');

// Profile command is self-only, atomic and replayable; no changes to membership/identity.
const profileState = initial();
const self = { kind: 'member', userId: 'u_legacy' } as const;
const profileCommand = { type: 'profile.update', expectedRealName: 'Faculty', realName: '  Новый  Участник  ' } as const;
const profileInitial = structuredClone(profileState);
applyFacultyCommand(profileState, self, 'profile-test-success', profileCommand, now);
assert.deepEqual(profileState.users, profileInitial.users.map(user => user.id === self.userId ? { ...user, realName: 'Новый Участник' } : user));
assert.equal(applyFacultyCommand(profileState, self, 'profile-test-success', profileCommand, now).replayed, true);
for (const [actor, command, status] of [
  [admin, profileCommand, 403], [member, profileCommand, 403], [applicant, profileCommand, 403],
  [self, profileCommand, 409],
  [self, { ...profileCommand, expectedRealName: 'Новый Участник', realName: 'Один' }, 400],
  [self, { ...profileCommand, expectedRealName: 'Новый Участник', realName: 'Имя\nФамилия' }, 400],
  [self, { ...profileCommand, expectedRealName: 'Новый Участник', userId: 'u_admin' }, 400],
] as const) {
  const before = structuredClone(profileState);
  assert.throws(() => applyFacultyCommand(profileState, actor, 'profile-test-invalid', command as FacultyCommand, now), error => error instanceof FacultyCommandError && error.status === status);
  assert.deepEqual(profileState, before);
}
profileState.users.find(user => user.id === self.userId)!.active = false;
assert.throws(() => applyFacultyCommand(profileState, self, 'profile-test-success', profileCommand, now), error => error instanceof FacultyCommandError && error.status === 403);
console.log('Faculty profile domain passed: self-only, name-only, CAS, atomic rejection, immutable rights/identity and authorized replay.');

// Request-only access changes never alter effective membership; no HTTP surface yet.
const requestState = initial();
applyFacultyCommand(requestState, admin, 'request-catalog-initialize', { type: 'catalog.initialize' }, now);
const requestedRole = requestState.settings!.facultyModule!.roleCatalog.find(role => role.label === 'Световик')!;
const requestActor = { kind: 'member', userId: 'u_legacy' } as const;
const requested = { type: 'access-change.create', facultyId: 'fac_b', primaryRoleId: requestedRole.id } as const;
const requestUsers = structuredClone(requestState.users);
const effectiveAccess = structuredClone(requestState.settings!.facultyModule!.accessByUser);
const createdRequest = applyFacultyCommand(requestState, requestActor, 'request-create-test', requested, now);
assert.deepEqual(requestState.users, requestUsers);
assert.deepEqual(requestState.settings!.facultyModule!.accessByUser, effectiveAccess);
assert.equal(applyFacultyCommand(requestState, requestActor, 'request-create-test', requested, now).replayed, true);
assert.equal(requestState.settings!.facultyModule!.accessChanges!.length, 1);
for (const [actor, command, status] of [
  [admin, requested, 403], [member, requested, 403], [applicant, requested, 403],
  [requestActor, requested, 409],
  [requestActor, { ...requested, userId: 'u_admin' }, 400],
  [requestActor, { ...requested, role: 'admin' }, 400],
  [requestActor, { ...requested, facultyId: 'all' }, 409],
  [requestActor, { ...requested, primaryRoleId: 'missing' }, 409],
  [requestActor, { type: 'access-change.cancel', requestId: createdRequest.result.requestId!, expectedVersion: 2 }, 409],
  [requestActor, { type: 'access-change.cancel', requestId: 'not-own', expectedVersion: 1 }, 404],
] as const) {
  const before = structuredClone(requestState);
  assert.throws(() => applyFacultyCommand(requestState, actor, 'request-negative-test', command as FacultyCommand, now), error => error instanceof FacultyCommandError && error.status === status);
  assert.deepEqual(requestState, before);
}
const cancelledCommand = { type: 'access-change.cancel', requestId: createdRequest.result.requestId!, expectedVersion: 1 } as const;
applyFacultyCommand(requestState, requestActor, 'request-cancel-test', cancelledCommand, now);
assert.equal(applyFacultyCommand(requestState, requestActor, 'request-cancel-test', cancelledCommand, now).replayed, true);
assert.equal(requestState.settings!.facultyModule!.accessChanges![0].status, 'cancelled');
assert.deepEqual(requestState.users, requestUsers);
assert.deepEqual(requestState.settings!.facultyModule!.accessByUser, effectiveAccess);
const restartedRequests = sanitizeSimulationState(JSON.parse(JSON.stringify(requestState)));
assert.deepEqual(restartedRequests.settings!.facultyModule!.accessChanges, requestState.settings!.facultyModule!.accessChanges);
assert.equal(applyFacultyCommand(restartedRequests, requestActor, 'request-create-test', requested, now).replayed, true);
applyFacultyCommand(restartedRequests, requestActor, 'request-create-after-cancel', requested, now);
assert.equal(restartedRequests.settings!.facultyModule!.accessChanges!.filter(item => item.status === 'pending').length, 1);
console.log('Faculty access-change requests passed: self-only durable create/cancel/replay, one pending, atomic errors, no effective access changes. Decision/API/UI remain disabled.');
const secondRequestState = structuredClone(restartedRequests);
secondRequestState.users.push({ ...structuredClone(secondRequestState.users.find(user => user.id === 'u_legacy')!), id: 'u_other_faculty', username: '@other_faculty', telegramId: '900' });
const secondRequestActor = { kind: 'member', userId: 'u_other_faculty' } as const;
const otherRequest = applyFacultyCommand(secondRequestState, secondRequestActor, 'request-other-user-create', requested, now);
const beforeOtherCancel = structuredClone(secondRequestState);
assert.throws(() => applyFacultyCommand(secondRequestState, requestActor, 'request-other-user-denied', { type: 'access-change.cancel', requestId: otherRequest.result.requestId!, expectedVersion: 1 }, now), error => error instanceof FacultyCommandError && error.status === 404);
assert.deepEqual(secondRequestState, beforeOtherCancel);
secondRequestState.users.find(user => user.id === secondRequestActor.userId)!.active = false;
assert.throws(() => applyFacultyCommand(secondRequestState, secondRequestActor, 'request-other-user-create', requested, now), error => error instanceof FacultyCommandError && error.status === 403);
console.log('Access-change ownership passed: another faculty request is hidden, deactivated replay denied.');

const decisionState = structuredClone(restartedRequests);
const decisionRequest = decisionState.settings!.facultyModule!.accessChanges!.find(item => item.status === 'pending')!;
const approveRequest = { type: 'access-change.decision', requestId: decisionRequest.id, expectedVersion: 1, decision: 'approve', roleIds: [requestedRole.id] } as const;
function requestDecisionFails(actor: FacultyActor, command: FacultyCommand, status: number) {
  const before = structuredClone(decisionState);
  assert.throws(() => applyFacultyCommand(decisionState, actor, nextKey(), command, now), error => error instanceof FacultyCommandError && error.status === status);
  assert.deepEqual(decisionState, before);
}
requestDecisionFails(requestActor, approveRequest as any, 403);
requestDecisionFails(member, approveRequest as any, 403);
requestDecisionFails(admin, { ...approveRequest, roleIds: ['admin'] }, 400);
requestDecisionFails(admin, { ...approveRequest, roleIds: [requestedRole.id, 'admin'] }, 409);
requestDecisionFails(admin, { ...approveRequest, roleIds: [] }, 400);
requestDecisionFails(admin, { ...approveRequest, decision: 'reject', roleIds: undefined }, 400);
const beforeDecisionUser = structuredClone(decisionState.users.find(user => user.id === requestActor.userId)!);
applyFacultyCommand(decisionState, admin, 'request-decision-approved', { ...approveRequest, roleIds: [...approveRequest.roleIds] }, now);
assert.deepEqual(decisionState.users.find(user => user.id === requestActor.userId), { ...beforeDecisionUser, facultyId: 'fac_b', competencies: ['Световик'], primaryCompetency: 'Световик' });
assert.equal(decisionState.settings!.facultyModule!.accessByUser[requestActor.userId].version, 1, 'legacy approval creates a managed access without creating a new User');
assert.deepEqual(decisionState.settings!.facultyModule!.accessChanges![1].decision?.roleIds, [requestedRole.id]);
const decisionDeliveries = decisionState.settings!.notificationDeliveries!.length;
assert.equal(applyFacultyCommand(decisionState, admin, 'request-decision-approved', { ...approveRequest, roleIds: [...approveRequest.roleIds] }, now).replayed, true);
assert.equal(decisionState.settings!.notificationDeliveries!.length, decisionDeliveries);
requestDecisionFails(admin, { ...approveRequest, roleIds: [...approveRequest.roleIds] }, 409);
const soundId = decisionState.settings!.facultyModule!.roleCatalog.find(role => role.label === 'Звукарь')!.id;
const backRequest = applyFacultyCommand(decisionState, requestActor, 'request-back-create', { type: 'access-change.create', facultyId: 'fac_a', primaryRoleId: soundId }, now).result.requestId!;
applyFacultyCommand(decisionState, admin, 'request-intervening-membership', { type: 'membership.update', userId: requestActor.userId, expectedVersion: 1, facultyId: 'fac_b', roleIds: [requestedRole.id], primaryRoleId: requestedRole.id }, now);
requestDecisionFails(admin, { type: 'access-change.decision', requestId: backRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, 409);
applyFacultyCommand(decisionState, admin, 'request-back-reject', { type: 'access-change.decision', requestId: backRequest, expectedVersion: 1, decision: 'reject', reason: 'Доступ уже изменён организаторами' }, now);
assert.equal(decisionState.users.find(user => user.id === requestActor.userId)!.facultyId, 'fac_b');
const queueRequest = applyFacultyCommand(decisionState, requestActor, 'request-queue-create', { type: 'access-change.create', facultyId: 'fac_a', primaryRoleId: soundId }, now).result.requestId!;
const retainedReplies = structuredClone(decisionState.settings!.notificationDeliveries!);
decisionState.settings!.notificationDeliveries = Array.from({ length: FACULTY_DECISION_REPLY_LIMIT }, (_, index) => ({ ...retainedReplies[0], id: `request-cap-${index}`, dedupeKey: `request-cap-${index}`, status: 'sent' as const }));
requestDecisionFails(admin, { type: 'access-change.decision', requestId: queueRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, 429);
decisionState.settings!.notificationDeliveries = retainedReplies;
const beforeBindingChange = decisionState.users.find(user => user.id === requestActor.userId)!.telegramId;
decisionState.users.find(user => user.id === requestActor.userId)!.telegramId = '999';
requestDecisionFails(admin, { type: 'access-change.decision', requestId: queueRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, 409);
decisionState.users.find(user => user.id === requestActor.userId)!.telegramId = beforeBindingChange;
const terminalRoundtrip = sanitizeSimulationState(JSON.parse(JSON.stringify(decisionState)));
assert.deepEqual(terminalRoundtrip.settings!.facultyModule!.accessChanges, decisionState.settings!.facultyModule!.accessChanges);
console.log('Access-change decisions passed: admin-only atomic approval/rejection, legacy managed access, immutable identity/system role, stale/binding conflicts, one outbox delivery, cap rollback and terminal roundtrip.');
const decisionTarget = decisionState.users.find(user => user.id === requestActor.userId)!;
decisionTarget.active = false;
requestDecisionFails(admin, { type: 'access-change.decision', requestId: queueRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, 409);
delete decisionTarget.active;
const requestedSound = decisionState.settings!.facultyModule!.roleCatalog.find(role => role.id === soundId)!;
requestedSound.active = false;
requestDecisionFails(admin, { type: 'access-change.decision', requestId: queueRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, 409);
requestedSound.active = true;
requestDecisionFails(admin, { type: 'access-change.decision', requestId: queueRequest, expectedVersion: 1, decision: 'reject', reason: 'Bad\nReason' }, 400);
applyFacultyCommand(decisionState, requestActor, 'request-cancel-before-decision', { type: 'access-change.cancel', requestId: queueRequest, expectedVersion: 1 }, now);
requestDecisionFails(admin, { type: 'access-change.decision', requestId: queueRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, 409);
const managedRequest = applyFacultyCommand(decisionState, requestActor, 'request-managed-create', { type: 'access-change.create', facultyId: 'fac_a', primaryRoleId: soundId }, now).result.requestId!;
applyFacultyCommand(decisionState, requestActor, 'request-profile-unrelated', { type: 'profile.update', expectedRealName: decisionTarget.realName, realName: 'Обновлённое Имя' }, now);
applyFacultyCommand(decisionState, admin, 'request-managed-approve', { type: 'access-change.decision', requestId: managedRequest, expectedVersion: 1, decision: 'approve', roleIds: [soundId] }, now);
assert.equal(decisionState.settings!.facultyModule!.accessByUser[requestActor.userId].version, 3);
assert.equal(decisionState.users.find(user => user.id === requestActor.userId)!.realName, 'Обновлённое Имя');
assert.equal(decisionState.users.find(user => user.id === requestActor.userId)!.role, beforeDecisionUser.role);
console.log('Access-change decision regression passed: inactive/archived/cancelled requests fail closed, managed approval increments access version, unrelated name edit remains intact.');
