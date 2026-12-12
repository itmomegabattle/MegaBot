import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const directory = await mkdtemp(path.join(os.tmpdir(), 'megabot-user-purge-'));
const calls = [];
const fakeTelegram = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  calls.push({ method: req.url.split('/').at(-1), body: body ? JSON.parse(body) : {} });
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, result: { message_id: calls.length, id: 999, username: 'mock_bot' } }));
});
fakeTelegram.listen(0, '127.0.0.1');
await once(fakeTelegram, 'listening');
const probe = http.createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const token = 'synthetic-rich-meeting-token';
const db = path.join(directory, 'database.json');
const user = (id, telegramId, username, role) => ({
  id, telegramId, username, realName: id, role, registered: true, active: true,
});
await writeFile(db, JSON.stringify({
  users: [user('admin', '100', '@admin', 'admin'), user('member', '200', '@member', 'organizer')],
  events: [{ id: 'show', name: 'Концерт <финал>' }],
  competencies: [], faculties: [],
  meetings: [{ id: 'past', title: 'Прошедшая встреча', status: 'scheduled', date: '2025-01-02', time: '18:00', duration: 1, hostId: 'member', participants: 'all' }],
  tasks: [{ id: 'task', title: 'Незавершённая задача', status: 'assigned', creatorId: 'admin', assignedTo: ['member'], deadline: '31.12.30', priority: 'normal' }],
  messages: { member: [{id: 'message', sender: 'bot', userId: 'member', text: 'test', timestamp: '2025-01-01T00:00:00Z'}] },
  availabilities: {},
  settings: { teamChatId: '-900', teamImportantThreadId: 17 },
}));
const app = spawn(process.execPath, ['dist/server.cjs'], {
  cwd: process.cwd(),
  env: {
    ...process.env, NODE_ENV: 'production', HTTP_PROXY: '', HTTPS_PROXY: '',
    ALLOW_LOCAL_PREVIEW: 'false', PORT: String(port), DB_FILE: db,
    DATABASE_RECOVERY_DIR: path.join(directory, 'recovery'), SESSION_FILE: path.join(directory, 'sessions.json'),
    CHAT_PANEL_FILE: path.join(directory, 'panels.json'), TELEGRAM_INBOX_SQLITE_PATH: '',
    BACKGROUND_SCHEDULERS_ENABLED: 'false', TELEGRAM_UPDATE_MODE: 'webhook',
    TELEGRAM_WEBHOOK_SECRET: 'synthetic-rich-meeting-hook', SESSION_SECRET: 'synthetic-meeting-session-secret-minimum-32',
    TELEGRAM_BOT_TOKEN: token, TELEGRAM_API_BASE: 'http://127.0.0.1:' + fakeTelegram.address().port,
    GOOGLE_SHEETS_DATABASE_ENABLED: 'false', GOOGLE_SHEETS_SPREADSHEET_ID: '', GOOGLE_CALENDAR_ID: '',
    TELEGRAM_DELIVERY_INTERVAL_MS: '0', TELEGRAM_PRIVATE_CHAT_INTERVAL_MS: '0',
    ADMIN_TELEGRAM_IDS: '100', ADMIN_USERNAMES: '@admin',
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const exit = once(app, 'exit');
let errors = '';
app.stderr.on('data', chunk => { errors += chunk; });
const origin = 'http://127.0.0.1:' + port;
let cookie = '';
async function post(route, payload, status = 200) {
  const res = await fetch(origin + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  assert.equal(res.status, status, route + ': ' + JSON.stringify(body));
  return { res, body };
}
try {
  let ready = false;
  for (let i = 0; i < 80 && app.exitCode === null; i++) {
    try { ready = (await fetch(origin + '/api/health/live')).ok; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, errors);
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 100, username: 'admin', first_name: 'Admin' }) });
  params.sort();
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update([...params].map(([k, v]) => k + '=' + v).join('\n')).digest('hex'));
  const login = await post('/api/user/get-or-create', { initData: params.toString() });
  cookie = login.res.headers.get('set-cookie').split(';')[0];

  const state = async () => JSON.parse(await readFile(db, 'utf8'));
  const before = await state();
  const deletion = { requesterId: 'admin', userId: 'member' };
  const unconfirmed = await post('/api/user/delete', deletion, 409);
  assert.equal(unconfirmed.body.code, 'active_tasks_require_confirmation');
  assert.deepEqual(await state(), before, 'Rejected deletion must not save another database revision');
  await post('/api/user/delete', { requesterId: 'admin', userId: 'admin' }, 409);
  assert.deepEqual(await state(), before);
  await post('/api/user/delete', { ...deletion, confirmTaskRelease: true });
  const after = await state();
  assert.equal(after.settings.databaseRevision, before.settings.databaseRevision + 1);
  assert.deepEqual(after.users.map(user => user.id), ['admin']);
  assert.ok(!after.messages.member);
  assert.equal(after.meetings.length, 0);
  assert.equal(after.tasks[0].status, 'open');
  assert.equal(after.tasks[0].assignedTo, null);
  const view = await fetch(origin + '/api/state', { headers: { Cookie: cookie } });
  assert.equal(view.status, 200);
  assert.ok(!(await view.json()).users.some(user => user.id === 'member'));
  await post('/api/user/delete', deletion, 404);
  assert.deepEqual(await state(), after);
  console.log('User purge persists exactly once, clears dependent records, and rejects self-deletion and unconfirmed tasks without writes.');
} finally {
  if (app.exitCode === null && app.signalCode === null) { app.kill(); await exit; }
  await new Promise(resolve => fakeTelegram.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
