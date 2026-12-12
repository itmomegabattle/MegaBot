import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyFacultyTaskCommand, applyFacultyTaskComment, facultyTaskWorkflowView } from '../src/facultyTaskWorkflow.js';
import { StorageFormatError } from '../src/facultyModule.js';
import { resetOperationalData, sanitizeSimulationState } from '../src/stateMaintenance.js';
import { TaskCommandError } from '../src/taskCommands.js';
import { prepareIdentityRestore } from '../src/identityRestore.js';
import { writeDatabaseRecoveryRecord, readLatestDatabaseRecoveryRecord } from '../src/databaseRecoveryJournal.js';
import { encodeGoogleSheetsDatabaseSnapshot, decodeGoogleSheetsDatabaseSnapshot, exportStateToGoogleSheetsDatabase, importStateFromGoogleSheetsDatabase } from '../src/googleSheetsDatabase.js';
import type { SimulationState } from '../src/types.js';
import { previewFacultyTaskBatch, createFacultyTaskBatch } from '../src/facultyTaskBatches.js';
const state: SimulationState = { users: [
  { id: 'member', telegramId: '960001', role: 'faculty_helper', facultyId: 'f', realName: 'Member', username: '@member', avatarSeed: 'm', registered: true },
  { id: 'owner', telegramId: '960002', role: 'organizer', realName: 'Owner', username: '@owner', avatarSeed: 'o', registered: true },
], faculties: [{ id: 'f', name: 'Факультет' }], meetings: [], messages: {}, availabilities: {}, settings: { databaseRevision: 50 },
tasks: [{ id: 't', version: 1, title: 'Task', description: '', deadline: '31.12.30', facultyId: 'f', assignedTo: ['member'], creatorId: 'owner', sow: '', tips: [], status: 'waiting', priority: 'normal', facultyWorkflow: { schema: 1, phase: 'new', history: [] } }] };
const at = new Date('2026-10-25T12:00:00.000Z');
applyFacultyTaskCommand(state, 'member', 'start-storage', { type: 'start', taskId: 't', expectedVersion: 1 }, at);
applyFacultyTaskCommand(state, 'owner', 'deadline-storage', { type: 'deadline', taskId: 't', expectedVersion: 2, deadline: '2030-12-30' }, at);
for (let revision = 1; revision <= 6; revision++) {
  applyFacultyTaskCommand(state, 'member', `submit-storage-${revision}`, { type: 'submit', taskId: 't', expectedVersion: state.tasks[0].version!, text: '完成🚀'.repeat(900), link: 'https://example.com/result' }, at);
  applyFacultyTaskCommand(state, 'owner', `review-storage-${revision}`, { type: revision === 6 ? 'accept' : 'return', taskId: 't', expectedVersion: state.tasks[0].version!, expectedSubmissionVersion: revision, ...(revision === 6 ? {} : { reason: 'Дополнить результат' }) } as any, at);
}
applyFacultyTaskComment(state, 'member', 'storage-comment', { taskId: 't', expectedVersion: state.tasks[0].version!, text: 'Личный вопрос исполнителя' }, false, at);
applyFacultyTaskComment(state, 'owner', 'storage-comment-reply', { taskId: 't', expectedVersion: state.tasks[0].version!, participantId: 'member', text: 'Личный ответ автора' }, true, at);
state.tasks[0].facultyWorkflow!.drafts = {
  member: { version: 2, context: { nonce: 'a'.repeat(32), actorId: 'member', telegramId: '960001', actorRevision: 0, accessVersion: 0,
    taskId: 't', expectedVersion: 2, action: 'submit', expiresAt: '2026-10-25T12:15:00.000Z' }, updatedAt: at.toISOString(), text: 'Незавершённый результат 🚀', link: 'https://example.com/draft' },
  owner: { version: 1, context: { nonce: 'b'.repeat(32), actorId: 'owner', telegramId: '960002', actorRevision: 0, accessVersion: 0,
    taskId: 't', expectedVersion: 3, expectedSubmissionVersion: 1, action: 'return', expiresAt: '2026-10-25T12:15:00.000Z' }, updatedAt: at.toISOString(), reason: 'Незавершённая причина' },
};
state.settings!.facultyModule = { version: 1, roleCatalog: [{ id: 'design', label: 'Дизайн', active: true, version: 1 }], applications: [],
  accessByUser: { member: { userId: 'member', facultyId: 'f', roleIds: ['design'], primaryRoleId: 'design', status: 'approved', source: 'admin', version: 1, decidedBy: 'owner', decidedAt: at.toISOString() } } };
