import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditFacultySnapshot } from './audit-faculty-snapshot.mjs';

const fixture = {
  users: [
    { id: 'a', telegramId: '111', realName: 'PRIVATE-NAME', facultyId: 'f1', role: 'faculty_helper', registered: true, competencies: ['sound', 'light'], primaryCompetency: 'absent' },
    { id: 'b', telegramId: '111', facultyId: 'f2', role: 'faculty_responsible', competencies: ['unknown'] },
    { id: 'c', role: 'organizer' },
    { id: 'd', role: 'faculty_helper', facultyId: 'missing' },
  ],
  faculties: [{ id: 'f1' }, { id: 'f2' }], facultyCompetencies: ['sound', 'light', ' Sound '],
  tasks: [
    { id: 'PRIVATE-ID', title: 'PRIVATE-TITLE', facultyId: 'all', status: 'waiting', assignedTo: ['a', 'b'], assigneeNotes: { a: { executor: 'PRIVATE-COMMENT' } } },
    { facultyId: 'f1', status: 'assigned', assignedTo: ['a', 'b', 'c', 'missing', 'missing'] },
    { facultyId: 'all', status: 'completed', assignedTo: ['a'] },
    { facultyId: 'all', status: 'cancelled', assignedTo: ['a'] },
    { facultyId: 'missing', status: 'unrecognized', assignedTo: [] },
  ],
};
fixture.settings = { notificationDeliveries: [
  ...Array.from({ length: 2000 }, () => ({ category: 'faculty_registration', status: 'sent', chatId: 'PRIVATE-ID', text: 'PRIVATE-REPLY' })),
  { category: 'faculty_registration_decision', status: 'retry', text: 'PRIVATE-DECISION' },
  { category: 'faculty_registration_decision', status: 'unknown' },
  { category: 'PRIVATE-CATEGORY', status: 'PRIVATE-STATUS' }, null,
] };
const before = JSON.stringify(fixture);const report = auditFacultySnapshot(fixture);
assert.equal(report.registrationOutbox.total, 2004);
assert.equal(report.registrationOutbox.categories.faculty_registration.total, 2000, 'sent entries still occupy the bounded registration outbox');
assert.equal(report.registrationOutbox.categories.faculty_registration.byStatus.sent, 2000);
assert.equal(report.registrationOutbox.categories.faculty_registration_decision.byStatus.retry, 1);
assert.equal(report.registrationOutbox.categories.faculty_registration_decision.byStatus.unknown, 1);
assert.equal(report.registrationOutbox.categories.other.byStatus.invalid, 1);
assert.equal(report.registrationOutbox.malformedRecords, 1);
assert.equal(auditFacultySnapshot({ ...fixture, settings: { notificationDeliveries: {} } }).registrationOutbox.malformedContainer, true);
assert.equal(auditFacultySnapshot({ ...fixture, settings: null }).registrationOutbox.malformedContainer, true);
assert.equal(auditFacultySnapshot({ ...fixture, settings: {} }).registrationOutbox.total, 0);
const managedFixture = {
  users: [{ id: 'member', role: 'faculty_helper', registered: true, facultyId: 'f', competencies: ['Archived'], primaryCompetency: 'Archived' }],
  tasks: [], faculties: [{ id: 'f' }], facultyCompetencies: [],
  settings: { facultyModule: { roleCatalog: [{ id: 'r', label: 'Archived', active: false }], accessByUser: {
    member: { status: 'approved', facultyId: 'f', roleIds: ['r'], primaryRoleId: 'r' },
  } } },
};
assert.equal(auditFacultySnapshot(managedFixture).counts.facultyUsersWithUnknownRoles, 0, 'archived stable role remains a valid membership');
assert.deepEqual(auditFacultySnapshot(managedFixture).managedAccess, { total: 1, malformedRecords: 0, missingUsers: 0, unknownRoleIds: 0,
  approvedWithInactiveOrNonFacultyUser: 0, facultyMismatch: 0, roleProjectionMismatch: 0, primaryProjectionMismatch: 0 });
