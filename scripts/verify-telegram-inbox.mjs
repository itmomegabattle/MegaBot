import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'megabot-telegram-inbox-'));
const databasePath = path.join(tempRoot, 'database.json');
const webhookSecret = 'inbox-webhook-secret';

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

async function waitFor(predicate, description, attempts = 100) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch {
      // The database may be between atomic replacement operations.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${description}; child errors: ${serverErrors.slice(-4000)}`);
}

async function readDatabase() {
  if (!appProcess || appProcess.exitCode !== null || appProcess.signalCode !== null) {
    return JSON.parse(readFileSync(databasePath, 'utf8'));
  }
  // Read in the isolated server child so Windows never overlaps this handle
  // with its atomic rename. This listener is absent from the production bundle.
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { appProcess.off('message', receive); reject(new Error('Persisted state IPC timeout')); }, 10000);
    function receive(message) {
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error)); else resolve(message.state);
    }
    appProcess.once('message', receive);
    appProcess.send({ kind: 'verify-persisted-state' });
  });
}

const appPort = await freePort();
const telegramCalls = [];
let nextMessageId = 1;
const fakeTelegram = http.createServer((req, res) => {
  let rawBody = '';
  req.on('data', (chunk) => { rawBody += chunk; });
  req.on('end', () => {
    const body = rawBody ? JSON.parse(rawBody) : {};
    telegramCalls.push({ path: req.url, body });
    const result = req.url.endsWith('/getMe')
      ? { id: 999, is_bot: true, username: 'megabot_inbox_test' }
      : req.url.includes('/getChatMember')
        ? { status: 'administrator' }
        : /\/send(?:Rich)?Message$/.test(req.url)
          ? { message_id: nextMessageId++, chat: { id: body.chat_id }, text: body.text || '' }
          : true;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  });
});

await new Promise((resolve) => fakeTelegram.listen(0, '127.0.0.1', resolve));
const telegramPort = fakeTelegram.address().port;

await writeFile(databasePath, JSON.stringify({
  users: [{
    id: 'u_admin', username: '@admin', realName: 'Администратор', role: 'admin',
    registered: false, birthday: '', competencies: [], primaryCompetency: '', facultyId: '',
  }],
  faculties: [{ id: 'faculty_test', name: 'Тестовый факультет' }], facultyCompetencies: ['Световик'], competencies: [], availabilities: {}, meetings: [], events: [], tasks: [], messages: {},
  settings: { availabilityWeekCount: 2, facultyModule: { version: 1,
    roleCatalog: [{ id: 'fr_test', label: 'Световик', version: 1, active: true }], applications: [], accessByUser: {} } },
}, null, 2));

let appProcess;
let serverErrors = '';
const faultPreload = path.join(tempRoot, 'reject-faculty-submit.cjs');
await writeFile(faultPreload, `
const fs = require('node:fs');
const rename = fs.renameSync;
fs.renameSync = function(source, destination) {
  if (destination === process.env.DB_FILE) {
    const state = JSON.parse(fs.readFileSync(source, 'utf8'));
    if (state.settings?.facultyModule?.applications.some(item => item.telegramId === '300' && item.status === 'pending')) {
      throw new Error('Synthetic faculty submission persistence failure');
    }
  }
  return rename.apply(this, arguments);
};
`);

function startApp({ failUpdateOnce = false, pollIntervalMs = 250, rejectFacultySubmit = false } = {}) {
  serverErrors = '';
  const harness = `
    require(${JSON.stringify(path.join(repoRoot, 'dist', 'server.cjs'))});
    process.on('message', message => {
      if (message?.kind !== 'verify-persisted-state') return;
      try { process.send({ state: JSON.parse(require('node:fs').readFileSync(process.env.DB_FILE, 'utf8')) }); }
      catch(error) { process.send({ error: error.message }); }
    });
  `;
  const child = spawn(process.execPath, ['-e', harness], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      NODE_ENV: 'production',
      ALLOW_LOCAL_PREVIEW: 'false',
      PORT: String(appPort),
      DB_FILE: databasePath,
      DATABASE_RECOVERY_DIR: `${databasePath}.recovery`,
      SESSION_FILE: path.join(tempRoot, 'sessions.json'),
      CHAT_PANEL_FILE: path.join(tempRoot, 'chat-panels.json'),
      TELEGRAM_BOT_TOKEN: 'inbox-test-token',
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramPort}`,
      TELEGRAM_UPDATE_MODE: 'webhook',
      TELEGRAM_WEBHOOK_SECRET: webhookSecret,
      TELEGRAM_INBOX_POLL_INTERVAL_MS: String(pollIntervalMs),
      TELEGRAM_INBOX_FAIL_UPDATE_ONCE: failUpdateOnce ? '8001' : '',
      SESSION_SECRET: 'inbox-session-secret-at-least-32-characters',
      WEBAPP_URL: 'https://example.com',
      ADMIN_TELEGRAM_IDS: '100',
      BACKGROUND_SCHEDULERS_ENABLED: 'false',
      GOOGLE_SHEETS_DATABASE_ENABLED: 'false',
      GOOGLE_SHEETS_SPREADSHEET_ID: '',
      GOOGLE_SERVICE_ACCOUNT_FILE: '',
      GOOGLE_CALENDAR_ID: '',
      ...(rejectFacultySubmit ? { NODE_OPTIONS: `--require=${JSON.stringify(faultPreload)}` } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stderr.on('data', (chunk) => { serverErrors += chunk.toString(); });
  return child;
}

async function waitForServer() {
  await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${appPort}/api/health`);
    return response.ok;
  }, 'test server');
}

