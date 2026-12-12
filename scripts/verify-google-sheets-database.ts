import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  compareDatabaseStateCounts,
  decodeGoogleSheetsDatabaseSnapshot,
  encodeGoogleSheetsDatabaseSnapshot,
  exportReadyGoogleSheetsSnapshot,
  exportStateToGoogleSheetsDatabase,
  importStateFromGoogleSheetsDatabase,
} from '../src/googleSheetsDatabase.js';
import type { SimulationState } from '../src/types.js';
import { resetOperationalData, sanitizeSimulationState } from '../src/stateMaintenance.js';
import { prepareIdentityRestore } from '../src/identityRestore.js';
import { consumeTelegramInvite, issueTelegramInvite, TelegramIdentityError } from '../src/telegramIdentity.js';
import { createNotificationDelivery } from '../src/notificationDelivery.js';

const state: SimulationState = {
  users: [{ id: 'u1', username: 'nikita', realName: 'Никита 🚀', role: 'admin', avatarSeed: 'seed', avatarDataUrl: `data:image/webp;base64,${'a'.repeat(64)}` }],
  faculties: [{ id: 'f1', name: 'Организаторы' }],
  competencies: ['Продакшн', 'Дизайн'],
  facultyCompetencies: ['Продакшн'],
  availabilities: { u1: { userId: 'u1', weekStart: '2026-08-03', updatedAt: '2026-08-05T00:00:00.000Z', slots: { 0: [9, 10] }, hardUnavailableDays: [], outWeekIndexes: [1] } },
  meetings: [{ id: 'm1', title: 'Монтаж сцены', kind: 'setup', eventId: 'e1', type: 'general', date: '2026-08-06', time: '12:00', duration: 1, hostId: 'u1', participants: 'all', attendeeIds: ['u1'], status: 'scheduled', googleCalendarEventId: 'megabot-calendar-event' }],
  events: [{ id: 'e1', name: 'Мегабатл', status: 'active', createdAt: '2026-08-05T00:00:00.000Z' }],
  tasks: [{ id: 't1', eventId: 'e1', title: 'Сцена', description: 'Очень длинное описание '.repeat(5_000), deadline: '2026-08-07', assignedTo: ['u1'], competency: 'Продакшн', competencies: ['Продакшн', 'Дизайн'], sow: '', tips: [], status: 'assigned', priority: 'critical', reminders: [{ id: 'r1', type: 'before_deadline', value: 2, unit: 'hours' }], assigneeNotes: { u1: { executor: 'В процессе' } }, completionComments: {} }],
  messages: { u1: [{ id: 'msg1', userId: 'u1', sender: 'bot', text: 'Готово ✅', timestamp: '2026-08-05T00:00:00.000Z' }] },
  settings: {
    availabilityWeekCount: 2,
    availabilityWeekNames: ['Подготовка', 'Финал'],
    availabilityWeekDescriptions: ['Собираем материалы', 'Проводим мероприятие'],
    databaseRevision: 7,
  },
};

