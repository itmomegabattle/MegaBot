import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const directory = await mkdtemp(path.join(os.tmpdir(), 'megabot-rich-meetings-'));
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
  competencies: [], faculties: [], meetings: [], tasks: [], messages: {}, availabilities: {},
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
async function post(route, payload) {
  const res = await fetch(origin + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  assert.equal(res.status, 200, route + ': ' + JSON.stringify(body));
  return { res, body };
}
function checkDeliveries(regex, requireRsvp) {
  const sent = calls.splice(0).filter(call => /^send(?:Rich)?Message$/.test(call.method));
  assert.deepEqual(sent.map(call => String(call.body.chat_id)).sort(), ['-900', '100', '200']);
  for (const call of sent) {
    assert.equal(call.method, 'sendRichMessage');
    assert.match(call.body.rich_message.html, regex);
    assert.equal(call.body.text, undefined);
    if (String(call.body.chat_id) === '-900') assert.equal(call.body.message_thread_id, 17);
    else if (requireRsvp) assert.ok(call.body.reply_markup.inline_keyboard.flat().some(button => button.callback_data?.startsWith('meeting_rsvp:')));
  }
  return sent;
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

  for (const [kind, heading] of [['meeting', 'Новое собрание!'], ['setup', 'Намечается монтаж\\)'], ['vibe', 'МегаОтдых']]) {
    const title = '*Тест <' + kind + '>*';
    const created = await post('/api/meeting', {
      kind, title, eventId: 'show', type: 'general', hostId: 'admin', date: '2030-01-02', time: '18:00',
      duration: 2, participants: 'all', description: 'Первая строка\n❗Дата: <не поле>',
    });
    const meetingId = created.body.meeting.id;
    const result = checkDeliveries(new RegExp('<h3>' + heading + '</h3><h1>\\*Тест &lt;' + kind + '&gt;\\*</h1>.*<h6>Подробности</h6><table>'), true);
    const html = result[0].body.rich_message.html;
    assert.doesNotMatch(html, /<th>(Тип|Блок|Тема)<\/th>/);
    if (kind === 'setup') assert.match(html, /<th>Мероприятие<\/th><td>Концерт &lt;финал&gt;<\/td>.*Пожалуйста, помогите/);
    else assert.match(html, /Первая строка<br>❗Дата: &lt;не поле&gt;/);

    await post('/api/meeting/update', { requesterId: 'admin', meetingId, time: '19:00', description: 'Текст <новый>' });
    const updated = checkDeliveries(/<h6>Что изменилось<\/h6><table>.*<th>Время<\/th><td>18:00 → 19:00<\/td>/, true);
    if (kind !== 'setup') assert.match(updated[0].body.rich_message.html, /<th>Описание<\/th>.*Стало: Текст &lt;новый&gt;/);
    await post('/api/meeting/update', { requesterId: 'admin', meetingId, time: '19:00', description: 'Текст <новый>' });
    assert.equal(calls.splice(0).filter(call => /^send(?:Rich)?Message$/.test(call.method)).length, 0);

    await post('/api/meeting/delete', { requesterId: 'admin', meetingId });
    checkDeliveries(/<h6>.*отмен[её]н.*<\/h6><table><tr><th>Название<\/th>.*<th>Дата<\/th>.*<th>Время<\/th><td>19:00<\/td>/i, false);
  }
  const saved = JSON.parse(await readFile(db, 'utf8'));
  const deliveries = saved.settings.notificationDeliveries;
  assert.equal(deliveries.length, 27);
  assert.ok(deliveries.every(delivery => delivery.status === 'sent' && delivery.richHtml.startsWith('<h')));
  assert.match(saved.messages.member[0].text, /\*Тип:\* Собрание/);
  console.log('All nine meeting variants sent as RichMessage to both private chats and the Important topic, with durable HTML.');
} finally {
  if (app.exitCode === null && app.signalCode === null) { app.kill(); await exit; }
  await new Promise(resolve => fakeTelegram.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