const batchInput = { selector: { faculties: 'all' as const, audience: 'all' as const }, task: { title: 'Batch storage', deadline: '2030-12-31' } };
createFacultyTaskBatch(state, 'owner', 'storage-batch-create', { ...batchInput, expectedFingerprint: previewFacultyTaskBatch(state, 'owner', batchInput, at).fingerprint }, at);
applyFacultyTaskCommand(state, 'owner', 'batch-deadline-storage', { type: 'deadline', taskId: state.tasks.at(-1)!.id, expectedVersion: 1, deadline: '2031-01-01' }, at);
Object.assign(state.settings.notificationDeliveries![0], { telegramDeletedAt: at.toISOString(), telegramDeleteRetryAt: at.toISOString(), telegramDeleteAbandonedAt: at.toISOString(), telegramDeleteErrorCode: 'window_closed' });
const sourceBefore = structuredClone(state);
const clean = sanitizeSimulationState(state);
assert.equal(clean.settings.notificationDeliveries!.length, 14, 'six submit/review cycles, batch assignment and current deadline intent must persist');
const intentKeys = state.settings.notificationDeliveries!.map(item => item.dedupeKey);
const assertIntents = (copy: SimulationState) => {
  assert.deepEqual(copy.settings.notificationDeliveries!.map(item => item.dedupeKey), intentKeys);
  for (const field of ['telegramDeletedAt', 'telegramDeleteRetryAt', 'telegramDeleteAbandonedAt', 'telegramDeleteErrorCode'] as const)
    assert.equal(copy.settings.notificationDeliveries![0][field], state.settings.notificationDeliveries![0][field]);
};
assertIntents(clean);
assert.doesNotMatch(JSON.stringify(facultyTaskWorkflowView(clean, 'member', 't')), /Незавершённый|Незавершённая|"drafts":|"nonce":/);
const beforeReset = structuredClone(clean);
assert.throws(() => resetOperationalData(clean), (error: unknown) => error instanceof TaskCommandError && error.code === 'review_required');
assert.deepEqual(clean, beforeReset, 'operational reset must reject before discarding review history or changing state');
assert.deepEqual(clean.tasks[0].facultyWorkflow, state.tasks[0].facultyWorkflow);
assert.deepEqual(prepareIdentityRestore(clean).state.tasks[0].facultyWorkflow, state.tasks[0].facultyWorkflow);
const encoded = encodeGoogleSheetsDatabaseSnapshot(clean);
assert.deepEqual(decodeGoogleSheetsDatabaseSnapshot(encoded.map(([chunk_index, data]) => ({ chunk_index, data })))!.tasks[0].facultyWorkflow, state.tasks[0].facultyWorkflow);
assertIntents(decodeGoogleSheetsDatabaseSnapshot(encoded.map(([chunk_index, data]) => ({ chunk_index, data })))!);
const invalid = structuredClone(clean); (invalid.tasks[0].facultyWorkflow as any).schema = 2;
assert.throws(() => sanitizeSimulationState(invalid), StorageFormatError);
assert.throws(() => prepareIdentityRestore(invalid), StorageFormatError);
assert.throws(() => encodeGoogleSheetsDatabaseSnapshot(invalid), StorageFormatError);
const invalidRaw = [{ chunk_index: 0, data: Buffer.from(JSON.stringify(invalid)).toString('base64') }];
assert.throws(() => decodeGoogleSheetsDatabaseSnapshot(invalidRaw), StorageFormatError);
for (const mutate of [
  (draft: any) => { draft.context.taskId = 'foreign'; },
  (draft: any) => { draft.context.actorId = 'foreign'; },
  (draft: any) => { draft.context.nonce = 'bad'; },
  (draft: any) => { draft.context.actorRevision = -1; },
  (draft: any) => { draft.reason = 'Wrong payload for submit'; },
  (draft: any) => { draft.link = 'javascript:alert(1)'; },
  (draft: any) => { draft.context.role = 'admin'; },
]) {
  const malformed = structuredClone(clean);
  mutate(malformed.tasks[0].facultyWorkflow!.drafts!.member);
  assert.throws(() => sanitizeSimulationState(malformed), StorageFormatError);
  assert.throws(() => encodeGoogleSheetsDatabaseSnapshot(malformed), StorageFormatError);
}
const ambiguous = structuredClone(clean); ambiguous.tasks.push({ ...ambiguous.tasks[0], facultyWorkflow: undefined });
assert.throws(() => sanitizeSimulationState(ambiguous), StorageFormatError);
assert.throws(() => encodeGoogleSheetsDatabaseSnapshot(ambiguous), StorageFormatError);

