import assert from 'node:assert/strict';
import { previewFacultyTaskBatch, createFacultyTaskBatch, facultyTaskBatchStatus, type FacultyTaskBatchInput } from '../src/facultyTaskBatches.js';
import { FacultyTaskCommandError, facultyTaskListView, applyFacultyTaskCommand, preserveFacultyTaskWorkflowsOnStaleSave } from '../src/facultyTaskWorkflow.js';
import { preserveFacultyRegistrationOnStaleSave } from '../src/facultyRegistrationBot.js';
import { canDeliverFacultyTaskNotification, readFacultyTaskNotificationContext, FACULTY_TASK_NOTIFICATION_LIMIT } from '../src/facultyTaskNotifications.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { StorageFormatError } from '../src/facultyModule.js';
import { encodeGoogleSheetsDatabaseSnapshot, decodeGoogleSheetsDatabaseSnapshot } from '../src/googleSheetsDatabase.js';
import { prepareIdentityRestore } from '../src/identityRestore.js';
import type { SimulationState } from '../src/types.js';
const now = new Date('2026-10-27T12:00:00.000Z');
function seed(): SimulationState {
  const state: SimulationState = { users: [{ id: 'owner', role: 'organizer', realName: 'Owner', username: '@owner', avatarSeed: 'o', registered: true }],
    faculties: Array.from({ length: 5 }, (_, i) => ({ id: `f${i}`, name: `Факультет ${i}` })), tasks: [], meetings: [], availabilities: {}, messages: {},
    settings: { databaseRevision: 10, facultyModule: { version: 1, roleCatalog: [{ id: 'design', label: 'Дизайн', active: true, version: 1 }, { id: 'collision', label: 'Ответственные', active: true, version: 1 }, { id: 'sound', label: 'Звукарь', active: true, version: 1 }], applications: [], accessByUser: {} } } };
  for (let i = 0; i < 10; i++) {
    const id = `u${i}`, facultyId = `f${Math.floor(i / 2)}`, roleIds = i % 2 ? ['design', 'collision', 'sound'] : ['design'];
    state.users.push({ id, facultyId, role: i % 2 ? 'faculty_helper' : 'faculty_responsible', realName: id, username: '@' + id, avatarSeed: id, registered: true, ...(i === 9 ? {} : { telegramId: String(990000 + i) }) });
    state.settings!.facultyModule!.accessByUser[id] = { userId: id, facultyId, roleIds, primaryRoleId: roleIds[0], status: 'approved', version: 1, source: 'admin', decidedBy: 'owner', decidedAt: now.toISOString() };
  }
  state.users.push({ ...state.users[1], id: 'unapproved', telegramId: '999999' });
  return state;
}
const input: FacultyTaskBatchInput = { selector: { faculties: 'all', audience: 'roles', roleIds: ['design', 'collision'] }, task: { title: 'Общее поручение', description: 'Общий контекст', deadline: '2026-11-01', sow: 'Ссылка на результат' } };
const state = seed(), before = structuredClone(state);
const preview = previewFacultyTaskBatch(state, 'owner', input, now);
assert.equal(preview.rows.length, 5); assert.equal(preview.totalRecipients, 10); assert.deepEqual(state, before);
const command = { ...input, expectedFingerprint: preview.fingerprint };
const created = createFacultyTaskBatch(state, 'owner', 'batch-domain-001', command, now);
assert.equal(created.result.rows.length, 5); assert.equal(state.tasks.length, 5); assert.equal(state.settings!.notificationDeliveries!.length, 9);
assert.equal(new Set(state.tasks.flatMap(task => task.assignedTo!)).size, 10);
assert.equal(created.result.rows.at(-1)!.notification.unbound, 1);
assert.equal(state.settings!.facultyModule!.taskBatches!.length, 1);
const clean = sanitizeSimulationState(state);
assert.deepEqual(clean.settings!.facultyModule!.taskBatches, state.settings!.facultyModule!.taskBatches);
assert.deepEqual(clean.tasks.map(task => task.facultyWorkflow), state.tasks.map(task => task.facultyWorkflow));
const rows = encodeGoogleSheetsDatabaseSnapshot(clean).map(([chunk_index, data]) => ({ chunk_index, data }));
assert.deepEqual(decodeGoogleSheetsDatabaseSnapshot(rows)!.settings!.facultyModule!.taskBatches, clean.settings!.facultyModule!.taskBatches);
const restarted = decodeGoogleSheetsDatabaseSnapshot(rows)!;
const restartBefore = structuredClone(restarted);
assert.deepEqual(createFacultyTaskBatch(restarted, 'owner', 'batch-domain-001', command, now), { ...created, replayed: true });
assert.deepEqual(restarted, restartBefore, 'restart reader preserves the original batch/task/delivery IDs and durable receipt');
assert.deepEqual(prepareIdentityRestore(clean).state.settings!.facultyModule!.taskBatches, clean.settings!.facultyModule!.taskBatches);
const saved = structuredClone(state);
assert.deepEqual(createFacultyTaskBatch(state, 'owner', 'batch-domain-001', command, now), { ...created, replayed: true });
assert.deepEqual(state, saved);
assert.equal(facultyTaskListView(state, 'u0', {}, now).total, 1);
assert.equal(facultyTaskListView(state, 'u2', {}, now).tasks[0].id, state.tasks[1].id);
assert.throws(() => createFacultyTaskBatch(state, 'u0', 'batch-domain-001', command, now), FacultyTaskCommandError);
assert.throws(() => facultyTaskBatchStatus(state, 'u0', created.result.batchId), FacultyTaskCommandError);
applyFacultyTaskCommand(state, 'u0', 'batch-start', { type: 'start', taskId: state.tasks[0].id, expectedVersion: 1 }, now);
assert.equal(state.tasks[0].facultyWorkflow!.phase, 'in_progress'); assert.equal(state.tasks[1].facultyWorkflow!.phase, 'new');
const context = readFacultyTaskNotificationContext(state.settings!.notificationDeliveries![0].dedupeKey)!;
assert.ok(canDeliverFacultyTaskNotification(state, context, context.telegramId));
for (const change of [
  (copy: SimulationState) => { copy.settings!.facultyModule!.accessByUser[context.recipientId].version += 2; },
  (copy: SimulationState) => { copy.settings!.facultyModule!.accessByUser[context.recipientId].status = 'revoked'; },
  (copy: SimulationState) => { copy.users.find(user => user.id === context.recipientId)!.telegramId = '1'; },
  (copy: SimulationState) => { copy.users.find(user => user.id === context.recipientId)!.telegramInviteVersion = 1; },
]) { const copy = structuredClone(state); change(copy); assert.equal(canDeliverFacultyTaskNotification(copy, context, context.telegramId), false); }
for (const change of [
  (copy: SimulationState) => { copy.tasks[0].facultyWorkflow!.batchId = 'missing'; },
  (copy: SimulationState) => { copy.tasks.splice(0, 1); },
  (copy: SimulationState) => { copy.settings!.facultyModule!.taskBatches![0].targets.f0 = ['u4']; },
  (copy: SimulationState) => { copy.settings!.facultyModule!.taskBatches![0].selector.faculties = ['f0']; },
]) { const copy = structuredClone(state); change(copy); assert.throws(() => sanitizeSimulationState(copy), StorageFormatError); assert.throws(() => encodeGoogleSheetsDatabaseSnapshot(copy), StorageFormatError); assert.throws(() => prepareIdentityRestore(copy), StorageFormatError); }
for (const mutate of [
  (copy: SimulationState) => { copy.settings!.facultyModule!.accessByUser.u0.version++; },
  (copy: SimulationState) => { copy.settings!.facultyModule!.roleCatalog[0].version++; },
  (copy: SimulationState) => { copy.faculties!.push({ id: 'new', name: 'Новый' }); },
]) { const copy = seed(); mutate(copy); const original = structuredClone(copy); assert.throws(() => createFacultyTaskBatch(copy, 'owner', 'stale-batch-01', command, now), FacultyTaskCommandError); assert.deepEqual(copy, original); }
const partial = seed(); delete partial.settings!.facultyModule!.accessByUser.u8; delete partial.settings!.facultyModule!.accessByUser.u9;
const partialPreview = previewFacultyTaskBatch(partial, 'owner', input, now);
const partialCommand = { ...input, expectedFingerprint: partialPreview.fingerprint };
const partialBefore = structuredClone(partial);
assert.throws(() => createFacultyTaskBatch(partial, 'owner', 'partial-batch-01', partialCommand, now), FacultyTaskCommandError); assert.deepEqual(partial, partialBefore);
assert.equal(createFacultyTaskBatch(partial, 'owner', 'partial-batch-01', { ...partialCommand, confirmEmpty: true }, now).result.rows.filter(row => row.taskId).length, 4);
const none = seed(); none.settings!.facultyModule!.accessByUser = {};
const noneBefore = structuredClone(none); const nonePreview = previewFacultyTaskBatch(none, 'owner', input, now);
assert.equal(nonePreview.totalRecipients, 0);
assert.throws(() => createFacultyTaskBatch(none, 'owner', 'none-batch-01', { ...input, expectedFingerprint: nonePreview.fingerprint, confirmEmpty: true }, now), FacultyTaskCommandError); assert.deepEqual(none, noneBefore);
const responsible = previewFacultyTaskBatch(seed(), 'owner', { ...input, selector: { faculties: ['f0', 'f1'], audience: 'responsible' } }, now);
assert.deepEqual(responsible.rows.flatMap(row => row.members.map(user => user.id)), ['u0', 'u2'], 'role label collision never grants responsible preset');
assert.equal(previewFacultyTaskBatch(seed(), 'owner', { ...input, selector: { faculties: 'all', audience: 'responsible' } }, now).totalRecipients, 5);
assert.equal(previewFacultyTaskBatch(seed(), 'owner', { ...input, selector: { faculties: 'all', audience: 'roles', roleIds: ['sound'] } }, now).totalRecipients, 5);
assert.deepEqual(previewFacultyTaskBatch(seed(), 'owner', { ...input, selector: { faculties: ['f2'], audience: 'roles', roleIds: ['sound'] } }, now).rows[0].members.map(user => user.id), ['u5']);
const subset = previewFacultyTaskBatch(seed(), 'owner', { ...input, selector: { ...input.selector, userIds: ['u1'] } }, now);
assert.equal(subset.totalRecipients, 1);
const capacity = seed(); capacity.settings!.notificationDeliveries = Array.from({ length: FACULTY_TASK_NOTIFICATION_LIMIT }, (_, i) => ({ id: String(i), category: 'faculty_task' } as any));
const capacityBefore = structuredClone(capacity);
assert.throws(() => createFacultyTaskBatch(capacity, 'owner', 'capacity-batch', command, now), (error: unknown) => error instanceof FacultyTaskCommandError && error.status === 429); assert.deepEqual(capacity, capacityBefore);
const stale = seed(); state.settings!.databaseRevision = 12;
preserveFacultyRegistrationOnStaleSave(state, stale); preserveFacultyTaskWorkflowsOnStaleSave(state, stale);
assert.deepEqual(stale.settings!.facultyModule!.taskBatches, state.settings!.facultyModule!.taskBatches);
assert.deepEqual(stale.tasks, state.tasks); assert.deepEqual(stale.settings!.notificationDeliveries, state.settings!.notificationDeliveries);
console.log('MF06: five-faculty assignment, role union/responsible/subset, empty confirmation, CAS, receipts, capacity atomicity, storage links, privacy and final delivery policy passed.');