async function stopApp() {
  if (!appProcess || appProcess.exitCode !== null || appProcess.signalCode !== null) return;
  const closed = new Promise((resolve) => appProcess.once('close', resolve));
  appProcess.kill('SIGTERM');
  await closed;
}

async function postUpdate(update) {
  const response = await fetch(`http://127.0.0.1:${appPort}/api/telegram-webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
    },
    body: JSON.stringify(update),
  });
  return { response, body: await response.json() };
}

const failingUpdate = {
  update_id: 8001,
  message: {
    message_id: 8001,
    chat: { id: -8001, type: 'supergroup' },
    from: { id: 100, username: 'admin', first_name: 'Админ' },
    text: '/bindteamchat',
  },
};
const independentUpdate = {
  update_id: 8002,
  message: {
    message_id: 8002,
    chat: { id: 100, type: 'private' },
    from: { id: 100, username: 'admin', first_name: 'Админ' },
    text: '/help',
  },
};

try {
  appProcess = startApp({ failUpdateOnce: true, pollIntervalMs: 60_000 });
  await waitForServer();

  const ownerStart = await postUpdate({ update_id: 7999, message: { message_id: 7999, text: '/start',
    from: { id: 100, username: 'admin', first_name: 'Админ' }, chat: { id: 100, type: 'private' } } });
  assert.equal(ownerStart.response.status, 200);
  await waitFor(async () => (await readDatabase()).settings.telegramInbox.find(item => item.updateId === 7999)?.status === 'completed', 'numeric owner bootstrap');
  const ownerState = await readDatabase();
  assert.equal(ownerState.users.find(item => item.id === 'u_admin').telegramId, '100');
  assert.equal(ownerState.settings.facultyModule.applications.length, 0, 'env-owner must bypass onboarding');

  const firstResponse = await postUpdate(failingUpdate);
  assert.equal(firstResponse.response.status, 200);
  assert.equal(firstResponse.body.duplicate, false);
  await waitFor(async () => {
    const entry = (await readDatabase()).settings.telegramInbox?.find((item) => item.updateId === 8001);
    return entry?.status === 'retry' && entry.attempts === 1;
  }, 'failed update retry state');

  const secondResponse = await postUpdate(independentUpdate);
  assert.equal(secondResponse.response.status, 200);
  await waitFor(async () => {
    const entry = (await readDatabase()).settings.telegramInbox?.find((item) => item.updateId === 8002);
    return entry?.status === 'completed';
  }, 'independent chat completion');
  assert.equal((await readDatabase()).settings.teamChatId, undefined);

  await stopApp();
  appProcess = startApp();
  await waitForServer();
  await waitFor(async () => {
    const state = await readDatabase();
    const entry = state.settings.telegramInbox?.find((item) => item.updateId === 8001);
    return entry?.status === 'completed' && entry.attempts === 2 && state.settings.teamChatId === '-8001';
  }, 'retry completion after restart');

  const completedBeforeDuplicate = (await readDatabase()).settings.telegramInbox.find((item) => item.updateId === 8001);
  const duplicateResponse = await postUpdate(failingUpdate);
  assert.equal(duplicateResponse.response.status, 200);
  assert.equal(duplicateResponse.body.duplicate, true);
  const stateAfterDuplicate = await readDatabase();
  assert.equal(stateAfterDuplicate.settings.telegramInbox.filter((item) => item.updateId === 8001).length, 1);
  assert.equal(stateAfterDuplicate.settings.telegramInbox.find((item) => item.updateId === 8001).attempts, completedBeforeDuplicate.attempts);

  const invalidResponse = await postUpdate({ message: { text: '/help' } });
  assert.equal(invalidResponse.response.status, 400);
  assert.ok(telegramCalls.some((call) => call.path.endsWith('/sendMessage') && String(call.body.chat_id) === '100'));
  assert.ok(telegramCalls.some((call) => call.path.endsWith('/sendMessage') && String(call.body.chat_id) === '-8001'));
  const sqliteWarning = /^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\r?\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\r?\n/m;
  assert.match(serverErrors.replace(sqliteWarning, ''), /Telegram inbox update 8001 failed|^$/);

  // Exercise the actual ingress/commit/outbox path with an unbound private sender.
  let facultySequence = 9000;
  async function facultyUpdate(input, expectedStatus = 'completed') {
    const payload = { update_id: ++facultySequence, ...input };
    const result = await postUpdate(payload);
    assert.equal(result.response.status, 200);
    await waitFor(async () => (await readDatabase()).settings.telegramInbox.find(item => item.updateId === payload.update_id)?.status === expectedStatus, `faculty update ${expectedStatus}`);
    return payload;
  }
  const facultyMessage = text => ({ message: { message_id: facultySequence + 1, text, from: { id: 300, username: 'faculty_test' }, chat: { id: 300, type: 'private' } } });
  async function facultyPress(label, expectedStatus = 'completed') {
    const state = await readDatabase();
    const delivery = state.settings.notificationDeliveries.filter(item => item.category === 'faculty_registration').at(-1);
    const selected = delivery.replyMarkup.inline_keyboard.flat().find(item => item.text === label);
    assert.ok(selected, `Missing faculty button ${label}`);
    return facultyUpdate({ callback_query: { id: `faculty-${facultySequence}`, data: selected.callback_data,
      from: { id: 300, username: 'faculty_test' }, message: { chat: { id: 300, type: 'private' } } } }, expectedStatus);
  }
  await facultyUpdate(facultyMessage('/start'));
  assert.equal((await readDatabase()).settings.facultyModule.applications.length, 0);
  await facultyPress('Присоединиться от факультета');
  await facultyUpdate(facultyMessage('Иванов Иван'));
  await stopApp();
  appProcess = startApp();
  await waitForServer();
  await facultyUpdate(facultyMessage('/start'));
  assert.equal((await readDatabase()).settings.facultyModule.applications[0].step, 'faculty');
  await facultyPress('Тестовый факультет');
  await facultyPress('Световик');
  await stopApp();
  appProcess = startApp({ rejectFacultySubmit: true, pollIntervalMs: 60_000 });
  await waitForServer();
  const submitted = await facultyPress('Отправить заявку', 'retry');
  const failedSubmit = await readDatabase();
  assert.equal(failedSubmit.settings.facultyModule.applications[0].status, 'draft');
  assert.equal(failedSubmit.settings.facultyModule.applications[0].step, 'confirm');
  assert.equal(failedSubmit.settings.notificationDeliveries.some(item => item.dedupeKey === `faculty-bot:${submitted.update_id}`), false);
  assert.equal(failedSubmit.settings.idempotencyRecords.some(item => item.key === `faculty-bot:${submitted.update_id}`), false);
  assert.equal(telegramCalls.some(call => /\/send(?:Rich)?Message$/.test(call.path) && String(call.body.chat_id) === '300' && (call.body.rich_message?.html || call.body.text || '').includes('ожидает проверки')), false);
  assert.match(serverErrors, /Synthetic faculty submission persistence failure/);
  await stopApp();
  appProcess = startApp();
  await waitForServer();
  await waitFor(async () => (await readDatabase()).settings.telegramInbox.find(item => item.updateId === submitted.update_id)?.status === 'completed', 'submission retry after recovered persistence');
  const afterSubmit = await readDatabase();
  assert.equal(afterSubmit.users.length, 1, 'pending applicant must not become a User');
  assert.equal(afterSubmit.settings.facultyModule.applications[0].status, 'pending');
  const submissionVersion = afterSubmit.settings.facultyModule.applications[0].version;
  const replyCount = afterSubmit.settings.notificationDeliveries.filter(item => item.category === 'faculty_registration').length;
  assert.ok(telegramCalls.some(call => /\/send(?:Rich)?Message$/.test(call.path) && String(call.body.chat_id) === '300' && (call.body.rich_message?.html || call.body.text || '').includes('ожидает проверки')));
  await stopApp();
  // Rehearse restart after the effect+reply committed but before inbox completion.
  const restartState = JSON.parse(readFileSync(databasePath, 'utf8'));
  const interrupted = restartState.settings.telegramInbox.find(item => item.updateId === submitted.update_id);
  interrupted.status = 'retry';
  interrupted.availableAt = new Date(0).toISOString();
  await writeFile(databasePath, JSON.stringify(restartState));
  appProcess = startApp();
  await waitForServer();
  await waitFor(async () => (await readDatabase()).settings.telegramInbox.find(item => item.updateId === submitted.update_id)?.status === 'completed', 'faculty receipt replay after restart');
  const afterRestart = await readDatabase();
  assert.equal(afterRestart.settings.facultyModule.applications[0].version, submissionVersion);
  assert.equal(afterRestart.settings.facultyModule.applications[0].history.filter(item => item.action === 'submit').length, 1);
  assert.equal(afterRestart.settings.notificationDeliveries.filter(item => item.category === 'faculty_registration').length, replyCount);
  assert.equal((await fetch(`http://127.0.0.1:${appPort}/api/state`)).status, 401);
  // Real bot flow on disposable legacy users; only the fake Telegram transport is contacted.
  await stopApp();
  const scopedState = await readDatabase();
  scopedState.faculties.push({ id: 'other', name: 'Другой факультет' });
  scopedState.users.push({ id: 'faculty_scope', username: '@scope', telegramId: '400', realName: 'Scope Member', role: 'faculty_helper', registered: true, active: true, facultyId: 'faculty_test', competencies: [] });
  const scopedTask = { id: 'scope_task', version: 1, title: 'OWN SCOPED TASK', description: '', deadline: '31.12.30', assignedTo: ['faculty_scope'], creatorId: 'u_admin', facultyId: 'faculty_test', sow: '', tips: [], status: 'waiting', priority: 'normal' };
  scopedState.tasks.push(scopedTask, { ...scopedTask, id: 'foreign_scope', title: 'PRIVATE FOREIGN TASK', facultyId: 'other' }, { ...scopedTask, id: 'core_scope', title: 'PRIVATE CORE TASK', facultyId: undefined });
  await writeFile(databasePath, JSON.stringify(scopedState));
  appProcess = startApp();
  await waitForServer();
  const loginFields = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 100, username: 'admin' }) });
  const checkString = [...loginFields].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join('\n');
  const loginKey = crypto.createHmac('sha256', 'WebAppData').update('inbox-test-token').digest();
  loginFields.set('hash', crypto.createHmac('sha256', loginKey).update(checkString).digest('hex'));
  const scopedLogin = await fetch(`http://127.0.0.1:${appPort}/api/user/get-or-create`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' }, body: JSON.stringify({ initData: loginFields.toString() }) });
  assert.equal(scopedLogin.status, 200);
  const adminSession = scopedLogin.headers.get('set-cookie').split(';')[0];
  async function moveScope(facultyId) {
    const moved = await fetch(`http://127.0.0.1:${appPort}/api/faculty/user/update`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com', Cookie: adminSession }, body: JSON.stringify({ userId: 'faculty_scope', realName: 'Scope Member', username: '@scope', role: 'faculty_helper', facultyId, competencies: [] }) });
    assert.equal(moved.status, 200, await moved.text());
  }
  async function scopeText(text) {
    facultySequence++;
    const update = { update_id: facultySequence, message: { message_id: facultySequence, text, from: { id: 400, username: 'scope' }, chat: { id: 400, type: 'private' } } };
    const result = await postUpdate(update);
    assert.equal(result.response.status, 200);
    await waitFor(async () => (await readDatabase()).settings.telegramInbox.find(item => item.updateId === update.update_id)?.status === 'completed', 'scoped faculty bot step');
  }
  const lastScopeReply = () => telegramCalls.filter(call => String(call.body.chat_id) === '400' && call.path.endsWith('/sendMessage')).at(-1)?.body.text || '';
  await scopeText('/tasks');
  assert.match(lastScopeReply(), /OWN SCOPED TASK/);
  assert.doesNotMatch(lastScopeReply(), /PRIVATE FOREIGN|PRIVATE CORE/);
  await moveScope('other');
  await scopeText('1');
  assert.doesNotMatch(lastScopeReply(), /OWN SCOPED TASK/);
  await moveScope('faculty_test');
  await scopeText('/tasks'); await scopeText('1'); await scopeText('В работе');
  await moveScope('other');
  await scopeText('Подтвердить');
  assert.equal((await readDatabase()).tasks.find(task => task.id === 'scope_task').status, 'waiting');
  assert.doesNotMatch(lastScopeReply(), /OWN SCOPED TASK/);
  assert.equal(serverErrors.replace(sqliteWarning, ''), '');
  await stopApp();
  const stoppedState = JSON.parse(await readFile(databasePath, 'utf8'));
  assert.equal(stoppedState.settings.telegramInbox.find(item => item.updateId === 8001).status, 'completed');

  console.log('Telegram inbox integration verification passed: durable receipt, cross-chat progress, restart retry, duplicate suppression, faculty private onboarding and atomic submission/outbox replay.');
} finally {
  await stopApp();
  await new Promise((resolve) => fakeTelegram.close(resolve));
  if (path.resolve(tempRoot).startsWith(path.resolve(os.tmpdir()))) {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