const config = { enabled: true, spreadsheetId: 'synthetic', credentialsFile: 'unused' };
const headers: Record<string, string[]> = {
  tasks: ['id', 'version', 'event_id', 'faculty_id', 'title', 'description', 'deadline', 'creator_id', 'competency', 'competencies_json', 'sow', 'status', 'priority', 'created_at', 'completed_at', 'time_spent_minutes', 'tips_json', 'cancelled_at', 'cancelled_by', 'assignment_mode', 'completed_by'],
  task_workflows: ['task_id', 'chunk_index', 'data_json'], task_assignees: ['task_id', 'user_id'], settings: ['key', 'value_json', 'chunk_index'], snapshot: ['chunk_index', 'data'],
  faculties: ['id', 'name'], users: ['id', 'telegram_id', 'username', 'real_name', 'role', 'registered', 'birthday', 'competencies_json', 'primary_competency', 'faculty_id', 'joined_at', 'last_seen_at', 'avatar_seed', 'active', 'deactivated_at', 'deactivated_by', 'telegram_invite_hash', 'telegram_invite_expires_at', 'telegram_invite_version'],
};
let written: Array<{ range: string; values: unknown[][] }> = [];
let readSnapshot = false;
const calls: string[] = [];
const dependencies: NonNullable<Parameters<typeof exportStateToGoogleSheetsDatabase>[3]> = {
  initialize: async () => { calls.push('initialize'); return { spreadsheetId: 'synthetic', sheets: [], created: false }; },
  request: async (_config, route, options) => {
    calls.push(route);
    if (route === '/values:batchUpdate') written = JSON.parse(String(options?.body)).data;
    if (route === '?fields=sheets.properties(title)') return { sheets: written.map(item => ({ properties: { title: item.range.match(/^'([^']+)'/)![1] } })) };
    if (route.startsWith('/values:batchGet')) return { valueRanges: new URLSearchParams(route.split('?')[1]).getAll('ranges').map(range => {
      const title = range.match(/^'([^']+)'/)![1];
      const values = structuredClone(written.find(item => item.range.startsWith(`'${title}'!`))?.values || []);
      return { range, values: title === 'snapshot' && !readSnapshot ? [] : title === 'meta' ? values : [headers[title] || [], ...values] };
    }) };
    return {};
  },
};
await exportStateToGoogleSheetsDatabase(config, clean, 'task-storage', dependencies);
let workflowRows = written.find(item => item.range === "'task_workflows'!A2")!;
assert.ok(workflowRows.values.length > 1, 'large workflow must be chunked, not placed in one oversized cell');
assert.ok(workflowRows.values.every(row => String(row[2]).length <= 30_000));
assert.ok(workflowRows.values.every(row => !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(String(row[2]))), 'chunks must not split surrogate pairs');
calls.length = 0;
const imported = (await importStateFromGoogleSheetsDatabase(config, dependencies)).state!;
assert.deepEqual(imported.settings!.facultyModule, clean.settings!.facultyModule);
assert.deepEqual(imported.tasks.map(task => task.facultyWorkflow), clean.tasks.map(task => task.facultyWorkflow));
assertIntents(imported);
assertIntents(sanitizeSimulationState(imported));
assert.deepEqual(imported.tasks[0].facultyWorkflow, clean.tasks[0].facultyWorkflow);
assert.deepEqual(sanitizeSimulationState(imported).tasks[0].facultyWorkflow, clean.tasks[0].facultyWorkflow);
assert.ok(calls.every(call => call === '?fields=sheets.properties(title)' || call.startsWith('/values:batchGet')), 'import must be read-only');
const original = structuredClone(written);
readSnapshot = true;
assert.deepEqual((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!.tasks[0].facultyWorkflow, clean.tasks[0].facultyWorkflow);
assertIntents((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!);
const downgraded = structuredClone(clean); delete downgraded.tasks[0].facultyWorkflow;
written.find(item => item.range === "'snapshot'!A2")!.values = encodeGoogleSheetsDatabaseSnapshot(downgraded);
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError, 'snapshot must match declared workflow checksum too');
written = structuredClone(original); readSnapshot = false;
workflowRows = written.find(item => item.range === "'task_workflows'!A2")!;
for (const damage of [
  () => { workflowRows.values.pop(); },
  () => { workflowRows.values.push(workflowRows.values[0]); },
  () => { workflowRows.values[0][1] = 5; },
  () => { workflowRows.values[0][0] = 'orphan'; },
  () => { workflowRows.values[0][2] = '{broken'; },
]) {
  workflowRows.values = structuredClone(original.find(item => item.range === "'task_workflows'!A2")!.values);
  damage();
  await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError);
}
written = structuredClone(original).filter(item => item.range !== "'task_workflows'!A2");
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError, 'missing entire workflow table must not downgrade reviewed tasks to legacy');
written = structuredClone(original);
written.find(item => item.range === "'tasks'!A2")!.values.push(structuredClone(written.find(item => item.range === "'tasks'!A2")!.values[0]));
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError, 'duplicate task rows must not make workflow ownership ambiguous');
written = structuredClone(original);
const rawTaskRows = written.find(item => item.range === "'tasks'!A2")!;
rawTaskRows.values[0][1] = 0;
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError, 'workflow task revision must not be silently normalized');
written = structuredClone(original);
written.find(item => item.range.startsWith("'meta'!"))!.values.find(row => row[0] === 'schema_version')![1] = 15;
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError);
calls.length = 0;
await assert.rejects(exportStateToGoogleSheetsDatabase(config, invalid, 'invalid', dependencies), StorageFormatError);
assert.deepEqual(calls, [], 'invalid data must fail before remote initialize/write');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'megabot-task-storage-'));
try {
  writeDatabaseRecoveryRecord(directory, clean);
  assert.deepEqual(readLatestDatabaseRecoveryRecord(directory)!.state.tasks[0].facultyWorkflow, clean.tasks[0].facultyWorkflow);
  assert.deepEqual(readLatestDatabaseRecoveryRecord(directory)!.state.settings!.facultyModule!.taskBatches, clean.settings!.facultyModule!.taskBatches);
  assert.throws(() => writeDatabaseRecoveryRecord(directory, invalid), StorageFormatError);
  const bad = structuredClone(invalid); bad.settings.databaseRevision = 51;
  const checksum = crypto.createHash('sha256').update(JSON.stringify(bad)).digest('hex');
  fs.writeFileSync(path.join(directory, `recovery-${String(51).padStart(16, '0')}-9999999999999-${checksum.slice(0, 12)}.json`), JSON.stringify({ format: 1, revision: 51, writtenAt: at.toISOString(), checksum, state: bad }));
  assert.throws(() => readLatestDatabaseRecoveryRecord(directory), StorageFormatError, 'unsupported newest complete record must not fall back to old data');
} finally {
  if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('megabot-task-storage-')) throw new Error('Unsafe test cleanup path');
  fs.rmSync(directory, { recursive: true, force: true });
}
assert.deepEqual(state, sourceBefore, 'reader tests must not mutate source state');
console.log('Faculty task storage passed: sanitizer, schema14 chunked domain reader, snapshots, offline restore preparation, recovery fail-closed, corruption and source immutability. Runtime adapters remain disabled.');
