import assert from 'node:assert/strict';
import { withoutSqliteWarning } from './sqlite-test-stderr.mjs';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile, rename } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeRoot = process.argv[2] ? path.resolve(process.argv[2]) : repoRoot;
const preparedRestoreCli = process.argv[3] ? path.resolve(process.argv[3]) : undefined;
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'megabot-session-auth-'));
const databasePath = path.join(tempRoot, 'database.json');
const sessionPath = path.join(tempRoot, 'sessions.json');
let recoveryDirectory = path.join(tempRoot, 'journal');
const botToken = 'session-auth-bot-token';
const sessionSecret = 'session-auth-independent-secret-32-chars';

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function telegramInitData(user) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `session-${user.id}`,
    user: JSON.stringify(user),
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex'));
  return params.toString();
}

let sends = 0;
const fakeTelegram = http.createServer((req, res) => {
  if (req.url.endsWith('/sendMessage')) sends++;
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: req.url.endsWith('/getMe')
      ? { id: 999, is_bot: true, username: 'session_test_bot' }
      : true }));
  });
});

await new Promise((resolve) => fakeTelegram.listen(0, '127.0.0.1', resolve));
const telegramPort = fakeTelegram.address().port;
await writeFile(databasePath, JSON.stringify({
  users: [{
    id: 'u_alice', telegramId: '200', username: '@alice', realName: 'Алиса', role: 'organizer', registered: true,
    avatarSeed: 'alice', birthday: '', competencies: [], primaryCompetency: '', facultyId: '',
  }],
  faculties: [], facultyCompetencies: [], competencies: [], availabilities: {}, meetings: [], events: [], tasks: [], messages: {},
  settings: { availabilityWeekCount: 2 },
}, null, 2));