(state.tasks[0] as typeof state.tasks[0] & { legacyField: string }).legacyField = 'must survive';
(state.users[0] as typeof state.users[0] & { obsoleteFlag: boolean }).obsoleteFlag = true;
const encoded = encodeGoogleSheetsDatabaseSnapshot(state, 127);
assert.ok(encoded.length > 1, 'large snapshots must be split into chunks');
const decoded = decodeGoogleSheetsDatabaseSnapshot(encoded.map(([chunk_index, data]) => ({ chunk_index, data })));
assert.deepEqual(decoded, state, 'snapshot roundtrip must preserve every field and Unicode character');
assert.equal(compareDatabaseStateCounts(state, decoded!).passed, true);
(decoded!.tasks[0] as any).assignedTo = 'u1';
const sanitized = sanitizeSimulationState(decoded!);
assert.equal('legacyField' in sanitized.tasks[0], false, 'obsolete task fields must be removed from active state');
assert.equal('obsoleteFlag' in sanitized.users[0], false, 'obsolete user fields must be removed from active state');
assert.equal(sanitized.meetings[0].googleCalendarEventId, 'megabot-calendar-event');
assert.equal(sanitized.meetings[0].kind, 'setup');
assert.equal(sanitized.meetings[0].eventId, 'e1');
const vibeState = sanitizeSimulationState({ ...state, meetings: [{ ...state.meetings[0], kind: 'vibe' }] });
assert.equal(vibeState.meetings[0].kind, 'vibe', 'informal meeting kind must survive sanitization and database snapshots');
const vibeSnapshot = encodeGoogleSheetsDatabaseSnapshot(vibeState);
assert.equal(decodeGoogleSheetsDatabaseSnapshot(vibeSnapshot.map(([chunk_index, data]) => ({ chunk_index, data })))?.meetings[0].kind, 'vibe');
assert.equal(sanitized.users[0].avatarDataUrl, state.users[0].avatarDataUrl, 'compressed avatar must survive maintenance');
assert.deepEqual(sanitized.tasks[0].competencies, ['Продакшн', 'Дизайн'], 'multiple executor blocks must survive maintenance');
assert.deepEqual(sanitized.tasks[0].assignedTo, ['u1'], 'legacy single-assignee tasks must migrate without breaking startup');
assert.deepEqual(sanitized.availabilities.u1.slots, {}, 'hours outside the configured availability window must be removed');
assert.deepEqual(sanitized.settings?.availabilityActiveDays, [0, 1, 2, 3, 4]);
assert.equal(sanitized.settings?.availabilityStartHour, 17);
assert.equal(sanitized.settings?.availabilityEndHour, 23);
assert.deepEqual(sanitized.settings?.availabilityWeekNames, ['Подготовка', 'Финал']);
assert.deepEqual(sanitized.settings?.availabilityWeekDescriptions, ['Собираем материалы', 'Проводим мероприятие']);
for (const role of ['', 'unknown', 'pending']) {
  const invalid = sanitizeSimulationState({ ...state, users: [{ ...state.users[0], role: role as any, registered: true }] });
  assert.equal(invalid.users[0].active, false, 'unknown role must stay quarantined');
  assert.equal(invalid.users[0].role, 'blocked');
  assert.equal(invalid.users[0].id, state.users[0].id, 'quarantine preserves historical identity');
  assert.equal(sanitizeSimulationState(invalid).users[0].active, false, 'repeat normalization must not reactivate');
}
const reset = resetOperationalData(decoded!);
assert.equal(reset.users.length, 1, 'production reset must preserve team members');
assert.equal(reset.users[0].joinedAt, '', 'production reset must clear test-era join timestamps');
assert.equal(reset.users[0].lastSeenAt, '', 'production reset must clear test-era activity timestamps');
assert.deepEqual({ tasks: reset.tasks, meetings: reset.meetings, events: reset.events, availabilities: reset.availabilities, messages: reset.messages }, {
  tasks: [], meetings: [], events: [], availabilities: {}, messages: {},
});
console.log('Google Sheets database verification passed: exact snapshots, schema cleanup, and safe operational reset.');

