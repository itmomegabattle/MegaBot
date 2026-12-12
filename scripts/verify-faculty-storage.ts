import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FACULTY_STORAGE_LIMITS, StorageFormatError, validateFacultyModule } from '../src/facultyModule.js';
import { readLatestDatabaseRecoveryRecord, writeDatabaseRecoveryRecord } from '../src/databaseRecoveryJournal.js';
import { decodeGoogleSheetsDatabaseSnapshot, encodeGoogleSheetsDatabaseSnapshot, exportStateToGoogleSheetsDatabase, importStateFromGoogleSheetsDatabase } from '../src/googleSheetsDatabase.js';
import { resetOperationalData, sanitizeSimulationState } from '../src/stateMaintenance.js';
import type { FacultyModule, SimulationState } from '../src/types.js';

const at = '2026-10-21T12:00:00.000Z';
const module: FacultyModule = {
  version: 1,
  roleCatalog: [
    { id: 'sound', label: 'Звукарь', active: true, version: 2 },
    { id: 'light', label: 'Световик — архив', active: false, version: 3 },
  ],
  applications: (['draft', 'pending', 'approved', 'rejected', 'cancelled'] as const).map((status, index) => ({
    id: `app_${index}`, telegramId: String(1000 + index), username: '@synthetic', realName: 'Тестовый Участник Факультета',
    facultyId: 'fac_кту', primaryRoleId: 'light', status, step: 'confirm', version: 1, createdAt: at, updatedAt: at,
    expiresAt: '2026-10-28T12:00:00.000Z',
    history: [{ action: status === 'approved' ? 'approve' : status === 'rejected' ? 'reject' : status === 'cancelled' ? 'cancel' : status === 'pending' ? 'submit' : 'start', actorId: 'u_admin', at, version: 1 }],
    ...(status === 'approved' ? { decision: { actorId: 'u_admin', at, userId: 'u_faculty' } }
      : status === 'rejected' ? { decision: { actorId: 'u_admin', at, reason: 'Тестовая причина отказа' } } : {}),
  })),
  accessByUser: {
    u_faculty: { userId: 'u_faculty', facultyId: 'fac_кту', roleIds: ['sound', 'light'], primaryRoleId: 'light', status: 'approved', source: 'admin', version: 2, decidedBy: 'u_admin', decidedAt: at },
  },
  accessChanges: [{ id: 'fc_pending', userId: 'u_faculty', facultyId: 'fac_кту', primaryRoleId: 'sound', baseAccessHash: 'a'.repeat(64), status: 'pending', version: 1, createdAt: at, updatedAt: at }],
};
for (const status of ['approved', 'rejected', 'cancelled'] as const) module.accessChanges!.push({
  ...module.accessChanges![0], id: `fc_${status}`, status, version: 2,
  ...(status === 'approved' ? { decision: { actorId: 'u_admin', at, roleIds: ['sound'] } }
    : status === 'rejected' ? { decision: { actorId: 'u_admin', at, reason: 'Проверь факультет' } } : {}),
});
const state: SimulationState = {
  users: [
    { id: 'u_admin', username: '@admin', realName: 'Admin', avatarSeed: 'a', role: 'admin', registered: true },
    { id: 'u_invited', username: '@invited', realName: 'Invited', avatarSeed: 'invite', role: 'organizer', registered: false, active: true, telegramInviteHash: 'c'.repeat(64), telegramInviteVersion: 2, telegramInviteExpiresAt: '2026-11-01T12:00:00.000Z' },
    { id: 'u_faculty', username: '@faculty', realName: 'Faculty', avatarSeed: 'f', role: 'faculty_helper', registered: true, active: false, deactivatedAt: at, deactivatedBy: 'u_admin', facultyId: 'fac_кту', telegramId: '1002', competencies: ['Звукарь', 'Световик — архив'], primaryCompetency: 'Световик — архив' },
  ],
  faculties: [{ id: 'fac_кту', name: 'КТУ' }], facultyCompetencies: ['Звукарь'], competencies: [],
  tasks: [], meetings: [], events: [], availabilities: {}, messages: {},
  settings: { databaseRevision: 7, facultyModule: module },
};

assert.equal(validateFacultyModule(undefined), undefined, 'legacy snapshots must not enable a module automatically');
assert.deepEqual(validateFacultyModule(module), module);
const clone = validateFacultyModule(module)!;
clone.roleCatalog[0].label = 'Other';
assert.equal(module.roleCatalog[0].label, 'Звукарь', 'validated state must not share mutable references');
const clean = sanitizeSimulationState(state);
assert.deepEqual(clean.settings?.facultyModule, module, 'sanitize must preserve every draft, decision, binding, role and history');
assert.deepEqual(sanitizeSimulationState(clean).settings?.facultyModule, module);
assert.deepEqual(resetOperationalData(clean).settings?.facultyModule, module, 'operational reset must preserve applications and access');
const encoded = encodeGoogleSheetsDatabaseSnapshot(clean, 127);
const decoded = decodeGoogleSheetsDatabaseSnapshot(encoded.map(([chunk_index, data]) => ({ chunk_index, data })))!;
assert.deepEqual(sanitizeSimulationState(decoded).settings?.facultyModule, module);

