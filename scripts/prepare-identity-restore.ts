// Offline artifacts only: no dotenv, remote APIs, runtime paths or restore side effects.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareIdentityRestore } from '../src/identityRestore.js';
import { validateFacultyModule } from '../src/facultyModule.js';
import type { SimulationState } from '../src/types.js';

const hash = (value: string | Buffer) => crypto.createHash('sha256').update(value).digest('hex');
export function prepareIdentityRestoreBundle(inputPath: string, outputPath: string) {
  const input = path.resolve(inputPath), output = path.resolve(outputPath);
  if (fs.existsSync(output)) throw new Error('Output must be a new directory');
  const before = fs.statSync(input);
  if (!before.isFile() || before.size > 64 * 1024 * 1024) throw new Error('Invalid backup size');
  const original = fs.readFileSync(input);
  // Accept a single leading UTF-8 BOM, reject malformed bytes instead of replacing data with U+FFFD.
  const state = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(original)) as SimulationState;
  if (!state || !Array.isArray(state.users) || !Array.isArray(state.tasks) || !Array.isArray(state.meetings)) throw new Error('Invalid backup shape');
  validateFacultyModule(state.settings?.facultyModule);
  const prepared = prepareIdentityRestore(state);
  const database = JSON.stringify(prepared.state, null, 2);
  const sessions = JSON.stringify(prepared.sessions, null, 2);
  const manifest = { format: 'identity-restore-preparation-v1', approvedForRestore: false, sourceSha256: hash(original),
    databaseSha256: hash(database), sessionsSha256: hash(sessions), revokedInvites: prepared.revokedInvites,
    remainingGates: ['source/access reconciliation', 'inbox/outbox/journal reconciliation', 'compatible reader', 'stopped writers and paired installation', 'explicit owner restore approval'] };
  const parent = path.dirname(output);
  const staging = fs.mkdtempSync(path.join(parent, '.restore-preparation-'));
  try {
    fs.writeFileSync(path.join(staging, 'database.json'), database, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(staging, 'sessions.json'), sessions, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    if (before.mtimeMs !== fs.statSync(input).mtimeMs || hash(original) !== hash(fs.readFileSync(input))) throw new Error('Backup changed during preparation');
    if (fs.existsSync(output)) throw new Error('Output appeared during preparation');
    fs.renameSync(staging, output);
    return manifest;
  } finally {
    // Only remove known files inside the directory created above; never recursively delete a requested path.
    if (fs.existsSync(staging)) {
      for (const name of ['database.json', 'sessions.json', 'manifest.json']) {
        const file = path.join(staging, name);
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
      fs.rmdirSync(staging);
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Input and new output directory required');
    console.log(JSON.stringify(prepareIdentityRestoreBundle(process.argv[2], process.argv[3]), null, 2));
  } catch {
    console.error('Offline restore preparation failed. Use a valid unchanged backup and a new directory. Raw data is not printed.');
    process.exitCode = 1;
  }
}