const config = { spreadsheetId: 'synthetic', credentialsFile: 'unused', enabled: true };
const large = structuredClone(state);
large.tasks[0].description = 'Short';
large.settings!.telegramInbox = Array.from({length:47}, (_, updateId) => ({updateId, chatKey:'test', payload:{text:'Ю🚀'.repeat(1000)},status:'completed' as const,receivedAt:'2030-01-01',availableAt:'2030-01-01',updatedAt:'2030-01-01',attempts:1}));
const calls: string[] = [];
let written: {range:string;values:unknown[][]}[] = [];
let includeSnapshot = false;
const dependencies: NonNullable<Parameters<typeof exportStateToGoogleSheetsDatabase>[3]> = {
  initialize: async () => { calls.push('initialize'); return {spreadsheetId:config.spreadsheetId,sheets:[],created:false}; },
  request: async (_config, route, options) => {
    calls.push(route);
    if (route === '?fields=sheets.properties(title)') return { sheets: written.map(item => ({ properties: { title: item.range.match(/^'([^']+)'/)![1] } })) };
    if (route === '/values:batchUpdate') written = JSON.parse(String(options!.body)).data;
    if (route.startsWith('/values:batchGet')) return {valueRanges: new URLSearchParams(route.split('?')[1]).getAll('ranges').map(range => {
      const title = range.match(/^'([^']+)'/)![1];
      const data = written.find(item => item.range.startsWith(`'${title}'!`));
      const headers = title === 'settings' ? ['key', 'value_json', 'chunk_index']
        : title === 'users' ? ['id', 'telegram_id', 'username', 'real_name', 'role', 'registered', 'birthday', 'competencies_json', 'primary_competency', 'faculty_id', 'joined_at', 'last_seen_at', 'avatar_seed', 'active', 'deactivated_at', 'deactivated_by', 'telegram_invite_hash', 'telegram_invite_expires_at', 'telegram_invite_version']
        : title === 'meta' ? null : [];
      return {range,values:title === 'snapshot' ? (includeSnapshot ? [['chunk_index','data'],...(data?.values || [])] : [])
        : headers === null ? data!.values : [headers,...(data?.values || [])]};
    })};
    return {};
  },
};
await exportStateToGoogleSheetsDatabase(config, large, 'test', dependencies);
const chunks = written.find(item => item.range === "'settings'!A2")!.values.filter(row => row[0] === 'settings');
assert.ok(chunks.length > 2);
assert.ok(chunks.every(row => String(row[1]).length <= 30_000 && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(String(row[1]))), 'chunks must not split Unicode surrogate pairs');
assert.ok(written.every(item => item.values.every(row => row.every(cell => typeof cell !== 'string' || cell.length <= 50_000))));
assert.deepEqual(JSON.parse(chunks.map(row => row[1]).join('')), large.settings);
// Domain fallback, not just the already-chunked snapshot, must restore the queue.
assert.deepEqual((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!.settings, large.settings);
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies, true), /Incomplete Google Sheets snapshot/);
const strictState = { ...large, settings: { ...large.settings, databaseRevision: 17 } };
await exportStateToGoogleSheetsDatabase(config, strictState, 'strict-test', dependencies);
includeSnapshot = true;
assert.deepEqual((await importStateFromGoogleSheetsDatabase(config, dependencies, true)).state, JSON.parse(JSON.stringify(strictState)));
const ready = await exportReadyGoogleSheetsSnapshot(config, dependencies);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
assert.equal(ready.snapshot, JSON.stringify(strictState, null, 2));
assert.deepEqual(ready.report, {
  format: 'megabot-ready-snapshot-v1', passed: true, readySnapshot: true, revision: 17,
  digest: sha(JSON.stringify(strictState)), fileChecksum: sha(ready.snapshot),
});
let readyReads = 0;
await assert.rejects(exportReadyGoogleSheetsSnapshot(config, {
  request: async (...args) => {
    const result = await dependencies.request!(...args);
    if (args[1].startsWith('/values:batchGet') && ++readyReads === 2) {
      const ranges = result as { valueRanges: { range: string; values: unknown[][] }[] };
      const snapshot = ranges.valueRanges.find(row => row.range.startsWith("'snapshot'!"))!;
      const changed = { ...strictState, users: strictState.users.map(user => ({ ...user, realName: 'Changed' })) };
      snapshot.values = [['chunk_index', 'data'], ...encodeGoogleSheetsDatabaseSnapshot(changed)];
    }
    return result;
  },
}), /snapshot changed during export/);
const strictMeta = written.find(item => item.range.startsWith("'meta'!"))!;
strictMeta.values.find(row => row[0] === 'revision')![1] = 18;
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies, true), /snapshot revision mismatch/);
includeSnapshot = false;
await exportStateToGoogleSheetsDatabase(config, large, 'test', dependencies);
written.find(item => item.range === "'settings'!A2")!.values = [['settings',JSON.stringify(state.settings)]];
written.find(item => item.range.startsWith("'meta'!"))!.values.find(row => row[0] === 'schema_version')![1] = 11;
assert.deepEqual((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!.settings, state.settings);
const quarantined = sanitizeSimulationState({ ...state, users: [{ ...state.users[0], role: 'unknown' as any, registered: true, facultyId: 'fac_a' }] });
quarantined.tasks[0].description = 'Short';
await exportStateToGoogleSheetsDatabase(config, quarantined, 'quarantine-test', dependencies);
const fallback = (await importStateFromGoogleSheetsDatabase(config, dependencies)).state!;
assert.equal(fallback.users[0].role, 'blocked', 'quarantine must survive domain rows without snapshot');
assert.equal(sanitizeSimulationState(fallback).users[0].active, false, 'fallback import must never reactivate invalid roles');
const deactivated = structuredClone(quarantined);
deactivated.users[0] = { ...state.users[0], registered: true, active: false, deactivatedAt: '2026-10-21T12:00:00.000Z', deactivatedBy: 'u_admin' };
await exportStateToGoogleSheetsDatabase(config, deactivated, 'deactivation-test', dependencies);
const restoredDeactivated = sanitizeSimulationState((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!);
assert.equal(restoredDeactivated.users[0].active, false, 'domain fallback must preserve ordinary user deactivation');
assert.equal(restoredDeactivated.users[0].deactivatedAt, deactivated.users[0].deactivatedAt);
assert.equal(restoredDeactivated.users[0].deactivatedBy, deactivated.users[0].deactivatedBy);
for (const length of [50_001, 120_000]) {
  const invalid = structuredClone(large);
  invalid.tasks[0].description = 'x'.repeat(length);
  calls.length = 0;
  await assert.rejects(exportStateToGoogleSheetsDatabase(config, invalid, 'test', dependencies), /tasks!F2/);
  assert.deepEqual(calls, [], 'oversized cells must fail before initialization, writing meta, or clearing data');
}
large.tasks[0].description = 'x'.repeat(50_000);
await exportStateToGoogleSheetsDatabase(config, large, 'test', dependencies);
console.log('Oversized settings verification passed: chunked Unicode queue, legacy/fallback read, 50000 boundary, and zero remote mutations on invalid payload.');

// Offline restore preparation must survive the actual schema13 domain reader, not just JSON cloning.
const restoreTime = new Date('2026-10-23T12:00:00.000Z');
const restoreBackup = sanitizeSimulationState({ ...state, users: [
  { ...state.users[0], registered: true, telegramId: '100' },
  { id: 'invited', username: '@invited', realName: 'Invited', role: 'organizer', avatarSeed: 'i', registered: false },
  { id: 'faculty', username: '@faculty', realName: 'Faculty', role: 'faculty_helper', avatarSeed: 'f', registered: true, telegramId: '400', facultyId: 'f1', competencies: ['Архивная роль'], primaryCompetency: 'Архивная роль' },
], settings: { ...state.settings, facultyModule: { version: 1, roleCatalog: [{ id: 'r_archived', label: 'Архивная роль', active: false, version: 2 }], applications: [], accessByUser: {
  faculty: { userId: 'faculty', facultyId: 'f1', roleIds: ['r_archived'], primaryRoleId: 'r_archived', status: 'approved', source: 'admin', version: 3, decidedBy: 'u1', decidedAt: restoreTime.toISOString() },
} } } });
restoreBackup.tasks[0].description = 'Short';
const oldInvite = issueTelegramInvite(restoreBackup, 'u1', 'invited', 0, restoreTime);
const uncertainDelivery = createNotificationDelivery({ category: 'faculty_registration_decision', chatId: '400', text: 'Synthetic decision' }, restoreTime);
uncertainDelivery.status = 'unknown';
restoreBackup.settings!.notificationDeliveries = [uncertainDelivery];
const preparedRestore = prepareIdentityRestore(restoreBackup);
await exportStateToGoogleSheetsDatabase(config, preparedRestore.state, 'synthetic_restore_prepared', dependencies);
const preparedImport = (await importStateFromGoogleSheetsDatabase(config, dependencies)).state!;
assert.deepEqual(preparedImport.settings!.facultyModule, preparedRestore.state.settings!.facultyModule);
assert.equal(preparedImport.users.find(user => user.id === 'invited')!.telegramInviteVersion, 2);
assert.equal(preparedImport.users.find(user => user.id === 'invited')!.telegramInviteHash, undefined);
assert.equal(preparedImport.users.find(user => user.id === 'faculty')!.telegramId, '400');
assert.equal(preparedImport.users.find(user => user.id === 'faculty')!.primaryCompetency, 'Архивная роль');
assert.equal(preparedImport.settings!.notificationDeliveries![0].status, 'unknown', 'reader must not turn an uncertain delivery into a retry');
const beforeRejectedRestoreInvite = structuredClone(preparedImport);
assert.throws(() => consumeTelegramInvite(preparedImport, oldInvite.token, '500', 'invited', restoreTime),
  (error) => error instanceof TelegramIdentityError && error.status === 403);
assert.deepEqual(preparedImport, beforeRejectedRestoreInvite);
const restoreChunks = encodeGoogleSheetsDatabaseSnapshot(preparedRestore.state);
assert.deepEqual(decodeGoogleSheetsDatabaseSnapshot(restoreChunks.map(([chunk_index, data]) => ({ chunk_index, data }))), JSON.parse(JSON.stringify(preparedRestore.state)), 'snapshot preserves JSON-representable prepared data; undefined optional fields are absent');
assert.deepEqual(preparedRestore.sessions, { version: 1, sessions: [] });
console.log('Prepared restore reader rehearsal passed: schema13 domain/snapshot, revoked invite, stable archived access, preserved binding and unknown delivery.');
