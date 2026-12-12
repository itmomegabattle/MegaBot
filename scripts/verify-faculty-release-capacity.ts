import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyFacultyCommand } from '../src/facultyRegistration.js';
import { processFacultyRegistrationUpdate } from '../src/facultyRegistrationBot.js';
import { previewFacultyTaskBatch, createFacultyTaskBatch } from '../src/facultyTaskBatches.js';
import { applyFacultyTaskCommand, FacultyTaskCommandError } from '../src/facultyTaskWorkflow.js';
import { FACULTY_TASK_NOTIFICATION_LIMIT, facultyTaskNotificationCapacity } from '../src/facultyTaskNotifications.js';
import { createNotificationDelivery } from '../src/notificationDelivery.js';
import { writeDatabaseRecoveryRecord, readLatestDatabaseRecoveryRecord } from '../src/databaseRecoveryJournal.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { encodeGoogleSheetsDatabaseSnapshot, decodeGoogleSheetsDatabaseSnapshot } from '../src/googleSheetsDatabase.js';
import type { SimulationState } from '../src/types.js';
import { userScope } from '../src/userAccess.js';

try {
// Explicit rehearsal envelope, not an inferred owner traffic forecast or a throughput benchmark.
const started = performance.now(), at = new Date('2026-10-28T12:00:00.000Z');
const pilot = process.argv.includes('--pilot');
const participants = pilot ? 80 : 100, targetBatches = pilot ? 60 : 6;
let completedBatches = 0;
let blockedAt: { batch: number; action: string } | undefined;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
let state: SimulationState = { users: [
  { id: 'admin', telegramId: '100', role: 'admin', registered: true, realName: 'Admin', avatarSeed: 'a', username: '@a' },
  { id: 'owner', telegramId: '200', role: 'organizer', registered: true, realName: 'Owner', avatarSeed: 'o', username: '@o' },
], faculties: Array.from({ length: 5 }, (_, i) => ({ id: 'f' + i, name: 'Факультет ' + i })), facultyCompetencies: ['Звукарь', 'Экранщик'], tasks: [], meetings: [], messages: {}, availabilities: {}, settings: {} };
const sourceIndex = process.argv.indexOf('--source');
const sourcePath = sourceIndex < 0 ? undefined : path.resolve(process.argv[sourceIndex + 1]);
const sourceBytes = sourcePath ? fs.readFileSync(sourcePath) : undefined;
let baseline: SimulationState | undefined;
if (sourceBytes) {
  const envelope = JSON.parse(sourceBytes.toString());
  assert.equal(envelope.format, 1); assert.equal(envelope.checksum, digest(envelope.state));
  baseline = sanitizeSimulationState(envelope.state);
  assert.equal(baseline.faculties.length, 5);
  assert.equal(baseline.settings.facultyModule, undefined, 'merged rehearsal currently requires an uninitialized faculty module');
  assert.ok(!baseline.users.some(user => ['admin', 'owner'].includes(user.id) || ['100', '200'].includes(String(user.telegramId))));
  state = structuredClone(baseline);
  state.users.push(...[
    { id: 'admin', telegramId: '100', role: 'admin', registered: true, realName: 'Admin', avatarSeed: 'a', username: '@a' },
    { id: 'owner', telegramId: '200', role: 'organizer', registered: true, realName: 'Owner', avatarSeed: 'o', username: '@o' },
  ] as SimulationState['users']);
  state.facultyCompetencies = [...new Set([...(state.facultyCompetencies || []), 'Звукарь', 'Экранщик'])];
}
const baselineDeliveries = new Set((baseline?.settings.notificationDeliveries || []).map(item => item.id));
const baselineReceipts = new Set((baseline?.settings.idempotencyRecords || []).map(item => JSON.stringify([item.actorId, item.key])));
const baselineCategories = (category: string) => (baseline?.settings.notificationDeliveries || []).filter(item => item.category === category).length;
const reviewRecipients = state.users.filter(user => user.role === 'admin' && userScope(user) === 'core').length + 1;
applyFacultyCommand(state, { kind: 'member', userId: 'admin' }, 'capacity-initialize', { type: 'catalog.initialize' }, at);
let sequence = 1000;
const clock = () => new Date(at.getTime() + sequence * 1000);
function input(telegramId: number, text: string, callback = false) {
  sequence++;
  // Simulate successful completion only; sent records still occupy every capacity slot.
  for (const delivery of state.settings!.notificationDeliveries || []) if (!baselineDeliveries.has(delivery.id)) delivery.status = 'sent';
  const from = { id: telegramId, username: 'capacity' + telegramId };
  assert.equal(processFacultyRegistrationUpdate(state, { update_id: sequence, ...(callback
    ? { callback_query: { id: 'cb' + sequence, data: text, from, message: { chat: { id: telegramId, type: 'private' } } } }
    : { message: { text, from, chat: { id: telegramId, type: 'private' } } }) }, clock()), true);
}
function press(telegramId: number, label: string) {
  const rows = state.settings!.notificationDeliveries!.at(-1)!.replyMarkup!.inline_keyboard as { text: string; callback_data: string }[][];
  const button = rows.flat().find(button => button.text === label); assert.ok(button);
  input(telegramId, button.callback_data, true);
}
for (let i = 0; i < participants; i++) {
  const telegramId = 3000 + i;
  assert.ok(!baseline?.users.some(user => String(user.telegramId) === String(telegramId)), 'synthetic identity must not collide with source');
  input(telegramId, '/start'); press(telegramId, 'Присоединиться от факультета'); input(telegramId, 'Тестовый Участник');
  press(telegramId, state.faculties[i % 5].name); press(telegramId, 'Звукарь'); press(telegramId, 'Отправить заявку');
  const application = state.settings!.facultyModule!.applications.find(item => item.telegramId === String(telegramId))!;
  const additional = state.settings!.facultyModule!.roleCatalog.find(role => role.label === 'Экранщик')!.id;
  applyFacultyCommand(state, { kind: 'member', userId: 'admin' }, 'capacity-approve-' + i, { type: 'application.decision', applicationId: application.id, expectedVersion: application.version, decision: 'approve', additionalRoleIds: [additional] }, clock());
  if (pilot && (i + 1) % 20 === 0) console.error(`Pilot registration: ${i + 1}/${participants} participants`);
}
assert.equal(state.users.length, (baseline?.users.length || 0) + participants + 2); assert.equal(Object.keys(state.settings!.facultyModule!.accessByUser).length, participants);
const count = (category: string) => state.settings!.notificationDeliveries!.filter(item => item.category === category).length;
assert.equal(count('faculty_registration'), baselineCategories('faculty_registration') + participants * 6); assert.equal(count('faculty_registration_decision'), baselineCategories('faculty_registration_decision') + participants);
const batchInput = { selector: { faculties: 'all' as const, audience: 'roles' as const, roleIds: state.settings!.facultyModule!.roleCatalog.map(role => role.id) }, task: { title: 'Проверка ёмкости', deadline: '2030-12-31' } };
let firstCreateInput: (typeof batchInput & { expectedFingerprint: string }) | undefined;
const commandTimes: number[] = [];
for (let batch = 0; batch < targetBatches; batch++) {
  let action = 'create', before = digest(state);
  try {
    const preview = previewFacultyTaskBatch(state, 'owner', batchInput, clock()); assert.equal(preview.totalRecipients, participants, 'union deduplicates members in two selected roles');
    const createInput = { ...batchInput, expectedFingerprint: preview.fingerprint };
    firstCreateInput ||= structuredClone(createInput);
    const created = createFacultyTaskBatch(state, 'owner', 'capacity-batch-' + batch, createInput, clock());
    for (const row of created.result.rows) {
      const taskId = row.taskId!, performer = state.tasks.find(task => task.id === taskId)!.assignedTo![0];
      for (const type of [...(pilot ? ['deadline' as const] : []), 'start', 'submit', 'return', 'submit', 'accept'] as const) {
        const task = state.tasks.find(task => task.id === taskId)!;
        action = type; before = digest(state);
        const commandStarted = performance.now();
        applyFacultyTaskCommand(state, type === 'return' || type === 'accept' || type === 'deadline' ? 'owner' : performer, `capacity-${batch}-${created.result.rows.indexOf(row)}-${task.version}`, {
          type, taskId, expectedVersion: task.version!, ...(type === 'submit' ? { text: 'Тестовый результат', link: 'https://example.com/result' } : {}),
          ...(type === 'deadline' ? { deadline: '2031-01-01' } : {}),
          ...(type === 'return' || type === 'accept' ? { expectedSubmissionVersion: task.facultyWorkflow!.submission!.version } : {}), ...(type === 'return' ? { reason: 'Дополнить' } : {}),
        } as any, clock());
        commandTimes.push(performance.now() - commandStarted);
      }
    }
    assert.equal(count('faculty_task'), baselineCategories('faculty_task') + (batch + 1) * (participants * (pilot ? 4 : 3) + 10 * reviewRecipients));
    completedBatches++;
    if (pilot && completedBatches % 10 === 0) console.error(`Pilot progress: ${completedBatches}/${targetBatches} batches; ${count('faculty_task')} retained notices`);
  } catch (error) {
    if (!pilot || !(error instanceof FacultyTaskCommandError) || error.status !== 429) throw error;
    assert.equal(digest(state), before, 'failed pilot command must not publish partial state');
    blockedAt = { batch: batch + 1, action }; break;
  }
}
assert.equal(completedBatches, targetBatches, 'the approved pilot envelope must fit; a reported429 is a failed acceptance');
// Capacity remains bounded even when records are all terminal; no history eviction.
const boundary = structuredClone(state);
const occupied = count('faculty_task');
for (let index = occupied; index < FACULTY_TASK_NOTIFICATION_LIMIT; index++) {
  const delivery = createNotificationDelivery({ category: 'faculty_task', dedupeKey: `capacity-boundary-${index}`, chatId: '3000', text: 'Synthetic retained history' }, clock());
  delivery.status = (['sent', 'failed', 'unknown', 'cancelled', 'expired'] as const)[index % 5];
  boundary.settings!.notificationDeliveries!.push(delivery);
}
const boundaryDigest = digest(boundary), next = previewFacultyTaskBatch(boundary, 'owner', batchInput, clock());
assert.throws(() => createFacultyTaskBatch(boundary, 'owner', 'capacity-overflow', { ...batchInput, expectedFingerprint: next.fingerprint }, clock()), (error: unknown) => error instanceof FacultyTaskCommandError && error.status === 429);
assert.equal(digest(boundary), boundaryDigest, 'full capacity must retain all Tasks, immutable batches, receipts and every terminal record');
assert.equal(facultyTaskNotificationCapacity(boundary).warning, true);
assert.equal(facultyTaskNotificationCapacity(boundary).remaining, 0);
assert.equal(createFacultyTaskBatch(boundary, 'owner', 'capacity-batch-0', firstCreateInput!, clock()).replayed, true, 'full queue must allow exact durable receipt replay');
assert.equal(digest(boundary), boundaryDigest, 'replay must not append another batch or notice');
const warningState = { ...state, settings: { ...state.settings, notificationDeliveries: boundary.settings!.notificationDeliveries!.filter(item => item.category === 'faculty_task').slice(0, FACULTY_TASK_NOTIFICATION_LIMIT * .75 - 1) } };
assert.equal(facultyTaskNotificationCapacity(warningState).warning, false);
warningState.settings.notificationDeliveries.push(boundary.settings!.notificationDeliveries!.find(item => item.category === 'faculty_task')!);
assert.equal(facultyTaskNotificationCapacity(warningState).warning, true);
const clean = sanitizeSimulationState(state), snapshot = encodeGoogleSheetsDatabaseSnapshot(clean);
if (baseline) {
  assert.equal(digest(clean.users.filter(user => baseline!.users.some(item => item.id === user.id))), digest(baseline.users), 'source users must remain unchanged');
  assert.equal(digest(clean.tasks.filter(task => baseline!.tasks.some(item => item.id === task.id))), digest(baseline.tasks), 'source Tasks must remain unchanged');
  assert.equal(digest(clean.settings.notificationDeliveries!.filter(item => baselineDeliveries.has(item.id))), digest(baseline.settings.notificationDeliveries), 'source sent/unknown/failed and dedupe must remain unchanged');
  assert.equal(digest(clean.settings.idempotencyRecords!.filter(item => baselineReceipts.has(JSON.stringify([item.actorId, item.key])))), digest(baseline.settings.idempotencyRecords), 'source receipts must remain unchanged');
  for (const field of ['availabilities', 'meetings', 'messages'] as const) assert.equal(digest(clean[field]), digest(baseline[field]), `source ${field} must remain unchanged`);
  assert.equal(digest(clean.settings.telegramInbox), digest(baseline.settings.telegramInbox), 'source inbox must remain unchanged');
  assert.equal(createHash('sha256').update(fs.readFileSync(sourcePath!)).digest('hex'), createHash('sha256').update(sourceBytes!).digest('hex'), 'source changed');
}
assert.equal(digest(decodeGoogleSheetsDatabaseSnapshot(snapshot.map(([chunk_index, data]) => ({ chunk_index, data })))), digest(clean), 'serialized snapshot must preserve the full state; absent optional undefined keys are not data loss');
const rollbackIndex = process.argv.indexOf('--rollback-reader');
if (rollbackIndex >= 0) {
  const reader = createRequire(import.meta.url)(path.resolve(process.argv[rollbackIndex + 1]));
  const previous = reader.sanitizeSimulationState(structuredClone(clean));
  for (const field of ['users', 'tasks', 'meetings', 'messages', 'availabilities'] as const)
    assert.equal(digest(previous[field]), digest(clean[field]), `previous production reader must preserve merged ${field}`);
  for (const field of ['notificationDeliveries', 'idempotencyRecords', 'telegramInbox', 'facultyModule'] as const)
    assert.equal(digest(previous.settings[field]), digest(clean.settings[field]), `previous production reader must preserve merged ${field}`);
  assert.equal(digest(reader.decodeGoogleSheetsDatabaseSnapshot(snapshot.map(([chunk_index, data]) => ({ chunk_index, data })))), digest(clean));
}
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'megabot-pilot-journal-'));
let journalMs = 0;
try {
  const journalStarted = performance.now();
  writeDatabaseRecoveryRecord(temporary, clean);
  assert.equal(digest(readLatestDatabaseRecoveryRecord(temporary)?.state), digest(clean), 'actual fsync journal/readback preserves the full monthly state');
  journalMs = Math.round(performance.now() - journalStarted);
} finally {
  assert.equal(path.dirname(fs.realpathSync(temporary)), fs.realpathSync(os.tmpdir()));
  fs.rmSync(temporary, { recursive: true });
}
commandTimes.sort((a, b) => a - b);
const report = { scope: pilot ? 'owner pilot forecast: 80 participants, up to 2 full-audience assignments/day over30days; synthetic domain, not delivery throughput' : 'synthetic envelope only; owner forecast/native/production not approved', participants, faculties: 5, selectedRolesPerMember: 2, batches: completedBatches, targetBatches, sustainableForTarget: completedBatches === targetBatches, blockedAt, tasks: state.tasks.length,
  mergedSource: baseline ? { revision: baseline.settings.databaseRevision, users: baseline.users.length, tasks: baseline.tasks.length, stateBytes: Buffer.byteLength(JSON.stringify(baseline)), originalDataPreserved: true, sourceFileUnchanged: true, scope: 'protected local copy only; not a production writer or Linux whole-VM benchmark' } : undefined,
  previousProductionReaderMergedStateAccepted: rollbackIndex >= 0,
  registrationReplies: count('faculty_registration'), decisions: count('faculty_registration_decision'), taskIntents: count('faculty_task'), receipts: state.settings!.idempotencyRecords!.length,
  taskIntentLimit: FACULTY_TASK_NOTIFICATION_LIMIT, deadlineChangePerTask: pilot,
  commandLatencyMs: { p95: Math.round(commandTimes[Math.floor(commandTimes.length * .95)]), max: Math.round(commandTimes.at(-1)!) }, journalWriteReadMs: journalMs,
  remaining: { registrationReplies: 2000 - count('faculty_registration'), decisions: 2000 - count('faculty_registration_decision'), taskIntents: FACULTY_TASK_NOTIFICATION_LIMIT - count('faculty_task'), receipts: 5000 - state.settings!.idempotencyRecords!.length },
  stateBytes: Buffer.byteLength(JSON.stringify(clean)), snapshotChunks: snapshot.length, maxCellUnits: Math.max(...snapshot.map(row => String(row[1]).length)), elapsedMs: Math.round(performance.now() - started),
  overflow: 'at exact retained-record limit new batch rejected429 with whole-state unchanged; sent/failed/unknown/cancelled/expired retained; no automatic retention', networkSends: 0 };
console.log(JSON.stringify(report, null, 2));

} catch (error) {
  if (!process.argv.includes('--source')) throw error;
  console.error('Offline merged-capacity check failed; private input and error details are suppressed.');
  process.exitCode = 1;
}