function invalid(change: (value: any) => void) {
  const candidate = structuredClone(module);
  change(candidate);
  const original = structuredClone(candidate);
  assert.throws(() => validateFacultyModule(candidate), StorageFormatError);
  assert.throws(() => sanitizeSimulationState({ ...state, settings: { facultyModule: candidate } }), StorageFormatError);
  assert.deepEqual(candidate, original, 'rejected data must never be modified or trimmed');
}
invalid((value) => { value.version = 2; });
invalid((value) => { value.unknownFutureField = true; });
invalid((value) => { value.roleCatalog[0].permissions = ['admin']; });
invalid((value) => { value.roleCatalog[1].id = 'sound'; });
invalid((value) => { value.roleCatalog[1].label = 'ЗВУКАРЬ'; });
invalid((value) => { value.applications[1].telegramId = value.applications[0].telegramId; });
invalid((value) => { value.applications[0].telegramId = '1e3'; });
invalid((value) => { value.applications[0].telegramId = '9007199254740992'; });
invalid((value) => { value.applications[0].status = 'organizer'; });
invalid((value) => { delete value.applications[2].decision; });
invalid((value) => { value.applications[3].decision.reason = ''; });
invalid((value) => { value.applications[1].primaryRoleId = 'unknown'; });
invalid((value) => { delete value.applications[1].realName; });
invalid((value) => { value.applications[0].updatedAt = '2026-02-30T12:00:00.000Z'; });
invalid((value) => { value.applications[0].history[0].version = 2; });
invalid((value) => { value.applications[0].history = []; });
invalid((value) => { value.accessByUser.u_faculty.primaryRoleId = 'unknown'; });
invalid((value) => { value.accessByUser.u_faculty.roleIds.push('sound'); });
invalid((value) => { value.accessByUser.u_faculty.userId = 'u_admin'; });
invalid((value) => { value.accessByUser.u_faculty.status = 'pending'; });
invalid((value) => { value.accessByUser.u_faculty.facultyId = 'all'; });
invalid((value) => { value.accessChanges![0].primaryRoleId = 'unknown'; });
invalid((value) => { value.accessChanges![0].facultyId = 'all'; });
invalid((value) => { value.accessChanges![0].baseAccessHash = 'invalid'; });
invalid((value) => { value.accessChanges![0].status = 'approved'; });
invalid((value) => { value.accessChanges![0].version = 2; });
invalid((value) => { value.accessChanges!.push({ ...value.accessChanges![0], id: 'another' }); });
invalid((value) => { (value.accessChanges![0] as any).role = 'admin'; });
invalid((value) => { value.accessChanges![1].decision!.roleIds = ['missing']; });
invalid((value) => { value.accessChanges![1].decision!.roleIds = []; });
invalid((value) => { value.accessChanges![2].decision!.roleIds = ['sound']; });
invalid((value) => { delete value.accessChanges![2].decision!.reason; });
invalid((value) => { value.roleCatalog = Array.from({ length: FACULTY_STORAGE_LIMITS.roles + 1 }, (_, index) => ({ id: `r${index}`, label: `Role ${index}`, active: true, version: 1 })); });
invalid((value) => { value.applications = Array.from({ length: FACULTY_STORAGE_LIMITS.applications + 1 }, () => value.applications[0]); });
invalid((value) => { value.applications[0].history = Array.from({ length: FACULTY_STORAGE_LIMITS.history + 1 }, () => value.applications[0].history[0]); });