async function startApp() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(runtimeRoot, 'dist', 'server.cjs')], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ALLOW_LOCAL_PREVIEW: 'false',
      PORT: String(port),
      DB_FILE: databasePath,
      SESSION_FILE: sessionPath,
      DATABASE_RECOVERY_DIR: recoveryDirectory,
      SESSION_SECRET: sessionSecret,
      TELEGRAM_BOT_TOKEN: botToken,
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramPort}`,
      TELEGRAM_UPDATE_MODE: 'disabled',
      BACKGROUND_SCHEDULERS_ENABLED: 'false',
      WEBAPP_URL: 'https://example.com',
      GOOGLE_SHEETS_DATABASE_ENABLED: 'false',
      GOOGLE_SHEETS_SPREADSHEET_ID: '',
      GOOGLE_SERVICE_ACCOUNT_FILE: '',
      GOOGLE_CALENDAR_ID: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return { child, port, stderr: () => stderr };
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill();
  throw new Error(`Session test server did not start: ${stderr}`);
}

async function stopApp(app) {
  if (app.child.exitCode !== null || app.child.signalCode !== null) return;
  const closed = once(app.child, 'close');
  app.child.kill();
  await closed;
  assert.equal(withoutSqliteWarning(app.stderr()), '');
}

let app;
try {
  const preLoginBackup = await readFile(databasePath, 'utf8');
  app = await startApp();
  const auth = await fetch(`http://127.0.0.1:${app.port}/api/user/get-or-create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: telegramInitData({ id: 200, username: 'alice', first_name: 'Алиса' }) }),
  });
  assert.equal(auth.status, 200);
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { Cookie: cookie } })).status, 200);
  const storedSessions = JSON.parse(await readFile(sessionPath, 'utf8'));
  assert.equal(storedSessions.sessions.length, 1);
  assert.equal('token' in storedSessions.sessions[0], false);
  assert.match(storedSessions.sessions[0].tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(storedSessions.sessions[0].subject, 'member');
  await stopApp(app);
  app = undefined;

  app = await startApp();
  assert.equal((await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { Cookie: cookie } })).status, 200);
  await stopApp(app);
  app = undefined;

  // Legacy untagged records are members; no other tag can borrow their userId.
  await writeFile(databasePath, preLoginBackup);
  await writeFile(sessionPath, JSON.stringify({ version: 1, sessions: [] }));
  app = await startApp();
  assert.equal((await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { Cookie: cookie } })).status, 401,
    'offline backup restore with an empty registry must invalidate the previous signed cookie');
  await stopApp(app);
  app = undefined;
  const legacyStore = structuredClone(storedSessions);
  delete legacyStore.sessions[0].subject;
  await writeFile(sessionPath, JSON.stringify(legacyStore));
  app = await startApp();
  assert.equal((await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { Cookie: cookie } })).status, 200);
  await stopApp(app);
  app = undefined;
  for (const subject of [
    { subject: 'onboarding', userId: 'u_alice', telegramId: '200' },
    { subject: 'onboarding', telegramId: '200' },
    { subject: 'unknown', userId: 'u_alice' },
    { subject: null, userId: 'u_alice' },
    { subject: 'member', userId: 'u_alice', telegramId: '200' },
    { subject: 'onboarding', telegramId: '2e2' },
    { subject: 'onboarding', telegramId: '9007199254740992' },
    { subject: 'member', userId: '' },
  ]) {
    const record = { ...storedSessions.sessions[0] };
    delete record.userId;
    Object.assign(record, subject);
    await writeFile(sessionPath, JSON.stringify({ version: 1, sessions: [record] }));
    app = await startApp();
    for (const route of ['/api/state', '/api/auth/me', '/api/mf/roles']) {
      assert.equal((await fetch(`http://127.0.0.1:${app.port}${route}`, { headers: { Cookie: cookie } })).status, 401);
    }
    await stopApp(app);
    app = undefined;
  }
  await writeFile(sessionPath, JSON.stringify(storedSessions));
  const expiredStore = JSON.parse(await readFile(sessionPath, 'utf8'));
  expiredStore.sessions[0].expiresAt = Date.now() - 1;
  await writeFile(sessionPath, JSON.stringify(expiredStore, null, 2));
  app = await startApp();
  const expired = await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { Cookie: cookie } });
  assert.equal(expired.status, 401);
  assert.match((await expired.json()).error, /Открой Mini App/);

  await stopApp(app); app = undefined;
  // Manual stopped-writer runbook rehearsal, not a new runtime restore engine.
  const at = new Date().toISOString(), source = JSON.parse(preLoginBackup);
  source.settings.databaseRevision = 40;
  source.faculties = [{ id: 'f', name: 'Факультет' }];
  source.users.push({ id: 'u_faculty', role: 'faculty_helper', facultyId: 'f', registered: true, telegramId: '300', username: '@faculty', realName: 'Тестовый участник', avatarSeed: 'f', competencies: ['Роль'], primaryCompetency: 'Роль' });
  source.users.push({ id: 'u_invited', role: 'organizer', registered: false, username: '@invited', realName: 'Тестовый приглашённый', avatarSeed: 'i', telegramInviteHash: 'a'.repeat(64), telegramInviteVersion: 1, telegramInviteExpiresAt: new Date(Date.now() + 600000).toISOString() });
  source.settings.facultyModule = { version: 1, roleCatalog: [{ id: 'r', label: 'Роль', active: true, version: 1 }], applications: [], accessByUser: { u_faculty: { userId: 'u_faculty', facultyId: 'f', roleIds: ['r'], primaryRoleId: 'r', status: 'approved', source: 'admin', version: 1, decidedBy: 'u_alice', decidedAt: at } } };
  source.tasks = [{ id: 'restore_task', version: 3, title: 'Задача восстановления', description: 'Общее описание', deadline: '2030-12-31', creatorId: 'u_alice', facultyId: 'f', assignedTo: ['u_faculty'], assignmentMode: 'shared', status: 'in_progress', priority: 'normal', sow: '', tips: [], facultyWorkflow: { schema: 1, phase: 'review', submission: { version: 1, text: 'Сохранённый результат', submittedBy: 'u_faculty', submittedAt: at }, history: [{ version: 2, action: 'start', actorId: 'u_faculty', at }, { version: 3, action: 'submit', actorId: 'u_faculty', at, submissionVersion: 1, text: 'Сохранённый результат' }] } }];
  const backupPath = path.join(tempRoot, 'frozen-source.json'), preparedPath = path.join(tempRoot, 'prepared');
  await writeFile(backupPath, JSON.stringify(source)); const frozen = await readFile(backupPath);
  const prepareArgs = preparedRestoreCli ? [preparedRestoreCli, backupPath, preparedPath]
    : ['--import', 'tsx', path.join(repoRoot, 'scripts', 'prepare-identity-restore.ts'), backupPath, preparedPath];
  const prepare = spawnSync(process.execPath, prepareArgs, { encoding: 'utf8', cwd: runtimeRoot });
  assert.equal(prepare.status, 0, prepare.stderr); const manifest = JSON.parse(prepare.stdout);
  assert.equal(manifest.approvedForRestore, false); assert.equal(manifest.revokedInvites, 1);
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const preparedDb = await readFile(path.join(preparedPath, 'database.json')), preparedSessions = await readFile(path.join(preparedPath, 'sessions.json'));
  assert.equal(hash(frozen), manifest.sourceSha256); assert.equal(hash(preparedDb), manifest.databaseSha256); assert.equal(hash(preparedSessions), manifest.sessionsSha256);
  function requireFreshSource(observedDurableRevision) { assert.ok(JSON.parse(preparedDb).settings.databaseRevision >= observedDurableRevision, 'Behind-current source requires reconciliation, not installation'); }
  assert.throws(() => requireFreshSource(41)); requireFreshSource(40);
  // The expiry fixture above pruned its registry. Use a still-valid old registry
  // here so an interrupted pair cannot accidentally equal the empty new half.
  await writeFile(sessionPath, JSON.stringify(storedSessions));
  const previousDb = await readFile(databasePath), previousSessions = await readFile(sessionPath);
  async function verifyInstalledPair() { assert.equal(hash(await readFile(databasePath)), manifest.databaseSha256, 'DB half mismatch'); assert.equal(hash(await readFile(sessionPath)), manifest.sessionsSha256, 'session half mismatch'); }
  await writeFile(databasePath + '.staged', preparedDb); await rename(databasePath + '.staged', databasePath);
  await assert.rejects(verifyInstalledPair(), /session half mismatch/, 'crash after first rename must block the operator start gate');
  // Stopped process rollback of the incomplete installation restores BOTH prior files.
  await writeFile(databasePath, previousDb); await writeFile(sessionPath, previousSessions);
  assert.equal(hash(await readFile(databasePath)), hash(previousDb)); assert.equal(hash(await readFile(sessionPath)), hash(previousSessions));
  await writeFile(databasePath + '.staged', preparedDb); await rename(databasePath + '.staged', databasePath);
  await writeFile(sessionPath + '.staged', preparedSessions); await rename(sessionPath + '.staged', sessionPath);
  await verifyInstalledPair();
  // Old journal stays untouched and cannot supersede the selected pair in the new generation.
  const oldJournal = recoveryDirectory; recoveryDirectory = path.join(tempRoot, 'prepared-journal'); assert.notEqual(recoveryDirectory, oldJournal);
  app = await startApp();
  assert.equal((await fetch(`http://127.0.0.1:${app.port}/api/state`, { headers: { Cookie: cookie } })).status, 401);
  const freshAuth = await fetch(`http://127.0.0.1:${app.port}/api/user/get-or-create`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initData: telegramInitData({ id: 200, username: 'alice', first_name: 'Алиса' }) }) });
  assert.equal(freshAuth.status, 200); const freshCookie = freshAuth.headers.get('set-cookie').split(';')[0];
  const detail = await fetch(`http://127.0.0.1:${app.port}/api/mf/tasks/restore_task`, { headers: { Cookie: freshCookie } });
  assert.equal(detail.status, 200); assert.equal((await detail.json()).workflow.submission.text, 'Сохранённый результат');
  await stopApp(app); app = undefined;
  app = await startApp();
  assert.equal((await fetch(`http://127.0.0.1:${app.port}/api/mf/tasks/restore_task`, { headers: { Cookie: freshCookie } })).status, 200, 'same compatible reader restarts the installed generation without losing the new session or workflow');
  assert.equal(hash(await readFile(backupPath)), hash(frozen)); assert.equal(sends, 0);
  console.log('Session verification passed: existing auth/expiry/restart matrix; MF09 stopped synthetic pair install, hashes/source freshness/partial-rename start gate/rollback of both halves/isolated journal generation, actual compiled restart with old-cookie401/fresh login and preserved workflow; zero Telegram sends. Production installation and remote Sheets/native reconciliation remain unapproved.');
} finally {
  if (app) await stopApp(app);
  await new Promise((resolve) => fakeTelegram.close(resolve));
  if (path.resolve(tempRoot).startsWith(path.resolve(os.tmpdir()))) {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
