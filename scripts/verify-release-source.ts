import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { encodeGoogleSheetsDatabaseSnapshot, decodeGoogleSheetsDatabaseSnapshot } from '../src/googleSheetsDatabase.js';
import { auditFacultySnapshot } from './audit-faculty-snapshot.mjs';
import type { SimulationState } from '../src/types.js';

try {
// Offline only: no server import, credentials, adapters, network or source writes.
const sourcePath = path.resolve(process.argv[2] || '');
const rollbackPath = path.resolve(process.argv[3] || '');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const raw = fs.readFileSync(sourcePath);
const envelope = JSON.parse(raw.toString()) as { format: number; revision: number; checksum: string; state: SimulationState };
assert.equal(envelope.format, 1);
assert.equal(envelope.revision, envelope.state.settings.databaseRevision);
assert.equal(envelope.checksum, hash(envelope.state));
const state = envelope.state;
const clean = sanitizeSimulationState(structuredClone(state));
const rollback = createRequire(import.meta.url)(rollbackPath) as {
  sanitizeSimulationState: typeof sanitizeSimulationState;
  decodeGoogleSheetsDatabaseSnapshot: typeof decodeGoogleSheetsDatabaseSnapshot;
};
const oldRead = rollback.sanitizeSimulationState(structuredClone(clean));
const rows = encodeGoogleSheetsDatabaseSnapshot(clean).map(([chunk_index, data]) => ({ chunk_index, data }));
assert.equal(hash(decodeGoogleSheetsDatabaseSnapshot(rows)), hash(clean));
assert.equal(hash(rollback.decodeGoogleSheetsDatabaseSnapshot(rows)), hash(oldRead));
for (const read of [clean, oldRead]) {
  for (const field of ['tasks', 'users'] as const) assert.equal(hash(read[field]), hash(state[field]), `${field} must survive both readers without authority/content changes`);
  for (const field of ['notificationDeliveries', 'idempotencyRecords', 'telegramInbox'] as const)
    assert.equal(hash(read.settings[field]), hash(state.settings[field]), `${field} must survive both readers without lost delivery/receipt/inbox records`);
}
assert.equal(createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex'), createHash('sha256').update(raw).digest('hex'), 'source changed');
const deliveries = state.settings.notificationDeliveries || [];
console.log(JSON.stringify({
  scope: 'offline immutable source, candidate and running-production pure readers; no install, no freeze, no network',
  sourceRevision: envelope.revision, sourceChecksum: envelope.checksum,
  stateBytes: Buffer.byteLength(JSON.stringify(state)), snapshotChunks: rows.length,
  candidateAccepted: true, runningReaderAccepted: true, exactUsersTasksAndDurableQueuesPreserved: true,
  sourceUnchanged: true, audit: auditFacultySnapshot(state),
  receipts: state.settings.idempotencyRecords?.length || 0,
  inbox: state.settings.telegramInbox?.length || 0,
  deliveryCategories: Object.fromEntries([...new Set(deliveries.map(d => d.category))].map(category => [category, deliveries.filter(d => d.category === category).length])),
  unknownDeliveries: deliveries.filter(d => d.status === 'unknown').length,
  limits: ['live source can advance after capture', 'read compatibility is not full operational rollback or restore approval', 'running older reader does not retain new cleanup metadata or new monthly producer reserve'],
}, null, 2));

} catch {
  console.error('Offline source compatibility check failed; private input and error details are suppressed.');
  process.exitCode = 1;
}