// Actual Sheets adapters, no snapshot and no real Google requests.
const config = { enabled: true, spreadsheetId: 'synthetic', credentialsFile: 'unused' };
const headers: Record<string, string[]> = {
  meta: ['key', 'value'], settings: ['key', 'value_json', 'chunk_index'], faculties: ['id', 'name'],
  users: ['id', 'telegram_id', 'username', 'real_name', 'role', 'registered', 'birthday', 'competencies_json', 'primary_competency', 'faculty_id', 'joined_at', 'last_seen_at', 'avatar_seed', 'active', 'deactivated_at', 'deactivated_by', 'telegram_invite_hash', 'telegram_invite_expires_at', 'telegram_invite_version'],
};
let written: Array<{ range: string; values: unknown[][] }> = [];
let requests = 0;
const operations: string[] = [];
let importSchema = 13;
let syncState = 'ready';
let legacyUserHeaders = false;
const dependencies: NonNullable<Parameters<typeof exportStateToGoogleSheetsDatabase>[3]> = {
  initialize: async () => { requests++; operations.push('initialize'); return { spreadsheetId: 'synthetic', sheets: [], created: false }; },
  request: async (_config, route, options) => {
    requests++;
    operations.push(route);
    if (route === '?fields=sheets.properties(title)') return { sheets: written.map(item => ({ properties: { title: item.range.match(/^'([^']+)'/)![1] } })) };
    if (route === '/values:batchUpdate') written = JSON.parse(String(options?.body)).data;
    if (route.startsWith('/values:batchGet')) return {
      valueRanges: new URLSearchParams(route.split('?')[1]).getAll('ranges').map((range) => {
        const title = range.match(/^'([^']+)'/)![1];
        const rows = structuredClone(written.find((item) => item.range.startsWith(`'${title}'!`))?.values || []);
        if (title === 'snapshot') return { range, values: [] };
        if (title === 'meta') {
          rows.find((row) => row[0] === 'schema_version')![1] = importSchema;
          rows.find((row) => row[0] === 'sync_state')![1] = syncState;
          return { range, values: rows };
        }
        const columns = title === 'users' && legacyUserHeaders ? headers.users.slice(0, 13) : headers[title] || [];
        return { range, values: [columns, ...rows.map((row) => row.slice(0, columns.length))] };
      }),
    };
    return {};
  },
};
await exportStateToGoogleSheetsDatabase(config, clean, 'faculty-storage-test', dependencies);
const fallback = sanitizeSimulationState((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!);
assert.deepEqual(fallback.settings?.facultyModule, module);
assert.deepEqual(fallback.users, clean.users, 'domain rows must preserve deactivation, multiple roles and primary role');
legacyUserHeaders = true;
const missingActive = sanitizeSimulationState((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!);
assert.equal(missingActive.users[0].active, false, 'schema12 missing lifecycle data must fail closed');
importSchema = 11;
const legacy = sanitizeSimulationState((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!);
assert.equal(legacy.users[0].active, true, 'old schema remains readable with documented legacy semantics');
importSchema = 15;
operations.length = 0;
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError);
assert.deepEqual(operations.map((operation) => operation.split('?')[0]), ['', '/values:batchGet'], 'future schema must only issue read requests, never initialize or mutate headers');
syncState = 'writing';
await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError, 'a newer writer in progress must not permit older journal recovery');
syncState = 'ready';
importSchema = 13;
legacyUserHeaders = false;
const settingsRows = written.find((item) => item.range === "'settings'!A2")!;
const originalSettingsRows = structuredClone(settingsRows.values);
for (const corrupt of [
  [['settings', '{broken', 0]],
  [['settings', 'null', 0]],
  [['settings', '{}', 0]],
  [['settings', '{"facultyModule":', 0], ['settings', 'null}', 2]],
  [['settings', '{}', 0], ['settings', '{}', 0]],
  [],
]) {
  settingsRows.values = corrupt;
  await assert.rejects(importStateFromGoogleSheetsDatabase(config, dependencies), StorageFormatError, 'corrupt or missing settings must never become empty settings');
}
settingsRows.values = originalSettingsRows;
assert.deepEqual((await importStateFromGoogleSheetsDatabase(config, dependencies)).state!.settings!.facultyModule, module);
requests = 0;
const future = structuredClone(clean);
(future.settings!.facultyModule as any).version = 2;
await assert.rejects(exportStateToGoogleSheetsDatabase(config, future, 'invalid', dependencies), StorageFormatError);
assert.equal(requests, 0, 'format errors must fail before initialize/meta/clear/write');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'megabot-faculty-storage-'));
try {
  writeDatabaseRecoveryRecord(root, clean, 3, new Date(at));
  assert.deepEqual(sanitizeSimulationState(readLatestDatabaseRecoveryRecord(root)!.state).settings?.facultyModule, module);
  const newest = writeDatabaseRecoveryRecord(root, { ...clean, settings: { ...clean.settings, databaseRevision: 8 } }, 3, new Date('2026-10-21T12:00:01.000Z'));
  const record = JSON.parse(fs.readFileSync(newest, 'utf8'));
  record.state.settings.facultyModule.version = 2;
  record.checksum = crypto.createHash('sha256').update(JSON.stringify(record.state)).digest('hex');
  fs.writeFileSync(newest, JSON.stringify(record));
  assert.throws(() => readLatestDatabaseRecoveryRecord(root), StorageFormatError, 'complete newer format must not select an older recovery record');
  const count = fs.readdirSync(root).length;
  assert.throws(() => writeDatabaseRecoveryRecord(root, future), StorageFormatError);
  assert.equal(fs.readdirSync(root).length, count, 'invalid format must not create a recovery record');
} finally {
  const resolved = path.resolve(root);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('megabot-faculty-storage-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
console.log('Faculty storage passed: strict lossless schema, bounds, five application states, archived roles, deactivation, snapshot/domain/journal/reset roundtrips, legacy readers and incompatible-format refusal.');
const oldModuleWithoutRequests = structuredClone(module);
delete oldModuleWithoutRequests.accessChanges;
assert.deepEqual(validateFacultyModule(oldModuleWithoutRequests), oldModuleWithoutRequests, 'old module snapshots remain lossless without initializing requests');