const divergent = structuredClone(managedFixture);
divergent.users[0].role = 'organizer';
divergent.users[0].facultyId = 'other';
divergent.users[0].competencies = ['PRIVATE-ROLE'];
divergent.users[0].primaryCompetency = 'PRIVATE-ROLE';
divergent.settings.facultyModule.accessByUser.missing = { roleIds: ['r'] };
divergent.settings.facultyModule.accessByUser.bad = null;
const divergentReport = auditFacultySnapshot(divergent);
assert.equal(divergentReport.managedAccess.approvedWithInactiveOrNonFacultyUser, 1);
assert.equal(divergentReport.managedAccess.facultyMismatch, 1);
assert.equal(divergentReport.managedAccess.roleProjectionMismatch, 1);
assert.equal(divergentReport.managedAccess.primaryProjectionMismatch, 1);
assert.equal(divergentReport.managedAccess.missingUsers, 1);
assert.equal(divergentReport.managedAccess.malformedRecords, 1);
assert.ok(!JSON.stringify(divergentReport).includes('PRIVATE-ROLE'));
const unknownStableRole = structuredClone(managedFixture);
unknownStableRole.settings.facultyModule.accessByUser.member.roleIds = ['PRIVATE-ID'];
assert.equal(auditFacultySnapshot(unknownStableRole).managedAccess.unknownRoleIds, 1);
assert.equal(auditFacultySnapshot(unknownStableRole).managedAccess.roleProjectionMismatch, 1);
assert.equal(JSON.stringify(fixture), before, 'Audit must not mutate/repair source');
assert.equal(report.counts.facultyAllTasks, 3);assert.equal(report.counts.activeFacultyAllTasks, 1);
assert.equal(report.counts.completedFacultyAllTasks, 1);assert.equal(report.counts.cancelledFacultyAllTasks, 1);
assert.equal(report.counts.facultySpecificTasks, 1); assert.equal(report.counts.nonFacultyTasks, 0); assert.equal(report.counts.missingFacultyAssigneeLinks, 1);
assert.equal(report.counts.facultyTasksWithMixedFacultyAssignees, 2);
assert.equal(report.counts.mixedFacultyTasksWithDiscussion, 1);assert.equal(report.counts.facultyTasksWithCoreAssignees, 1);
assert.equal(report.counts.facultyAssignmentLinksOutsideScope, 2);assert.equal(report.counts.missingAssigneeLinks, 1);
assert.equal(report.counts.duplicateTelegramIdGroups, 1);assert.equal(report.counts.duplicateRoleNameGroups, 1);
assert.equal(report.counts.facultyUsersWithUnknownFaculty, 1);assert.equal(report.counts.facultyUsersWithoutFaculty, 0);
assert.equal(report.counts.facultyUsersWithUnknownRoles, 1);assert.equal(report.counts.facultyUsersWithMultipleRoles, 1);
assert.equal(report.counts.facultyUsersWithPrimaryOutsideRoles, 1);assert.equal(report.taskStatuses.unknown, 1);
for (const privateValue of ['PRIVATE-NAME', 'PRIVATE-ID', 'PRIVATE-TITLE', 'PRIVATE-COMMENT', '111', 'unrecognized']) assert.ok(!JSON.stringify(report).includes(privateValue), privateValue);
assert.equal(auditFacultySnapshot({ users: [], tasks: [], faculties: [] }).counts.tasks, 0);
assert.throws(() => auditFacultySnapshot({ users: {}, tasks: [], faculties: [] }));
assert.equal(auditFacultySnapshot({ users: [null], tasks: [null], faculties: [null] }).counts.malformedRecords, 3);
assert.equal(auditFacultySnapshot({ users: [{ id: 'x', role: 'pending' }], tasks: [], faculties: [] }).counts.usersWithUnknownSystemRole, 1);
assert.equal(auditFacultySnapshot({ users: [{ id: 'x', role: 'faculty_helper', telegramId: '222', registered: true, deactivatedAt: '2026-01-01' }], tasks: [], faculties: [] }).counts.facultyUsersActiveRegisteredWithValidBinding, 0);
const malformed = {
  users: [
    { id: '', role: 'faculty_helper', registered: true, telegramId: 'PRIVATE-BAD-BINDING' },
    { id: 'ok', role: 'faculty_helper', registered: true, telegramId: { token: 'PRIVATE-OBJECT' } },
    { id: 42, role: 'faculty_helper', registered: true, telegramId: '9007199254740992' },
  ],
  tasks: [{ id: null, assignedTo: 'a' }, { id: 'bad-list', assignedTo: ['a', 123, ' '] }],
  faculties: [{}],
};
const invalid = auditFacultySnapshot(malformed);
assert.equal(invalid.counts.usersWithInvalidOrMissingId, 2);assert.equal(invalid.counts.tasksWithInvalidOrMissingId, 1);
assert.equal(invalid.counts.facultiesWithInvalidOrMissingId, 1);assert.equal(invalid.counts.usersWithInvalidTelegramBinding, 3);
assert.equal(invalid.counts.facultyUsersActiveRegisteredWithValidBinding, 0);
assert.equal(invalid.counts.malformedAssignmentContainers, 1);assert.equal(invalid.counts.malformedAssignmentItems, 2);
for (const value of ['0', '01', '-1', '1.1', '1e3', ' ', true]) {
  assert.equal(auditFacultySnapshot({ users: [{ id: 'x', telegramId: value }], tasks: [], faculties: [] }).counts.usersWithInvalidTelegramBinding, 1);
}
assert.equal(auditFacultySnapshot({ users: [{ id: 'x', telegramId: Number.MAX_SAFE_INTEGER }], tasks: [], faculties: [] }).counts.usersWithInvalidTelegramBinding, 0);
const temp = mkdtempSync(path.join(os.tmpdir(), 'megabot-faculty-audit-'));
const input = path.join(temp, 'synthetic.json');writeFileSync(input, before);
const tool = fileURLToPath(new URL('./audit-faculty-snapshot.mjs', import.meta.url));
const modified = statSync(input).mtimeMs;
const cli = spawnSync(process.execPath, [tool, input], { encoding: 'utf8' });
assert.equal(cli.status, 0, cli.stderr);assert.equal(cli.stderr, '');
const actual = JSON.parse(cli.stdout);
assert.deepEqual(actual.counts, report.counts);assert.equal(actual.source.unchanged, true);
assert.deepEqual(actual.registrationOutbox, report.registrationOutbox);
assert.equal(actual.source.sha256, createHash('sha256').update(before).digest('hex'));
assert.equal(readFileSync(input, 'utf8'), before);assert.equal(statSync(input).mtimeMs, modified);
assert.ok(!cli.stdout.includes('PRIVATE-'));
const malformedInput = path.join(temp, 'malformed.json');writeFileSync(malformedInput, JSON.stringify(malformed));
const malformedCli = spawnSync(process.execPath, [tool, malformedInput], { encoding: 'utf8' });
assert.equal(malformedCli.status, 0);assert.deepEqual(JSON.parse(malformedCli.stdout).counts, invalid.counts);
assert.ok(!malformedCli.stdout.includes('PRIVATE-'));assert.equal(readFileSync(malformedInput, 'utf8'), JSON.stringify(malformed));
writeFileSync(path.join(temp, 'invalid.json'), '{"PRIVATE-SECRET": invalid}');
for (const args of [[], [path.join(temp, 'invalid.json')], [path.join(temp, 'missing.json')]]) {
  const bad = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
  assert.equal(bad.status, 1);assert.equal(bad.stdout, '');assert.ok(!bad.stderr.includes('PRIVATE-'));
}
console.log('Faculty snapshot audit checks passed: legacy-all cohorts, scope/identity/catalog anomalies, privacy, malformed records, CLI failures and source hash/mtime immutability.');
