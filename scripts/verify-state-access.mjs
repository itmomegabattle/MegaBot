import assert from 'node:assert/strict';
import { withoutSqliteWarning } from './sqlite-test-stderr.mjs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'megabot-state-access-'));
const databasePath = path.join(tempRoot, 'database.json');
const sessionPath = path.join(tempRoot, 'sessions.json');
const botToken = 'state-access-bot-token';
const sessionSecret = 'state-access-independent-secret-32-chars';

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
    query_id: `state-access-${user.id}`,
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

const telegramCalls = [];
let releaseCleanupDelete = () => {};
let cleanupDeleteEntered;
const cleanupDeleteHeld = new Promise(resolve => { cleanupDeleteEntered = resolve; });
let releaseOldProfileWriter = () => {};
let holdOldProfileWriter = false;
let releaseDraftText = () => {};
let draftTextEntered;
const draftTextHeld = new Promise(resolve => { draftTextEntered = resolve; });
let releaseBotStart = () => {};
let botStartEntered;
const botStartHeld = new Promise(resolve => { botStartEntered = resolve; });
let releaseBotOpen = () => {};
let botOpenEntered;
const botOpenHeld = new Promise(resolve => { botOpenEntered = resolve; });
let oldProfileWriterEntered;
const oldProfileWriterHeld = new Promise(resolve => { oldProfileWriterEntered = resolve; });
let releaseCompletionWriter = () => {};
let completionWriterEntered;
const completionWriterHeld = new Promise(resolve => { completionWriterEntered = resolve; });
let releaseScheduledSend = () => {};
let scheduledSendEntered;
const scheduledSendHeld = new Promise(resolve => { scheduledSendEntered = resolve; });
const sendsTelegramMessage = path => /\/send(?:Rich)?Message$/.test(path);
const telegramBodyText = body => body.rich_message?.html ?? body.text ?? '';
const fakeTelegram = http.createServer((req, res) => {
  let rawBody = '';
  req.on('data', chunk => { rawBody += chunk; });
  req.on('end', () => {
    const body = rawBody ? JSON.parse(rawBody) : {};
    telegramCalls.push({ path: req.url, body });
    if (sendsTelegramMessage(req.url) && String(body.chat_id) === '992042'
      && telegramCalls.filter(call => sendsTelegramMessage(call.path) && String(call.body.chat_id) === '992042').length === 1) {
      res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 60 } })); return;
    }
    if (req.url.endsWith('/deleteMessage') && String(body.chat_id) === '980001' && body.message_id === 900009876) {
      releaseDraftText = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: true })); } };
      draftTextEntered(); return;
    }
    if (req.url.endsWith('/answerCallbackQuery') && body.callback_query_id === 'bot-open-openrevoked') {
      releaseBotOpen = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: true })); } };
      botOpenEntered(); return;
    }
    if (req.url.endsWith('/answerCallbackQuery') && body.callback_query_id === 'bot-start-held') {
      releaseBotStart = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: true })); } };
      botStartEntered(); return;
    }
    if (sendsTelegramMessage(req.url) && String(body.chat_id) === '940002' && telegramBodyText(body).includes('Scheduled partial retry')
      && telegramCalls.filter(call => sendsTelegramMessage(call.path) && String(call.body.chat_id) === '940002' && telegramBodyText(call.body).includes('Scheduled partial retry')).length === 2) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error_code: 429, description: 'Synthetic reminder rate limit', parameters: { retry_after: 60 } }));
      return;
    }
    if (sendsTelegramMessage(req.url) && String(body.chat_id) === '920002' && telegramBodyText(body).includes('Scheduled late ack')
      && telegramCalls.filter(call => sendsTelegramMessage(call.path) && String(call.body.chat_id) === '920002' && telegramBodyText(call.body).includes('Scheduled late ack')).length === 2) {
      releaseScheduledSend = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length, chat: { id: body.chat_id } } })); } };
      scheduledSendEntered();
      return;
    }
    if (req.url.endsWith('/deleteMessage') && String(body.chat_id) === '200' && body.message_id === 900001234) {
      releaseCompletionWriter = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: true })); } };
      completionWriterEntered();
      return;
    }
    if (holdOldProfileWriter && req.url.endsWith('/setChatMenuButton') && String(body.chat_id) === '300') {
      holdOldProfileWriter = false;
      releaseOldProfileWriter = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: true })); } };
      oldProfileWriterEntered();
      return;
    }
    if (req.url.endsWith('/deleteMessage') && body.message_id === 903006) {
      releaseCleanupDelete = () => { if (!res.writableEnded) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, result: true })); } };
      cleanupDeleteEntered(); return;
    }
    if (req.url.endsWith('/deleteMessage') && body.message_id === 903001 && telegramCalls.filter(c => c.path.endsWith('/deleteMessage') && c.body.message_id === 903001).length === 1) {
      res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 120 } })); return;
    }
    if (req.url.endsWith('/deleteMessage') && body.message_id === 903002) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: message can't be deleted" })); return;
    }
    if (req.url.endsWith('/deleteMessage') && body.message_id === 903003) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message to delete not found' })); return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: req.url.endsWith('/getMe')
      ? { id: 999, is_bot: true, username: 'state_access_test_bot' }
      : /\/send(?:Rich)?Message$/.test(req.url) ? { message_id: telegramCalls.length, chat: { id: body.chat_id } } : true }));
  });
});

await new Promise((resolve) => fakeTelegram.listen(0, '127.0.0.1', resolve));
const telegramPort = fakeTelegram.address().port;

const users = [
  { id: 'u_admin', telegramId: '100', username: '@admin', realName: 'Администратор', role: 'admin', birthday: '15.04.1998', facultyId: '' },
  { id: 'u_member', telegramId: '200', username: '@member', realName: 'Участник', role: 'organizer', birthday: '09.11.2000', facultyId: '' },
  { id: 'u_faculty_a', telegramId: '300', username: '@faculty_a', realName: 'Факультет А', role: 'faculty_responsible', birthday: '03.06.2001', facultyId: 'fac_a' },
  { id: 'u_unknown', telegramId: '500', username: '@unknown', realName: 'Unknown', role: 'unexpected', facultyId: '' },
  { id: 'u_faculty_b', telegramId: '400', username: '@faculty_b', realName: 'Факультет Б', role: 'faculty_helper', birthday: '04.07.2002', facultyId: 'fac_b' },
  { id: 'u_faculty_workflow', telegramId: '888888', username: '@faculty_workflow', realName: 'Workflow Member', role: 'faculty_helper', facultyId: 'fac_a' },
].map((user) => ({
  ...user,
  avatarSeed: user.id,
  registered: true,
  competencies: ['Дизайн'],
  primaryCompetency: 'Дизайн',
  joinedAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-09-22T12:00:00.000Z',
}));

const pendingApplications = Array.from({ length: 3 }, (_, index) => {
  const at = `2020-01-0${index + 1}T09:00:00.000Z`;
  return { id: `fa_queue_${index}`, telegramId: String(600 + index), username: `@queue_${index}`, realName: `Участник Очереди ${String.fromCharCode(1040 + index)}`,
    facultyId: 'fac_b', primaryRoleId: 'fr_design', status: 'pending', step: 'confirm', version: 5,
    createdAt: at, updatedAt: at, expiresAt: '2030-01-01T09:00:00.000Z',
    history: ['start', 'edit', 'edit', 'edit', 'submit'].map((action, offset) => ({ action, actorId: `telegram:${600 + index}`, at, version: offset + 1 })) };
});

await writeFile(databasePath, JSON.stringify({
  capabilities: { durableBroadcasts: true }, // Stored/legacy data cannot enable deferred capabilities.
  users,
  faculties: [{ id: 'fac_a', name: 'Факультет А' }, { id: 'fac_b', name: 'Факультет Б' }],
  facultyCompetencies: ['Дизайн'],
  competencies: ['Дизайн'],
  availabilities: {
    u_admin: { userId: 'u_admin', weekStart: '2026-09-21', updatedAt: '2026-09-22T00:00:00.000Z', slots: { 0: [18] } },
    u_member: { userId: 'u_member', weekStart: '2026-09-21', updatedAt: '2026-09-22T00:00:00.000Z', slots: { 0: [19] } },
    u_faculty_a: { userId: 'u_faculty_a', weekStart: '2026-09-21', updatedAt: '2026-09-22T00:00:00.000Z', slots: { 0: [20] } },
  },
  meetings: [{ id: 'meeting_1', title: 'Встреча', type: 'general', date: '30.09.26', time: '18:00', duration: 1, hostId: 'u_admin', participants: 'all', status: 'scheduled', googleCalendarEventId: 'internal-calendar-id' }],
  events: [],
  tasks: [
    ...['time', 'custom', 'comment'].map(stage => ({ id: `task_complete_race_${stage}`, version: 1, title: `Legacy completion ${stage}`, description: '', deadline: '31.12.30', assignedTo: ['u_member'], creatorId: 'u_admin', facultyId: 'fac_a', sow: '', tips: [], status: 'waiting', priority: 'normal' })),
    { id: 'task_workflow', version: 1, title: 'OLD WORKFLOW TITLE', description: '', deadline: '31.12.30', assignedTo: ['u_faculty_workflow'], creatorId: 'u_admin', facultyId: 'fac_a', sow: '', tips: [], status: 'waiting', priority: 'normal', facultyWorkflow: { schema: 1, phase: 'new', history: [] } },
    { id: 'task_a', title: 'Задача А', description: 'Только факультету А', deadline: '30.09.26', assignedTo: ['u_faculty_a'], creatorId: 'u_admin', competency: 'Дизайн', competencies: ['Дизайн'], sow: '', tips: [], status: 'assigned', priority: 'normal', facultyId: 'fac_a', reminders: [{ id: 'reminder_1', type: 'before_deadline', value: 1, unit: 'days', sentAt: '2026-09-21T00:00:00.000Z', lastSentAt: '2026-09-21T00:00:00.000Z' }], assigneeNotes: { u_faculty_a: { executor: 'Моя заметка' }, u_admin: { coordinator: 'Скрытая заметка' } }, completionComments: {} },
    { id: 'task_b', title: 'Задача Б', description: 'Только факультету Б', deadline: '30.09.26', assignedTo: ['u_faculty_b', 'u_faculty_a'], creatorId: 'u_admin', competency: 'Дизайн', competencies: ['Дизайн'], sow: '', tips: [], status: 'assigned', priority: 'normal', facultyId: 'fac_b', assigneeNotes: {}, completionComments: {} },
    { id: 'task_legacy_all', title: 'Legacy shared task', description: '', deadline: '30.09.26', assignedTo: ['u_faculty_a', 'u_faculty_b'], creatorId: 'u_admin', competency: 'Design', sow: '', tips: [], status: 'assigned', priority: 'normal', facultyId: 'all', assigneeNotes: { u_faculty_a: { executor: 'Own' }, u_faculty_b: { executor: 'Private B' } }, completionComments: { u_faculty_a: 'Own result', u_faculty_b: 'Private result B' } },
    { id: 'task_core', title: 'Задача команды', description: 'Не для факультета', deadline: '30.09.26', assignedTo: ['u_member', 'u_faculty_a'], creatorId: 'u_admin', competency: 'Дизайн', competencies: ['Дизайн'], sow: '', tips: [], status: 'assigned', priority: 'normal', assigneeNotes: {}, completionComments: {} },
  ],
  messages: {
    u_admin: [{ id: 'admin_message', userId: 'u_admin', sender: 'bot', text: 'Админу', timestamp: '2026-09-22T00:00:00.000Z' }],
    u_member: [{ id: 'member_message', userId: 'u_member', sender: 'bot', text: 'Участнику', timestamp: '2026-09-22T00:00:00.000Z' }],
    u_faculty_a: [{ id: 'faculty_message', userId: 'u_faculty_a', sender: 'bot', text: 'Факультету', timestamp: '2026-09-22T00:00:00.000Z' }],
  },
  settings: {
    facultyModule: { version: 1, roleCatalog: [{ id: 'fr_design', label: 'Дизайн', active: true, version: 1 }], applications: [...pendingApplications,
      { id: 'fa_queue_draft', telegramId: '609', realName: 'Секретный Черновик', status: 'draft', step: 'name', version: 1,
        createdAt: '2020-01-01T09:00:00.000Z', updatedAt: '2020-01-01T09:00:00.000Z', expiresAt: '2030-01-01T09:00:00.000Z',
        history: [{ action: 'start', actorId: 'telegram:609', at: '2020-01-01T09:00:00.000Z', version: 1 }] }], accessByUser: {} },
    availabilityWeekCount: 3,
    availabilityActiveDays: [0, 1, 2, 3, 4],
    availabilityStartHour: 17,
    availabilityEndHour: 23,
    teamChatId: '-100-secret',
    teamImportantThreadId: 77,
    pendingImportantNotifications: [{ id: 'queued', text: 'Внутренняя очередь', silent: false, createdAt: '2026-09-22T00:00:00.000Z', attempts: 1 }],
    notificationDeliveries: [{
      id: 'failed-delivery', dedupeKey: 'failed-delivery', category: 'test', chatId: '200', text: 'Проверка',
      disableNotification: false, disableWebPagePreview: true, intendedAt: '2026-09-22T00:00:00.000Z',
      availableAt: '2026-09-22T00:00:00.000Z', status: 'failed', attempts: 1,
      lastErrorCode: '403', lastErrorMessage: 'Forbidden', updatedAt: '2026-09-22T00:00:00.000Z',
    }],
    databaseRevision: 42,
  },
}, null, 2));

const port = await freePort();
const faultPreload = path.join(tempRoot, 'reject-decision.cjs');
const accessFaultMarker = path.join(tempRoot, 'access-fault');
await writeFile(faultPreload, `
const fs = require('node:fs');
const rename = fs.renameSync;
const report = console.error;
console.error = (...args) => {
  if (args.length === 2 && args[0] === 'Error writing database file:' && args[1] instanceof Error
    && args[1].message === 'Synthetic decision persistence failure') {
    report('{"event":"synthetic_decision_write_rejected"}');
  } else if (args.length === 2 && /^Telegram inbox update [0-9]+ failed:$/.test(args[0]) && args[1]?.status === 503
    && fs.existsSync(process.env.ACCESS_FAULT_MARKER) && fs.readFileSync(process.env.ACCESS_FAULT_MARKER, 'utf8') === 'draftcommit') {
    report('{"event":"synthetic_bot_draft_commit_rejected"}');
  } else report(...args);
};
fs.renameSync = function(source, destination) {
  const accessFault = fs.existsSync(process.env.ACCESS_FAULT_MARKER) ? fs.readFileSync(process.env.ACCESS_FAULT_MARKER, 'utf8') : '';
  if (accessFault === 'session' && destination === process.env.SESSION_FILE) throw new Error('Synthetic session persistence failure');
  if (accessFault === 'database' && destination === process.env.DB_FILE) throw new Error('Synthetic decision persistence failure');
  if (destination === process.env.DB_FILE) {
    const state = JSON.parse(fs.readFileSync(source, 'utf8'));
    if (accessFault === 'draftcommit' && state.tasks.some(task => task.id === 'task_bot_dialogue' && task.facultyWorkflow?.phase === 'review'
      && !task.facultyWorkflow.drafts?.u_bot_dialogue)) throw new Error('Synthetic decision persistence failure');
    if (state.settings?.facultyModule?.applications.some(item => item.id === 'fa_queue_2' && item.status === 'approved')) {
      throw new Error('Synthetic decision persistence failure');
    }
  }
  return rename.apply(this, arguments);
};
`);
// The IPC listener exists only in this isolated child harness, never in the
// production bundle. Fresh fixture writes use the real compiled atomic writer.
const childHarness = `
const runtime = require(${JSON.stringify(path.join(repoRoot, 'dist', 'server.cjs'))});
const { mutateDatabaseAtomically, loadDatabase } = runtime;
const RealDate = Date;
process.on('message', message => {
  if (['verify-calendar-setup', 'verify-calendar-change'].includes(message?.kind)) {
    const index = ['success', 'revoke', 'binding', 'aba', 'event'].indexOf(message.mode);
    const taskId = 'calendar_' + message.mode;
    try {
      mutateDatabaseAtomically(state => {
        if (message.kind === 'verify-calendar-change') {
          const user = state.users.find(user => user.id === 'u_' + taskId + '_1'), access = state.settings.facultyModule.accessByUser[user.id];
          if (message.mode === 'binding') user.telegramId = '999994';
          else if (message.mode === 'event') runtime.applyFacultyTaskCommand(state, 'u_member', 'calendar-new-event', { type: 'deadline', taskId, expectedVersion: 2, deadline: '2031-01-02' });
          else { access.status = message.mode === 'revoke' ? 'revoked' : 'approved'; access.version += message.mode === 'aba' ? 2 : 1; }
          return;
        }
        const roleId = state.settings.facultyModule.roleCatalog.find(role => role.active).id;
        const assignedTo = [0, 1].map(i => {
          const id = 'u_' + taskId + '_' + i;
          state.users.push({ id, role: 'faculty_helper', facultyId: 'fac_a', telegramId: String(994001 + index * 10 + i), username: '@' + id, realName: id, avatarSeed: id, registered: true, active: true });
          state.settings.facultyModule.accessByUser[id] = { userId: id, facultyId: 'fac_a', roleIds: [roleId], primaryRoleId: roleId, status: 'approved', source: 'admin', version: 1, decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
          return id;
        });
        state.tasks.push({ id: taskId, title: 'MF08 calendar ' + message.mode, description: 'Описание', creatorId: 'u_member', deadline: '2026-10-28', facultyId: 'fac_a', assignedTo, status: 'waiting', priority: 'normal', sow: '', tips: [], version: 1, facultyWorkflow: { schema: 1, phase: 'new', history: [] } });
      });
      process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '1000';
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind === 'verify-cleanup-fixture') {
    mutateDatabaseAtomically(state => {
      if (message.concurrent) { state.users.find(u => u.id === 'u_mf_query').realName = 'Cleanup concurrent preserved'; return; }
      if (message.held) {
        const source = state.settings.notificationDeliveries.find(d => d.id === 'cleanup-903001');
        state.settings.notificationDeliveries.push({ ...structuredClone(source), id: 'cleanup-held', telegramMessageId: 903006, telegramDeletedAt: undefined }); return;
      }
      if (message.retry) {
        state.settings.notificationDeliveries.find(d => d.id === 'cleanup-903001').telegramDeleteRetryAt = '2020-01-01T00:00:00.000Z'; return;
      }
      const source = state.settings.notificationDeliveries.find(d => d.category === 'faculty_task' && d.status === 'sent');
      for (const messageId of [903001, 903002, 903003, 903004, 903005]) state.settings.notificationDeliveries.push({ ...structuredClone(source), id: 'cleanup-' + messageId,
        status: messageId === 903005 ? 'unknown' : 'sent', telegramMessageId: messageId, telegramDeletedAt: undefined, telegramDeleteAbandonedAt: undefined, telegramDeleteRetryAt: undefined,
        sentAt: new Date(Date.now() - (messageId === 903004 ? 49 : 47.5) * 3600000).toISOString() });
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-mf-query-setup') {
    mutateDatabaseAtomically(state => {
      const id = 'u_mf_query', roleId = state.settings.facultyModule.roleCatalog.find(role => role.active).id;
      state.users.push({ id, role: 'faculty_helper', facultyId: 'fac_a', telegramId: '993001', username: '@mf_query', realName: 'MF query member', avatarSeed: id, registered: true, active: true });
      state.settings.facultyModule.accessByUser[id] = { userId: id, facultyId: 'fac_a', roleIds: [roleId], primaryRoleId: roleId, status: 'approved', source: 'admin', version: 1, decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
      for (let i = 0; i < 56; i++) {
        const task = { id: 'mf_query_' + i, title: 'MF07 query ' + i, description: 'Общее описание', deadline: i === 1 ? '2020-01-01' : '2030-12-31', creatorId: 'u_member', facultyId: i === 55 ? undefined : i % 2 ? 'fac_b' : 'fac_a', assignedTo: [id], priority: 'normal', status: 'waiting', sow: '', tips: [], version: 1, createdAt: '2026-01-01T00:00:00.000Z', assigneeNotes: { [id]: { executor: 'PRIVATE MF07 NOTES' } } };
        if (i === 0) { task.facultyWorkflow = { schema: 1, phase: 'new', history: [] }; }
        state.tasks.push(task);
      }
      runtime.applyFacultyTaskCommand(state, id, 'mf-query-start', { type: 'start', taskId: 'mf_query_0', expectedVersion: 1 });
      runtime.applyFacultyTaskCommand(state, id, 'mf-query-submit', { type: 'submit', taskId: 'mf_query_0', expectedVersion: 2, text: 'PRIVATE MF07 RESULT', link: 'https://example.com/private-mf07' });
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-persisted-state') {
    // Same-process synchronous disk read cannot overlap the atomic rename on Windows.
    process.send({ kind: message.kind, ok: true, value: JSON.parse(require('node:fs').readFileSync(process.env.DB_FILE, 'utf8')) }); return;
  }
  if (['verify-batch-setup', 'verify-batch-change', 'verify-batch-read', 'verify-batch-retry-due'].includes(message?.kind)) {
    try {
      if (message.kind === 'verify-batch-read') {
        process.send({ kind: message.kind, ok: true, value: loadDatabase() }); return;
      }
      mutateDatabaseAtomically(state => {
        if (message.kind === 'verify-batch-retry-due') {
          for (const delivery of state.settings.notificationDeliveries.filter(item => item.recipientId === 'u_batch_retry_1' && item.status === 'retry')) delivery.availableAt = '2020-01-01T00:00:00.000Z';
          return;
        }
        if (message.kind === 'verify-batch-change') {
          const user = state.users.find(item => item.id === message.userId);
          const access = state.settings.facultyModule.accessByUser[user.id];
          if (message.mode === 'binding') user.telegramId = '999991';
          else if (message.mode === 'revoke') { access.status = 'revoked'; access.version++; }
          else { access.version += 2; }
          for (const notice of state.settings.notificationDeliveries.filter(item => item.recipientId === user.id && item.status === 'sending')) {
            notice.text = 'PRIVATE ASSIGNMENT POISON'; notice.messageThreadId = 123;
            notice.replyMarkup = { inline_keyboard: [[{ text: 'PRIVATE', url: 'https://example.com/private' }]] };
          }
          return;
        }
        for (let i = 0; i < 6; i++) if (!state.faculties.some(item => item.id === 'batch_f' + i)) state.faculties.push({ id: 'batch_f' + i, name: 'Batch faculty ' + i });
        const roleId = state.settings.facultyModule.roleCatalog.find(role => role.active).id;
        const count = message.mode === 'five' ? 6 : 2;
        const index = ['five', 'revoke', 'binding', 'aba', 'retry'].indexOf(message.mode);
        for (let i = 0; i < count; i++) {
          const id = 'u_batch_' + message.mode + '_' + i, facultyId = 'batch_f' + (message.mode === 'five' ? Math.max(0, i - 1) : 0);
          state.users.push({ id, facultyId, telegramId: i < 2 ? String(992001 + index * 10 + i) : undefined, username: '@' + id, realName: id, avatarSeed: id, role: 'faculty_helper', registered: true, active: true });
          state.settings.facultyModule.accessByUser[id] = { userId: id, facultyId, roleIds: [roleId], primaryRoleId: roleId, version: 1, status: 'approved', source: 'admin', decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
        }
      });
      process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '1000';
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind === 'verify-discussion-setup') {
    mutateDatabaseAtomically(state => {
      state.users.push({ id: 'u_http_other_faculty', telegramId: '960013', username: '@http_other_faculty', realName: 'Other participant', avatarSeed: 'other', role: 'faculty_helper', facultyId: 'fac_a', active: true, registered: true });
      const task = state.tasks.find(task => task.id === 'task_http_result'); task.assignedTo.push('u_http_other_faculty'); task.version++;
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (['verify-bot-dialogue-revoke', 'verify-bot-dialogue-restore', 'verify-bot-dialogue-retry'].includes(message?.kind)) {
    mutateDatabaseAtomically(state => {
      if (message.kind === 'verify-bot-dialogue-retry') {
        state.settings.telegramInbox.find(item => item.payload.callback_query?.id === 'dialogue-durable-fault').availableAt = '2020-01-01T00:00:00.000Z';
      } else {
        const access = state.settings.facultyModule.accessByUser.u_bot_dialogue;
        access.status = message.kind === 'verify-bot-dialogue-revoke' ? 'revoked' : 'approved'; access.version++;
      }
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-bot-dialogue-cleanup') {
    mutateDatabaseAtomically(state => { state.tasks = state.tasks.filter(task => task.id !== 'task_bot_dialogue'); });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-bot-dialogue-setup') {
    mutateDatabaseAtomically(state => {
      state.users.push({ id: 'u_bot_dialogue', telegramId: '980001', username: '@bot_dialogue', realName: 'Dialogue', avatarSeed: 'd', role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_a' });
      const roleId = state.settings.facultyModule.roleCatalog[0].id;
      state.settings.facultyModule.accessByUser.u_bot_dialogue = { userId: 'u_bot_dialogue', facultyId: 'fac_a', roleIds: [roleId], primaryRoleId: roleId, status: 'approved', source: 'admin', version: 1, decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
      state.tasks.push({ id: 'task_bot_dialogue', version: 1, title: 'Bot dialogue', description: '', deadline: '01.01.30', assignedTo: ['u_bot_dialogue'], creatorId: 'u_member', facultyId: 'fac_a', sow: '', tips: [], status: 'waiting', priority: 'normal', facultyWorkflow: { schema: 1, phase: 'new', history: [] } });
      runtime.applyFacultyTaskCommand(state, 'u_bot_dialogue', 'dialogue-start', { type: 'start', taskId: 'task_bot_dialogue', expectedVersion: 1 });
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-bot-clock') {
    global.Date = message.expired ? class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [RealDate.now() + 16 * 60_000])); }
      static now() { return RealDate.now() + 16 * 60_000; }
    } : RealDate;
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (['verify-bot-start-setup', 'verify-bot-start-change'].includes(message?.kind)) {
    const index = ['success', 'stale', 'revoked', 'expiry', 'actor', 'openrevoked'].indexOf(message.mode);
    if (index < 0) { process.send({ kind: message.kind, ok: false, error: 'Bad bot case' }); return; }
    const id = 'u_bot_start_' + message.mode;
    mutateDatabaseAtomically(state => {
      if (message.kind === 'verify-bot-start-setup') {
        state.users.push({ id, telegramId: String(970001 + index), username: '@bot_start_' + message.mode, realName: 'Bot start', avatarSeed: id, role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_a' });
        const roleId = state.settings.facultyModule.roleCatalog[0].id;
        state.settings.facultyModule.accessByUser[id] = { userId: id, facultyId: 'fac_a', roleIds: [roleId], primaryRoleId: roleId, status: 'approved', source: 'admin', version: 1, decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
        state.tasks.push({ id: 'task_bot_start_' + message.mode, version: 1, title: 'Bot start', description: '', deadline: '01.01.30', assignedTo: [id], creatorId: 'u_admin', facultyId: 'fac_a', sow: '', tips: [], status: 'waiting', priority: 'normal', facultyWorkflow: { schema: 1, phase: 'new', history: [] } });
      } else if (message.mode === 'stale') state.tasks.find(task => task.id === 'task_bot_start_stale').version++;
      else { const access = state.settings.facultyModule.accessByUser[id]; access.status = 'revoked'; access.version++; }
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-http-result-cleanup') {
    // This isolated synthetic completed Task would otherwise change the later
    // legacy-only archive fixture's target set. Its workflow was asserted above.
    mutateDatabaseAtomically(state => { state.tasks = state.tasks.filter(task => task.id !== 'task_http_result'); });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-http-result-setup') {
    mutateDatabaseAtomically(state => {
      state.users.push({ id: 'u_http_other_core', telegramId: '960012', username: '@http_other_core', realName: 'Other core', avatarSeed: 'other', role: 'organizer', active: true, registered: true });
      const task = structuredClone(state.tasks.find(task => task.id === 'task_workflow'));
      task.id = 'task_http_result'; task.creatorId = 'u_member'; task.version = 1;
      task.status = 'waiting'; task.facultyWorkflow = { schema: 1, phase: 'new', history: [] };
      state.tasks.push(task);
      runtime.applyFacultyTaskCommand(state, 'u_faculty_workflow', 'http-result-start', { type: 'start', taskId: task.id, expectedVersion: 1 });
    });
    process.send({ kind: message.kind, ok: true }); return;
  }
  if (message?.kind === 'verify-workflow-flush') {
    runtime.flushTaskNotificationOutbox().then(() => process.send({ kind: message.kind, ok: true }), error => process.send({ kind: message.kind, ok: false, error: error.message }));
    return;
  }
  if (['verify-workflow-intent-setup', 'verify-workflow-intent-pending', 'verify-workflow-intent-change'].includes(message?.kind)) {
    const index = ['revocation', 'binding', 'event', 'comment'].indexOf(message.mode);
    const prefix = 'u_intent_' + message.mode;
    const taskId = 'task_intent_' + message.mode;
    if (index < 0) { process.send({ kind: message.kind, ok: false, error: 'Unknown workflow case' }); return; }
    if (message.kind === 'verify-workflow-intent-pending') {
      process.send({ kind: message.kind, ok: true, value: loadDatabase().settings.notificationDeliveries.find(item => item.category === 'faculty_task' && item.recipientId === prefix + '_b' && item.status === 'sending') });
      return;
    }
    try {
      mutateDatabaseAtomically(state => {
        if (message.kind === 'verify-workflow-intent-setup') {
          state.users.push(...['a', 'b'].map((suffix, i) => ({ id: prefix + '_' + suffix, telegramId: String(950001 + index * 10 + i), username: '@intent_' + message.mode + suffix, realName: 'Intent ' + suffix, avatarSeed: suffix, role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_a' })));
          const roleId = state.settings.facultyModule.roleCatalog[0].id;
          state.settings.facultyModule.accessByUser[prefix + '_b'] = { userId: prefix + '_b', facultyId: 'fac_a', roleIds: [roleId], primaryRoleId: roleId, status: 'approved', source: 'admin', version: 1, decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
          state.tasks.push({ id: taskId, version: 1, title: 'Workflow intent ' + message.mode, description: '', deadline: '01.01.30', assignedTo: [prefix + '_a', prefix + '_b'], creatorId: 'u_admin', facultyId: 'fac_a', sow: '', tips: [], status: 'waiting', priority: 'normal', facultyWorkflow: { schema: 1, phase: 'new', history: [] } });
          runtime.applyFacultyTaskCommand(state, prefix + '_a', 'intent-start-' + message.mode, { type: 'start', taskId, expectedVersion: 1 });
          runtime.applyFacultyTaskCommand(state, prefix + '_a', 'intent-submit-' + message.mode, { type: 'submit', taskId, expectedVersion: 2, text: 'PRIVATE WORKFLOW RESULT', link: 'https://example.com/private-result' });
          runtime.applyFacultyTaskCommand(state, 'u_admin', 'intent-return-' + message.mode, { type: 'return', taskId, expectedVersion: 3, expectedSubmissionVersion: 1, reason: 'PRIVATE WORKFLOW REASON' });
          // Stored text/markup are not trusted at the final boundary.
          for (const delivery of state.settings.notificationDeliveries.filter(item => item.category === 'faculty_task' && item.recipientId.startsWith(prefix))) {
            delivery.text = 'PRIVATE POISONED PAYLOAD'; delivery.messageThreadId = 123;
            delivery.replyMarkup = { inline_keyboard: [[{ text: 'PRIVATE', url: 'https://example.com/private' }]] };
          }
        } else if (message.mode === 'revocation') {
          const access = state.settings.facultyModule.accessByUser[prefix + '_b']; access.status = 'revoked'; access.version++;
        } else if (message.mode === 'binding') {
          state.users.find(user => user.id === prefix + '_b').telegramId = '959999';
        } else {
          runtime.applyFacultyTaskCommand(state, prefix + '_a', 'intent-resubmit', { type: 'submit', taskId, expectedVersion: 4, text: 'PRIVATE NEW RESULT' });
        }
      });
      process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '1000';
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind === 'verify-archive-workflow-setup') {
    try {
      mutateDatabaseAtomically(state => {
        const task = structuredClone(state.tasks.find(task => task.id === 'task_workflow'));
        task.id = 'task_workflow_closed_archive'; task.version++;
        task.status = 'cancelled'; task.cancelledBy = 'u_admin'; task.cancelledAt = new Date().toISOString();
        state.tasks.push(task);
      });
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind === 'verify-partial-setup') {
    mutateDatabaseAtomically(state => {
      for (const task of state.tasks.filter(task => task.id.startsWith('task_scheduled_') || task.id.startsWith('task_prefetch_'))) { task.reminders = []; task.version++; }
      state.users.push(...['a', 'b'].map((suffix, index) => ({ id: 'u_partial_' + suffix, telegramId: String(940001 + index), username: '@partial_' + suffix, realName: 'Partial ' + suffix, avatarSeed: suffix, role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_' + suffix })));
      state.tasks.push({ id: 'task_partial_retry', version: 1, title: 'Scheduled partial retry', description: '', deadline: '01.01.20', assignedTo: ['u_partial_a', 'u_partial_b'], creatorId: 'u_admin', facultyId: 'all', sow: '', tips: [], status: 'waiting', priority: 'normal', reminders: ['r1', 'r2'].map(id => ({ id, type: 'before_deadline', value: 1, unit: 'days' })) });
    });
    process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '0';
    process.send({ kind: message.kind, ok: true });
    return;
  }
  if (message?.kind === 'verify-partial-ready') {
    try {
      mutateDatabaseAtomically(state => {
        const delivery = state.settings.notificationDeliveries.find(delivery => delivery.recipientId === 'u_partial_b' && delivery.status === 'retry' && delivery.text.includes('Scheduled partial retry'));
        if (!delivery) throw new Error('Expected partial retry delivery');
        delivery.availableAt = '2020-01-01T00:00:00.000Z';
      });
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (['verify-prefetch-setup', 'verify-prefetch-pending', 'verify-prefetch-change'].includes(message?.kind)) {
    const index = ['revocation', 'binding', 'cycle'].indexOf(message.mode);
    if (index < 0) { process.send({ kind: message.kind, ok: false, error: 'Unknown prefetch case' }); return; }
    const prefix = 'u_prefetch_' + message.mode;
    const taskId = 'task_prefetch_' + message.mode;
    if (message.kind === 'verify-prefetch-pending') {
      const delivery = loadDatabase().settings.notificationDeliveries.find(delivery => delivery.category === 'task_reminder' && delivery.recipientId === prefix + '_b' && delivery.status === 'sending');
      process.send({ kind: message.kind, ok: true, value: delivery });
      return;
    }
    try {
      mutateDatabaseAtomically(state => {
        if (message.kind === 'verify-prefetch-setup') {
          for (const task of state.tasks.filter(task => task.id.startsWith('task_scheduled_') || task.id.startsWith('task_prefetch_'))) { task.reminders = []; task.version++; }
          state.users.push(...['a', 'b'].map((suffix, userIndex) => ({ id: prefix + '_' + suffix, telegramId: String(930001 + index * 10 + userIndex), username: '@prefetch_' + message.mode + suffix, realName: 'Prefetch ' + suffix, avatarSeed: suffix, role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_' + suffix })));
          const roleId = state.settings.facultyModule.roleCatalog[0].id;
          state.settings.facultyModule.accessByUser[prefix + '_b'] = { userId: prefix + '_b', facultyId: 'fac_b', roleIds: [roleId], primaryRoleId: roleId, status: 'approved', source: 'admin', version: 1, decidedBy: 'u_admin', decidedAt: new Date().toISOString() };
          state.tasks.push({ id: taskId, version: 1, title: 'Prefetch ' + message.mode, description: '', deadline: '01.01.20', assignedTo: [prefix + '_a', prefix + '_b'], creatorId: 'u_admin', facultyId: 'all', sow: '', tips: [], status: 'waiting', priority: 'normal', reminders: [{ id: 'r', type: 'before_deadline', value: 1, unit: 'days' }] });
        } else if (message.mode === 'revocation') {
          const access = state.settings.facultyModule.accessByUser[prefix + '_b'];
          access.status = 'revoked'; access.version++;
        } else if (message.mode === 'binding') {
          state.users.find(user => user.id === prefix + '_b').telegramId = '939999';
        } else {
          state.tasks.find(task => task.id === taskId).reminders[0].sentAt = '2026-10-25T18:00:00.000Z';
        }
      });
      process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '1000';
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind === 'verify-scheduled-setup') {
    mutateDatabaseAtomically(state => {
      state.users.push(...['a', 'b'].map((suffix, index) => ({ id: 'u_scheduled_' + suffix, telegramId: String(920001 + index), username: '@scheduled_' + suffix, realName: 'Scheduled ' + suffix, avatarSeed: suffix, role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_' + suffix })));
      for (const variant of ['late', 'success']) state.tasks.push({ id: 'task_scheduled_' + variant, version: 1, title: variant === 'late' ? 'Scheduled late ack' : 'Scheduled success ack', description: '', deadline: '01.01.20', assignedTo: ['u_scheduled_a', 'u_scheduled_b'], creatorId: 'u_admin', facultyId: 'all', sow: '', tips: [], status: 'waiting', priority: 'normal', reminders: ['r1', 'r2'].map(id => ({ id, type: 'before_deadline', value: 1, unit: 'days' })) });
    });
    process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '0';
    process.send({ kind: message.kind, ok: true });
    return;
  }
  if (message?.kind === 'verify-scheduled-run') {
    runtime.runTaskRemindersOnce().then(() => process.send({ kind: message.kind, ok: true }), error => process.send({ kind: message.kind, ok: false, error: error.message }));
    return;
  }
  if (message?.kind === 'verify-scheduled-advance-cycle') {
    mutateDatabaseAtomically(state => {
      const task = state.tasks.find(task => task.id === 'task_scheduled_late');
      task.reminders[1].sentAt = '2026-10-25T18:00:00.000Z';
      task.version++;
    });
    process.send({ kind: message.kind, ok: true });
    return;
  }
  if (message?.kind === 'verify-reminder-pending') {
    const delivery = loadDatabase().settings.notificationDeliveries.find(delivery => delivery.category === 'task_reminder' && delivery.recipientId === 'u_reminder_b' && delivery.status === 'sending');
    process.send({ kind: message.kind, ok: true, value: delivery });
    return;
  }
  if (message?.kind === 'verify-reminder-throttle') {
    mutateDatabaseAtomically(state => {
      state.users.push(...['a', 'b'].map((suffix, index) => ({ id: 'u_reminder_' + suffix, telegramId: String(910001 + index), username: '@reminder_' + suffix, realName: 'Reminder ' + suffix, avatarSeed: suffix, role: 'faculty_helper', registered: true, active: true, facultyId: 'fac_' + suffix })));
      state.tasks.push({ id: 'task_reminder_race', version: 1, title: 'Reminder race privacy', description: '', deadline: '31.12.30', assignedTo: ['u_reminder_a', 'u_reminder_b'], creatorId: 'u_admin', facultyId: 'all', sow: '', tips: [], status: 'waiting', priority: 'normal', assigneeNotes: { u_reminder_a: { executor: 'Private A reminder' }, u_reminder_b: { executor: 'Private B reminder' } } });
    });
    process.env.TELEGRAM_DELIVERY_INTERVAL_MS = '1000';
    process.send({ kind: message.kind, ok: true });
    return;
  }
  if (message?.kind === 'verify-reminder-reassign') {
    try {
      mutateDatabaseAtomically(state => {
        const task = state.tasks.find(task => task.id === 'task_reminder_race');
        task.assignedTo = ['u_reminder_a'];
        task.version++;
      });
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind === 'verify-enable-review-dialogue') {
    try {
      mutateDatabaseAtomically(state => {
        if (!['task_complete_race_time', 'task_complete_race_custom', 'task_complete_race_comment'].includes(message.taskId)) throw new Error('Unknown dialogue fixture');
        const task = state.tasks.find(task => task.id === message.taskId);
        if (!task || task.facultyWorkflow !== undefined) throw new Error('Unexpected dialogue fixture');
        task.facultyWorkflow = { schema: 1, phase: 'new', history: [] };
        task.version++;
      });
      process.send({ kind: message.kind, ok: true });
    } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
    return;
  }
  if (message?.kind !== 'verify-current-workflow-write') return;
  try {
    mutateDatabaseAtomically(state => {
      const task = state.tasks.find(task => task.id === 'task_workflow');
      if (!task || task.version !== 1) throw new Error('Unexpected workflow fixture version');
      task.title = 'CURRENT WORKFLOW TITLE';
      task.version = 2;
    });
    process.send({ kind: message.kind, ok: true });
  } catch (error) { process.send({ kind: message.kind, ok: false, error: error.message }); }
});
`;
const app = spawn(process.execPath, ['-e', childHarness], {
  cwd: repoRoot,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    ALLOW_LOCAL_PREVIEW: 'false',
    PORT: String(port),
    DB_FILE: databasePath,
    SESSION_FILE: sessionPath,
    ACCESS_FAULT_MARKER: accessFaultMarker,
    SESSION_SECRET: sessionSecret,
    TELEGRAM_BOT_TOKEN: botToken,
    TELEGRAM_API_BASE: `http://127.0.0.1:${telegramPort}`,
    TELEGRAM_UPDATE_MODE: 'webhook', // Synthetic local ingress for the held-writer race only.
    TELEGRAM_WEBHOOK_SECRET: 'profile-held-writer-secret',
    TELEGRAM_INBOX_AWAIT_PROCESSING: 'true',
    BACKGROUND_SCHEDULERS_ENABLED: 'false',
    WEBAPP_URL: 'https://example.com',
    ADMIN_TELEGRAM_IDS: '100',
    GOOGLE_SHEETS_DATABASE_ENABLED: 'false',
    GOOGLE_SHEETS_SPREADSHEET_ID: '',
    GOOGLE_SERVICE_ACCOUNT_FILE: '',
    GOOGLE_CALENDAR_ID: '',
    NODE_OPTIONS: `--require=${JSON.stringify(faultPreload)}`,
    TELEGRAM_DELIVERY_INTERVAL_MS: '0',
    TELEGRAM_PRIVATE_CHAT_INTERVAL_MS: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});
let stderr = '';
let decisionFaultAttempted = false;
let resultFaultAttempted = false;
let draftFaultAttempted = false;
let discussionFaultAttempted = false;
let batchFaultAttempted = false;
let calendarFaultAttempted = false;
app.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

function writeFixture(message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { app.off('message', onMessage); reject(new Error('Fixture writer timed out')); }, message.kind === 'verify-workflow-flush' ? 20000 : 5000);
    const onMessage = result => {
      if (result?.kind !== message.kind) return;
      clearTimeout(timer); app.off('message', onMessage);
      result.ok ? resolve(result.value) : reject(new Error(result.error));
    };
    app.on('message', onMessage);
    app.send(message);
  });
}

async function request(pathname, cookie, body, { method, key } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.text();
  return { response, data };
}

async function authenticate(telegramId, username, expectedScope = telegramId >= 300 ? 'faculty' : 'core') {
  const result = await request('/api/user/get-or-create', '', {
    initData: telegramInitData({ id: telegramId, username, first_name: username }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.scope, expectedScope);
  assert.equal('telegramId' in result.data.user, false);
  assert.equal('joinedAt' in result.data.user, false);
  if (expectedScope === 'faculty') assert.equal(result.data.externalOnly, true);
  return result.response.headers.get('set-cookie').split(';')[0];
}

try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const health = await request('/api/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.data.status, 'ready');
  assert.equal((await request('/api/health/live')).response.status, 200);
  assert.equal((await request('/api/health/ready')).response.status, 200);
  const correlatedHealth = await fetch(`http://127.0.0.1:${port}/api/health/live`, {
    headers: { 'X-Request-ID': 'state-access-request-123' },
  });
  assert.equal(correlatedHealth.headers.get('x-request-id'), 'state-access-request-123');
  for (const key of ['telegramConfigured', 'webAppConfigured', 'googleSheetsConfigured', 'googleCalendarConfigured']) {
    assert.equal(key in health.data, false, `health must not expose ${key}`);
  }

  const unknownLogin = await request('/api/user/get-or-create', '', { initData: telegramInitData({ id: 500, username: 'unknown' }) });
  assert.equal(unknownLogin.response.status, 403, 'unknown persisted role must never become organizer');
  assert.equal(unknownLogin.response.headers.get('set-cookie'), null);

  const adminCookie = await authenticate(100, 'admin');
  const memberCookie = await authenticate(200, 'member');
  const facultyACookie = await authenticate(300, 'faculty_a');
  const facultyBCookie = await authenticate(400, 'faculty_b');

  const beforeDuplicateFacultyAdd = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const username of ['@admin', '@ADMIN', ' member ', '@faculty_b', '@unknown']) {
    const duplicate = await request('/api/faculty/user/add', adminCookie, {
      requesterId: 'u_admin', realName: 'Не заменять аккаунт', username, role: 'faculty_helper', facultyId: 'fac_b', competencies: ['Дизайн'],
    });
    assert.equal(duplicate.response.status, 409, 'faculty add must not overwrite an existing identity by username');
    const after = (await writeFixture({ kind: 'verify-persisted-state' }));
    assert.deepEqual(after.users, beforeDuplicateFacultyAdd.users);
    assert.deepEqual(after.settings.facultyModule, beforeDuplicateFacultyAdd.settings.facultyModule);
    assert.deepEqual(after.tasks, beforeDuplicateFacultyAdd.tasks);
  }

  assert.equal((await request('/api/auth/me')).response.status, 401);
  for (const [cookie, scope, id] of [[memberCookie, 'core', 'u_member'], [facultyACookie, 'faculty', 'u_faculty_a']]) {
    const self = await request('/api/auth/me', cookie);
    assert.equal(self.response.status, 200);
    assert.equal(self.data.scope, scope);
    assert.equal(self.data.user.id, id);
    assert.equal('telegramId' in self.data.user, false);
    assert.equal(self.response.headers.get('cache-control'), 'no-store');
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
    const denied = await fetch(`http://127.0.0.1:${port}/api/faculty/me`, { method, headers: { Cookie: facultyACookie } });
    assert.equal(denied.status, 403, `faculty route must reject unsupported ${method}`);
  }
  const profileBefore = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const extra of [{ userId: 'u_admin' }, { role: 'admin' }, { telegramId: '100' }, { facultyId: 'fac_b' }, { competencies: ['Admin'] }]) {
    assert.equal((await request('/api/faculty/me', facultyACookie, { expectedRealName: 'Факультет А', realName: 'Новое Имя', ...extra }, { method: 'PATCH', key: 'profile-forbidden-fields' })).response.status, 400);
  }
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).users, profileBefore.users);
  assert.equal((await request('/api/faculty/me', memberCookie, { expectedRealName: 'Участник', realName: 'Новое Имя' }, { method: 'PATCH', key: 'profile-core-denied' })).response.status, 403);
  assert.equal((await request('/api/faculty/me', facultyACookie, { expectedRealName: 'Факультет А', realName: 'Новое Имя' }, { method: 'PATCH' })).response.status, 400);
  // Plain navigation cleanup is non-blocking. Hold the real menu setup await
  // before the old bot state commits, retaining the same stale-writer race.
  holdOldProfileWriter = true;
  const oldWriter = fetch(`http://127.0.0.1:${port}/api/telegram-webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'profile-held-writer-secret' },
    body: JSON.stringify({ update_id: 987654, message: { message_id: 987654, chat: { id: 300, type: 'private' }, from: { id: 300, username: 'faculty_a', first_name: 'Faculty' }, text: '/start' } }),
  });
  oldWriter.catch(() => {});
  await Promise.race([oldProfileWriterHeld, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Old profile writer did not reach hold')), 5000); timer.unref(); })]);
  const profileBody = { expectedRealName: 'Факультет А', realName: '  Новое  Имя  ', requesterId: 'u_admin' };
  await writeFixture({ kind: 'verify-current-workflow-write' });
  const savedProfile = await request('/api/faculty/me', facultyACookie, profileBody, { method: 'PATCH', key: 'profile-self-test-001' });
  assert.equal(savedProfile.response.status, 200);
  const replayProfile = await request('/api/faculty/me', facultyACookie, profileBody, { method: 'PATCH', key: 'profile-self-test-001' });
  assert.equal(replayProfile.response.headers.get('idempotency-replayed'), 'true');
  assert.equal((await request('/api/faculty/me', facultyACookie, { ...profileBody, realName: 'Другое Имя' }, { method: 'PATCH', key: 'profile-self-test-001' })).response.status, 409);
  assert.equal((await request('/api/faculty/me', facultyACookie, profileBody, { method: 'PATCH', key: 'profile-stale-test' })).response.status, 409);
  const profileAfter = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.deepEqual(profileAfter.users, profileBefore.users.map(user => user.id === 'u_faculty_a' ? { ...user, realName: 'Новое Имя', telegramInviteVersion: (user.telegramInviteVersion || 0) + 1 } : user));
  assert.deepEqual(profileAfter.settings.facultyModule, profileBefore.settings.facultyModule);
  releaseOldProfileWriter();
  assert.equal((await oldWriter).status, 200, 'real old bot writer must finish after profile commit');
  const afterOldWriter = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.ok(afterOldWriter.messages.u_faculty_a.some(message => message.sender === 'user' && message.text === '/start'), 'held handler must actually resume and persist its old state');
  const afterHeldTask = afterOldWriter.tasks.find(task => task.id === 'task_workflow');
  assert.deepEqual(afterHeldTask, profileAfter.tasks.find(task => task.id === 'task_workflow'), 'held old writer must preserve the entire latest workflow task');
  assert.equal(afterHeldTask.title, 'CURRENT WORKFLOW TITLE', 'real stale bot save must preserve latest workflow task fields');
  assert.equal(afterHeldTask.version, 2);
  assert.deepEqual(afterHeldTask.facultyWorkflow, { schema: 1, phase: 'new', history: [] });
  const workflowBeforeLegacyHttp = (await writeFixture({ kind: 'verify-persisted-state' }));
  const callsBeforeLegacyHttp = telegramCalls.length;
  for (const [route, body] of [
    ['/api/task/status', { status: 'completed' }],
    ['/api/task/status', { status: 'waiting' }],
    ['/api/task/claim', {}],
    ['/api/task/comment', { side: 'coordinator', assigneeId: 'u_faculty_workflow', text: 'Bypass attempt' }],
    ['/api/faculty/task/update', { version: 2, title: 'Bypass faculty edit', facultyId: 'all', assignedTo: [] }],
    ['/api/task/delete', {}],
    ['/api/task/notify', {}],
    ['/api/task/update', { version: 2, title: 'Bypass core edit', assignedTo: [] }],
  ]) {
    const denied = await request(route, adminCookie, { taskId: 'task_workflow', ...body });
    assert.equal(denied.response.status, 409, route);
    assert.equal(denied.data.code, 'review_required', route);
    const state = (await writeFixture({ kind: 'verify-persisted-state' }));
    assert.deepEqual(state.tasks, workflowBeforeLegacyHttp.tasks, route);
    assert.deepEqual(state.messages, workflowBeforeLegacyHttp.messages, route);
  }
  assert.equal(telegramCalls.length, callsBeforeLegacyHttp, 'denied HTTP commands must not send Telegram notifications');
  // Actual bot ingress: obsolete inline buttons and the faculty status dialogue
  // must reject review tasks before mutation or a success notification.
  let workflowUpdateId = 987660;
  const workflowBot = async (payload) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/telegram-webhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'profile-held-writer-secret' },
      body: JSON.stringify({ update_id: workflowUpdateId++, ...payload }),
    });
    assert.equal(response.status, 200);
  };
  const workflowActor = { id: 888888, username: 'faculty_workflow', first_name: 'Workflow' };
  const workflowChat = { id: 888888, type: 'private' };
  const beforeWorkflowBot = structuredClone(afterHeldTask);
  for (const [index, mode] of ['success', 'stale', 'revoked', 'expiry', 'actor', 'openrevoked'].entries()) {
    await writeFixture({ kind: 'verify-bot-start-setup', mode });
    const actor = { id: 970001 + index, username: 'bot_start_' + mode, first_name: 'Bot' };
    const chat = { id: actor.id, type: 'private' };
    const start = telegramCalls.length;
    const opened = workflowBot({ callback_query: { id: 'bot-open-' + mode, from: actor, data: 'task_view:task_bot_start_' + mode, message: { message_id: workflowUpdateId, chat } } });
    opened.catch(() => {});
    if (mode === 'openrevoked') {
      await Promise.race([botOpenHeld, new Promise((_, reject) => setTimeout(() => reject(new Error('Bot open hold not reached')), 5000))]);
      await writeFixture({ kind: 'verify-bot-start-change', mode });
      releaseBotOpen();
    }
    await opened;
    if (mode === 'openrevoked') {
      assert.equal(telegramCalls.slice(start).filter(call => call.path.endsWith('/sendMessage')).length, 0, 'revoked held opener must not emit a stale panel/button');
      assert.equal((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_bot_start_openrevoked').version, 1);
      continue;
    }
    const panel = telegramCalls.slice(start).find(call => call.path.endsWith('/sendMessage') && call.body.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data?.startsWith('fwt:'));
    assert.ok(panel, mode + ': real task callback must issue a start context');
    const data = panel.body.reply_markup.inline_keyboard[0][0].callback_data;
    assert.ok(Buffer.byteLength(data) <= 64);
    if (mode === 'stale') await writeFixture({ kind: 'verify-bot-start-change', mode });
    if (mode === 'expiry') await writeFixture({ kind: 'verify-bot-clock', expired: true });
    const press = () => workflowBot({ callback_query: { id: mode === 'revoked' ? 'bot-start-held' : 'bot-press-' + mode + '-' + workflowUpdateId,
      from: mode === 'actor' ? { id: 200, username: 'member' } : actor, data,
      message: { message_id: workflowUpdateId, chat: mode === 'actor' ? { id: 200, type: 'private' } : chat } } });
    const pressed = press(); pressed.catch(() => {});
    if (mode === 'revoked') {
      await Promise.race([botStartHeld, new Promise((_, reject) => setTimeout(() => reject(new Error('Bot start hold not reached')), 5000))]);
      await writeFixture({ kind: 'verify-bot-start-change', mode });
      releaseBotStart();
    }
    await pressed;
    if (mode === 'expiry') await writeFixture({ kind: 'verify-bot-clock', expired: false });
    if (mode === 'success') await press();
    const task = (await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_bot_start_' + mode);
    assert.equal(task.facultyWorkflow.phase, mode === 'success' ? 'in_progress' : 'new');
    assert.equal(task.facultyWorkflow.history.length, mode === 'success' ? 1 : 0);
    assert.equal(task.version, mode === 'success' || mode === 'stale' ? 2 : 1);
  }
  await writeFixture({ kind: 'verify-bot-dialogue-setup' });
  {
    const actor = { id: 980001, username: 'bot_dialogue', first_name: 'Dialogue' };
    const reviewer = { id: 200, username: 'member', first_name: 'Member' };
    const callback = async (from, data, callbackId) => {
      const before = telegramCalls.length;
      await workflowBot({ callback_query: { id: callbackId || 'dialogue-' + workflowUpdateId, from, data, message: { message_id: workflowUpdateId, chat: { id: from.id, type: 'private' } } } });
      return telegramCalls.slice(before);
    };
    const text = (from, value) => workflowBot({ message: { message_id: workflowUpdateId, from, chat: { id: from.id, type: 'private' }, text: value } });
    const button = (calls, prefix) => calls.flatMap(call => call.body.reply_markup?.inline_keyboard?.flat() || []).findLast(item => item.callback_data?.startsWith(prefix))?.callback_data;
    const task = async () => (await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(item => item.id === 'task_bot_dialogue');
    await callback(actor, 'task_view:task_bot_dialogue');
    const beforeHeldText = structuredClone((await task()));
    const heldText = workflowBot({ message: { message_id: 900009876, from: actor, chat: { id: actor.id, type: 'private' }, text: 'DO NOT STORE THIS' } });
    heldText.catch(() => {});
    await Promise.race([draftTextHeld, new Promise((_, reject) => setTimeout(() => reject(new Error('Draft text hold not reached')), 5000))]);
    await writeFixture({ kind: 'verify-bot-dialogue-revoke' });
    releaseDraftText(); await heldText;
    assert.deepEqual((await task()), beforeHeldText, 'held text must not update the draft after access revocation');
    await writeFixture({ kind: 'verify-bot-dialogue-restore' });
    await callback(actor, 'task_view:task_bot_dialogue');
    await text(actor, 'PRIVATE BOT RESULT');
    await text(actor, 'javascript:bad');
    assert.equal((await task()).facultyWorkflow.drafts.u_bot_dialogue.text, 'PRIVATE BOT RESULT');
    assert.equal((await task()).facultyWorkflow.drafts.u_bot_dialogue.link, undefined);
    await text(actor, 'https://example.com/bot-evidence');
    const oldConfirm = button(telegramCalls.filter(call => String(call.body.chat_id) === '980001'), 'fwd:');
    await text(actor, 'Меню');
    const resumed = await callback(actor, 'task_view:task_bot_dialogue');
    const confirm = button(resumed, 'fwd:');
    assert.ok(confirm);
    assert.notEqual(confirm, oldConfirm, 'resume must issue a new fixed context, preserving saved text');
    assert.equal((await task()).facultyWorkflow.drafts.u_bot_dialogue.text, 'PRIVATE BOT RESULT');
    await callback(actor, oldConfirm);
    assert.equal((await task()).facultyWorkflow.phase, 'in_progress');
    const beforeCommitFailure = structuredClone((await task()));
    draftFaultAttempted = true;
    await writeFile(accessFaultMarker, 'draftcommit');
    const failedCalls = await callback(actor, confirm, 'dialogue-durable-fault');
    await rm(accessFaultMarker);
    assert.deepEqual((await task()), beforeCommitFailure, 'failed command save must retain Task/result/history and draft');
    assert.equal(failedCalls.some(call => call.path.endsWith('/sendMessage') && call.body.text.includes('Результат отправлен на проверку')), false);
    await writeFixture({ kind: 'verify-bot-dialogue-retry' });
    await callback(actor, confirm);
    assert.equal((await task()).facultyWorkflow.phase, 'review');
    assert.equal((await task()).facultyWorkflow.drafts.u_bot_dialogue, undefined);
    assert.equal((await task()).facultyWorkflow.submission.text, 'PRIVATE BOT RESULT');
    const replayConfirmation = await callback(actor, confirm);
    assert.ok(replayConfirmation.some(call => call.path.endsWith('/sendMessage') && call.body.text === 'Результат отправлен на проверку.'), 'committed callback retry must recover the saved confirmation');
    assert.equal((await task()).facultyWorkflow.history.filter(event => event.action === 'submit').length, 1);
    let panel = await callback(reviewer, 'task_view:task_bot_dialogue');
    await callback(reviewer, button(panel, 'fwr:'));
    await text(reviewer, 'PRIVATE BOT REASON');
    panel = telegramCalls.filter(call => String(call.body.chat_id) === '200');
    await callback(reviewer, button(panel, 'fwd:'));
    assert.equal((await task()).facultyWorkflow.phase, 'in_progress');
    assert.equal((await task()).facultyWorkflow.drafts.u_member, undefined);
    await callback(actor, 'task_view:task_bot_dialogue');
    await text(actor, 'Temporary cancelled content');
    await text(actor, 'Отмена');
    assert.equal((await task()).facultyWorkflow.drafts.u_bot_dialogue, undefined);
    await callback(actor, 'task_view:task_bot_dialogue');
    await text(actor, 'PRIVATE BOT UPDATED RESULT');
    await text(actor, 'Без ссылки');
    panel = telegramCalls.filter(call => String(call.body.chat_id) === '980001');
    await callback(actor, button(panel, 'fwd:'));
    panel = await callback(reviewer, 'task_view:task_bot_dialogue');
    await callback(reviewer, button(panel, 'fwt:'));
    assert.equal((await task()).facultyWorkflow.phase, 'completed');
    assert.deepEqual((await task()).facultyWorkflow.history.map(event => event.action), ['start', 'submit', 'return', 'submit', 'accept']);
    assert.doesNotMatch(JSON.stringify(telegramCalls.filter(call => call.path.endsWith('/sendMessage') && call.body.text.includes('факультетск'))), /PRIVATE BOT/);
    assert.doesNotMatch(JSON.stringify((await writeFixture({ kind: 'verify-persisted-state' })).messages), /PRIVATE BOT/, 'unfinished bot input must not be duplicated into generic chat message storage');
    await writeFixture({ kind: 'verify-bot-dialogue-cleanup' });
  }
  const facultyActor = { id: 300, username: 'faculty_a', first_name: 'Faculty' };
  const facultyCallback = async (action, messageId = 0, chatId = 300) => {
    const start = telegramCalls.length;
    await workflowBot({ callback_query: { id: `scope-${workflowUpdateId}`, from: facultyActor, data: action,
      message: { message_id: messageId, chat: { id: chatId, type: chatId === 300 ? 'private' : 'group' } } } });
    return telegramCalls.slice(start);
  };
  const beforeScopeCallbacks = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const action of ['nav_slots', 'slot_week:0', 'meeting_rsvp:missing:yes', 'task_claim:task_a', 'task_release:task_a', 'task_complete:task_a', 'unknown']) {
    const calls = await facultyCallback(action);
    assert.equal(calls.length, 1, `faculty ${action} must only answer the callback`);
    assert.ok(calls[0].path.endsWith('/answerCallbackQuery'));
    assert.match(calls[0].body.text, /действие недоступно/);
  }
  for (const taskId of ['task_b', 'task_core', 'missing']) {
    for (const messageId of [0, 123]) {
      const calls = await facultyCallback(`task_view:${taskId}`, messageId);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.text, 'Задача не найдена');
    }
  }
  const panel = JSON.stringify(await facultyCallback('nav_tasks'));
  assert.match(panel, /Задача А/);
  assert.match(panel, /Legacy shared task/);
  assert.doesNotMatch(panel, /Задача Б|Задача команды|Создать задачу|Свободные задачи/);
  const detail = JSON.stringify(await facultyCallback('task_view:task_legacy_all'));
  assert.match(detail, /Own/);
  assert.doesNotMatch(detail, /Private B|Private result B|Взять задачу/);
  const group = await facultyCallback('nav_tasks', 123, -100999);
  assert.equal(group.length, 1, 'faculty data must never be sent into the callback group');
  assert.match(group[0].body.text, /действие недоступно/);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks, beforeScopeCallbacks.tasks);
  for (const action of ['task_claim', 'task_release', 'task_complete']) {
    const start = telegramCalls.length;
    await workflowBot({ callback_query: { id: `workflow-${action}`, from: workflowActor, data: `${action}:task_workflow`, message: { message_id: workflowUpdateId, chat: workflowChat } } });
    assert.ok(telegramCalls.slice(start).some(call => call.path.endsWith('/answerCallbackQuery') && call.body.text.includes('действие недоступно')));
    assert.equal(telegramCalls.slice(start).some(call => call.path.endsWith('/sendMessage')), false);
    assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_workflow'), beforeWorkflowBot);
  }
  for (const text of ['Мои задачи', '1', 'Выполнено', 'Подтвердить']) {
    await workflowBot({ message: { message_id: workflowUpdateId, chat: workflowChat, from: workflowActor, text } });
    assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_workflow'), beforeWorkflowBot);
  }
  assert.equal(telegramCalls.some(call => call.path.endsWith('/sendMessage') && String(call.body.chat_id) === '888888' && /Выбери новый статус|Подтвердить смену статуса|Статус задачи изменён/.test(call.body.text)), false);
  for (const [stage, advance, reply] of [['time', undefined, '15 минут'], ['custom', 'Указать вручную', '75'], ['comment', 'Не указывать', 'Готово']]) {
    const taskId = `task_complete_race_${stage}`;
    const actor = { id: 200, username: 'member', first_name: 'Member' };
    const chat = { id: 200, type: 'private' };
    await workflowBot({ callback_query: { id: `completion-race-${stage}`, from: actor, data: `task_complete:${taskId}`, message: { message_id: workflowUpdateId, chat } } });
    if (advance) await workflowBot({ message: { message_id: workflowUpdateId, chat, from: actor, text: advance } });
    let heldReply;
    if (stage === 'time') {
      heldReply = workflowBot({ message: { message_id: 900001234, chat, from: actor, text: reply } });
      heldReply.catch(() => {});
      await Promise.race([completionWriterHeld, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Completion handler did not reach async hold')), 5000); timer.unref(); })]);
    }
    await writeFixture({ kind: 'verify-enable-review-dialogue', taskId });
    const before = (await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === taskId);
    const callsStart = telegramCalls.length;
    if (heldReply) {
      releaseCompletionWriter();
      await heldReply;
    } else {
      await workflowBot({ message: { message_id: workflowUpdateId, chat, from: actor, text: reply } });
    }
    assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === taskId), before, stage);
    const sent = telegramCalls.slice(callsStart).filter(call => call.path.endsWith('/sendMessage'));
    assert.ok(sent.some(call => String(call.body.chat_id) === '200' && call.body.text.includes('требует сдачи результата')), stage);
    assert.equal(sent.some(call => /Оставь короткий комментарий|Задача выполнена|Затрачено/.test(call.body.text)), false, stage);
    const afterDenial = telegramCalls.length;
    await workflowBot({ message: { message_id: workflowUpdateId, chat, from: actor, text: reply } });
    assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === taskId), before, stage);
    assert.equal(telegramCalls.slice(afterDenial).some(call => call.path.endsWith('/sendMessage') && call.body.text.includes('требует сдачи результата')), false, 'denied completion session must be cleared');
  }
  assert.equal((await request('/api/faculty/me', facultyACookie)).data.user.realName, 'Новое Имя', 'late bot save must not roll back profile name');
  const afterOldWriterReplay = await request('/api/faculty/me', facultyACookie, profileBody, { method: 'PATCH', key: 'profile-self-test-001' });
  assert.equal(afterOldWriterReplay.response.headers.get('idempotency-replayed'), 'true');
  assert.equal((await request('/api/faculty/me', facultyACookie)).data.user.realName, 'Новое Имя');
  assert.equal((await request('/api/faculty/me', facultyACookie, { expectedRealName: 'Новое Имя', realName: 'Факультет А' }, { method: 'PATCH', key: 'profile-restore-name' })).response.status, 200);
  const badOrigin = await fetch(`http://127.0.0.1:${port}/api/faculty/me`, { method: 'PATCH', headers: { Cookie: facultyACookie, Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json', 'Idempotency-Key': 'profile-bad-origin' }, body: JSON.stringify({ expectedRealName: 'Факультет А', realName: 'Новое Имя' }) });
  assert.equal(badOrigin.status, 403);
  const nameRaces = await Promise.all(['Первое Имя', 'Второе Имя'].map((realName, index) => request('/api/faculty/me', facultyACookie, { expectedRealName: 'Факультет А', realName }, { method: 'PATCH', key: `profile-race-${index}` })));
  assert.deepEqual(nameRaces.map(result => result.response.status).sort(), [200, 409]);
  const winnerName = (await request('/api/faculty/me', facultyACookie)).data.user.realName;
  assert.equal((await request('/api/faculty/me', facultyACookie, { expectedRealName: winnerName, realName: 'Факультет А' }, { method: 'PATCH', key: 'profile-after-race-restore' })).response.status, 200);
  assert.equal((await request('/api/admin/diagnostics')).response.status, 401);
  assert.equal((await request('/api/admin/diagnostics', memberCookie)).response.status, 403);
  const diagnostics = await request('/api/admin/diagnostics', adminCookie);
  assert.equal(diagnostics.response.status, 200);
  assert.equal(diagnostics.data.status, 'degraded');
  assert.equal(diagnostics.data.persistence.status, 'healthy');
  assert.equal(diagnostics.data.persistence.mode, 'local_json');
  assert.equal(diagnostics.data.persistence.durableRevision, diagnostics.data.persistence.replicatedRevision);
  assert.equal(typeof diagnostics.data.queues.notificationDelivery.pending, 'number');
  assert.equal(diagnostics.data.queues.notificationDelivery.attention, 1);
  assert.equal(diagnostics.data.queues.notificationDelivery.facultyTaskCapacity.limit, 30000);
  assert.equal(typeof diagnostics.data.queues.notificationDelivery.facultyTaskCapacity.remaining, 'number');
  assert.equal(typeof diagnostics.data.queues.telegramInbox.pending, 'number');
  assert.ok(diagnostics.data.workers.telegram_inbox);
  assert.doesNotMatch(JSON.stringify(diagnostics.data), /state-access-bot-token|state-access-independent-secret/);

  const adminState = await request('/api/state', adminCookie);
  assert.equal(adminState.response.status, 200);
  assert.deepEqual(adminState.data.capabilities, { durableBroadcasts: false });
  for (const api of ['/api/v1/broadcasts', '/api/v1/telegram/webhook', '/api/v1/tasks']) {
    const disabled = await request(api, adminCookie);
    assert.equal(disabled.response.status, 404);
    assert.equal(typeof disabled.data.error, 'string');
  }
  assert.equal(adminState.data.users.find((user) => user.id === 'u_member').birthday, '09.11.2000');
  assert.deepEqual(Object.keys(adminState.data.messages), ['u_admin']);
  assert.equal(adminState.data.users.some((user) => 'telegramId' in user || 'joinedAt' in user), false);
  assert.equal('teamChatId' in adminState.data.settings, false);
  assert.equal('pendingImportantNotifications' in adminState.data.settings, false);
  assert.equal('databaseRevision' in adminState.data.settings, false);
  assert.equal('facultyModule' in adminState.data.settings, false);
  assert.equal('facultyModule' in (await request('/api/state', memberCookie)).data.settings, false);
  assert.equal('u_faculty_a' in adminState.data.availabilities, false);
  assert.equal('googleCalendarEventId' in adminState.data.meetings[0], false);
  const reminderTask = adminState.data.tasks.find(task => task.id === 'task_a');
  assert.equal('sentAt' in reminderTask.reminders[0], false);
  assert.equal('lastSentAt' in reminderTask.reminders[0], false);

  const memberState = await request('/api/state', memberCookie);
  assert.equal(memberState.response.status, 200);
  assert.deepEqual(memberState.data.capabilities, { durableBroadcasts: false });
  assert.equal(memberState.data.users.find((user) => user.id === 'u_member').birthday, '09.11.2000');
  assert.equal(memberState.data.users.find((user) => user.id === 'u_admin').birthday, '15.04');
  assert.equal(memberState.data.users.some((user) => 'lastSeenAt' in user), false);
  assert.deepEqual(Object.keys(memberState.data.messages), ['u_member']);

  for (const facultyCookie of [facultyACookie, facultyBCookie]) {
    assert.equal((await request('/api/state', facultyCookie)).response.status, 403);
    assert.equal((await request('/api/task/export', facultyCookie)).response.status, 403);
    assert.equal((await request('/api/integrations/google-sheets/availability', facultyCookie)).response.status, 403);
    assert.equal((await request('/api/task/create', facultyCookie, {
      creatorId: 'u_admin', title: 'Чужая задача', description: '', deadline: '30.09.26', assignedTo: null,
    })).response.status, 403);
  }

  assert.equal((await request('/api/faculty/me', memberCookie)).response.status, 403);
  const facultyProfile = await request('/api/faculty/me', facultyACookie);
  assert.equal(facultyProfile.response.status, 200);
  assert.equal(facultyProfile.data.user.id, 'u_faculty_a');
  assert.equal('telegramId' in facultyProfile.data.user, false);
  assert.equal('lastSeenAt' in facultyProfile.data.user, false);

  const facultyATasks = await request('/api/faculty/my-tasks', facultyACookie);
  assert.deepEqual(facultyATasks.data.tasks.map((task) => task.id), ['task_a', 'task_legacy_all']);
  assert.deepEqual(facultyATasks.data.summary, { action: 2, review: 0, overdue: 2 }, 'summary counts only current assigned objects, not foreign/core tasks');
  assert.equal((await request('/api/faculty/my-tasks?view=active&status=action', facultyACookie)).data.total, 2);
  assert.equal((await request('/api/faculty/my-tasks?view=completed', facultyACookie)).data.total, 0);
  assert.equal((await request('/api/faculty/my-tasks?q=unknown', facultyACookie)).data.summary.action, 0);
  assert.equal((await request('/api/faculty/my-tasks?view=foreign', facultyACookie)).response.status, 400);
  const ownFirstPage = await request('/api/faculty/my-tasks?limit=1&status=new', facultyACookie);
  assert.equal(ownFirstPage.data.total, 2);
  assert.equal(ownFirstPage.data.tasks.length, 1);
  const ownSecondPage = await request('/api/faculty/my-tasks?limit=1&status=new&after=' + ownFirstPage.data.nextAfter, facultyACookie);
  assert.equal(ownSecondPage.data.tasks.length, 1);
  assert.notEqual(ownFirstPage.data.tasks[0].id, ownSecondPage.data.tasks[0].id);
  assert.equal(ownSecondPage.data.nextAfter, null);
  assert.equal((await request('/api/faculty/my-tasks?limit=51', facultyACookie)).response.status, 400);
  assert.equal((await request('/api/faculty/my-tasks?after=bad', facultyACookie)).response.status, 400);
  assert.equal((await request('/api/faculty/my-tasks?participantId=u_faculty_b', facultyACookie)).response.status, 400);
  assert.deepEqual(Object.keys(facultyATasks.data.tasks[0].assigneeNotes), ['u_faculty_a']);
  const legacy = facultyATasks.data.tasks.find((task) => task.id === 'task_legacy_all');
  assert.deepEqual(legacy.assignedTo, ['u_faculty_a']);
  assert.deepEqual(Object.keys(legacy.assigneeNotes), ['u_faculty_a']);
  assert.deepEqual(Object.keys(legacy.completionComments), ['u_faculty_a']);
  assert.equal(legacy.status, 'assigned');
  const facultyBTasks = await request('/api/faculty/my-tasks', facultyBCookie);
  assert.deepEqual(facultyBTasks.data.tasks.map((task) => task.id), ['task_b', 'task_legacy_all']);
  const legacyDetail = await request('/api/faculty/tasks/task_legacy_all', facultyACookie);
  assert.equal(legacyDetail.response.status, 200);
  const { deadlineGroup: legacyListGroup, ...legacyDetailFields } = legacy;
  assert.equal(legacyListGroup, 'Просрочено');
  assert.deepEqual(legacyDetail.data.task, legacyDetailFields, 'detail retains the safe Task DTO; list adds only its scoped deadline group');
  for (const id of ['task_b', 'task_core', 'missing']) {
    const detail = await request(`/api/faculty/tasks/${id}?userId=u_faculty_b&requesterId=u_admin`, facultyACookie);
    assert.equal(detail.response.status, 404);
    assert.deepEqual(detail.data, { error: 'Задача не найдена' });
  }
  assert.equal((await request('/api/faculty/tasks/task_a', memberCookie)).response.status, 403);
  assert.equal((await request('/api/faculty/tasks/task_a/action', facultyACookie, { action: 'accept' })).response.status, 400, 'participant endpoint never accepts review actions');

  // Current membership is checked for every request, even with the original cookie.
  const beforeInvalidFacultyUpdate = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const invalid of [{ username: 42 }, { username: 'bad username' }, { realName: {} }, { facultyId: [] }, { realName: 'x'.repeat(201) }]) {
    const result = await request('/api/faculty/user/update', adminCookie, {
      userId: 'u_faculty_a', realName: 'Faculty A', username: '@faculty_a', role: 'faculty_helper', facultyId: 'fac_a', competencies: [], ...invalid,
    });
    assert.equal(result.response.status, 400);
    const afterInvalid = (await writeFixture({ kind: 'verify-persisted-state' }));
    assert.deepEqual(afterInvalid.users, beforeInvalidFacultyUpdate.users);
    assert.deepEqual(afterInvalid.settings.facultyModule, beforeInvalidFacultyUpdate.settings.facultyModule);
    assert.deepEqual(afterInvalid.tasks, beforeInvalidFacultyUpdate.tasks);
  }
  const move = await request('/api/faculty/user/update', adminCookie, {
    userId: 'u_faculty_a', realName: 'Faculty A', username: '@faculty_a', role: 'faculty_helper', facultyId: 'fac_b', competencies: [],
  });
  assert.equal(move.response.status, 200);
  assert.deepEqual((await request('/api/faculty/my-tasks', facultyACookie)).data.tasks.map((task) => task.id), ['task_b', 'task_legacy_all']);
  assert.equal((await request('/api/faculty/tasks/task_a', facultyACookie)).response.status, 404);
  assert.equal((await request('/api/faculty/tasks/task_b', facultyACookie)).response.status, 200);
  assert.equal((await facultyCallback('task_view:task_a'))[0].body.text, 'Задача не найдена');
  assert.match(JSON.stringify(await facultyCallback('nav_tasks')), /Задача Б/);
  const invalidFaculty = await request('/api/faculty/user/update', adminCookie, {
    userId: 'u_faculty_a', realName: 'Faculty A', username: '@faculty_a', role: 'faculty_helper', facultyId: 'missing_faculty', competencies: [],
  });
  assert.equal(invalidFaculty.response.status, 200); // Existing admin route permits legacy references.
  assert.equal((await request('/api/faculty/my-tasks', facultyACookie)).response.status, 403);
  assert.equal((await request('/api/state?requesterId=u_admin', facultyACookie)).response.status, 403);
  for (const action of ['nav_tasks', 'task_view:task_legacy_all', 'nav_profile']) {
    const calls = await facultyCallback(action);
    assert.equal(calls.length, 1, 'invalid current faculty binding must deny before producing a panel');
    assert.match(calls[0].body.text, /действие недоступно/);
  }
  const promoted = await request('/api/user/update', adminCookie, { userId: 'u_faculty_a', role: 'organizer' });
  assert.equal(promoted.response.status, 200);
  assert.equal((await request('/api/auth/me', facultyACookie)).data.scope, 'core');
  const removed = await request('/api/user/delete', adminCookie, { userId: 'u_faculty_a', confirmTaskRelease: true });
  assert.equal(removed.response.status, 200);
  assert.equal((await request('/api/auth/me', facultyACookie)).response.status, 401);
  assert.equal((await request('/api/state', facultyACookie)).response.status, 401);

  // A core block and a faculty role may share a label; core cleanup owns only core users.
  const beforeCoreCleanup = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal((await request('/api/competency/delete', adminCookie, { name: 'Дизайн' })).response.status, 200);
  const afterCoreCleanup = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(afterCoreCleanup.users.find(user => user.id === 'u_member').primaryCompetency, '');
  for (const id of ['u_faculty_b', 'u_unknown']) {
    const before = beforeCoreCleanup.users.find(user => user.id === id);
    const after = afterCoreCleanup.users.find(user => user.id === id);
    assert.deepEqual(after.competencies, before.competencies, 'core block deletion must preserve faculty/quarantined memberships');
    assert.equal(after.primaryCompetency, before.primaryCompetency);
  }
  assert.deepEqual(afterCoreCleanup.settings.facultyModule, beforeCoreCleanup.settings.facultyModule);
  assert.deepEqual(afterCoreCleanup.tasks, beforeCoreCleanup.tasks);
  assert.equal((await request('/api/competency/add', adminCookie, { name: 'Дизайн' })).response.status, 200);
  assert.equal((await request('/api/user/update', adminCookie, { userId: 'u_member', competencies: ['Дизайн'], primaryCompetency: 'Дизайн' })).response.status, 200);

  // New catalog API is admin-only, including method variants and spoofed actor fields.
  for (const cookie of ['', memberCookie, facultyBCookie]) {
    const expected = cookie ? 403 : 401;
    assert.equal((await request('/api/mf/roles', cookie)).response.status, expected);
    assert.equal((await request('/api/mf/roles/initialize', cookie, { requesterId: 'u_admin' }, { key: 'catalog-denied' })).response.status, expected);
    assert.equal((await request('/api/mf/roles', cookie, { label: 'Администратор', requesterId: 'u_admin' }, { key: 'catalog-create-denied' })).response.status, expected);
    assert.equal((await request('/api/mf/roles/fake', cookie, { active: false, expectedVersion: 1, requesterId: 'u_admin' }, { method: 'PATCH', key: 'catalog-update-denied' })).response.status, expected);
  }
  assert.equal((await request('/api/mf/roles', adminCookie)).data.initialized, true);
  await request('/api/faculty/competency/delete', adminCookie, { name: 'Дизайн' });
  let catalogState = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(catalogState.settings.facultyModule.roleCatalog[0].active, false);
  assert.ok(catalogState.users.find(user => user.id === 'u_faculty_b').competencies.includes('Дизайн'));
  await request('/api/faculty/competency/add', adminCookie, { name: 'Дизайн' });
  assert.equal((await request('/api/mf/roles/initialize', adminCookie, {})).response.status, 400);
  const initialized = await request('/api/mf/roles/initialize', adminCookie, {}, { key: 'catalog-initialize' });
  assert.equal(initialized.response.status, 200);
  const designId = initialized.data.roles[0].id;
  const designVersion = initialized.data.roles[0].version;
  const initReplay = await request('/api/mf/roles/initialize', adminCookie, {}, { key: 'catalog-initialize' });
  assert.equal(initReplay.response.headers.get('idempotency-replayed'), 'true');
  assert.equal(initReplay.data.roles[0].id, designId);
  assert.equal((await request('/api/mf/roles', adminCookie, { label: 'Световик', extra: true }, { key: 'catalog-extra' })).response.status, 400);
  const sameCreates = await Promise.all(Array.from({ length: 8 }, () => request('/api/mf/roles', adminCookie, { label: 'Световик' }, { key: 'catalog-create-light' })));
  assert.ok(sameCreates.every(result => result.response.status === 200));
  assert.equal(new Set(sameCreates.map(result => result.data.roleId)).size, 1);
  assert.equal(sameCreates.filter(result => result.response.headers.get('idempotency-replayed') === 'true').length, 7);
  assert.equal((await request('/api/mf/roles', adminCookie, { label: 'Экранщик' }, { key: 'catalog-create-light' })).response.status, 409);
  const taskHistory = (await writeFixture({ kind: 'verify-persisted-state' })).tasks;
  const parallelRenames = await Promise.all(['Оформитель', 'Декоратор'].map((label, index) => request(`/api/mf/roles/${designId}`, adminCookie,
    { label, expectedVersion: designVersion }, { method: 'PATCH', key: `catalog-rename-${index}` })));
  assert.deepEqual(parallelRenames.map(result => result.response.status).sort(), [200, 409]);
  const renamed = parallelRenames.find(result => result.response.status === 200).data.roles.find(role => role.id === designId);
  catalogState = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(catalogState.users.find(user => user.id === 'u_faculty_b').primaryCompetency, renamed.label);
  assert.equal(catalogState.users.find(user => user.id === 'u_member').primaryCompetency, 'Дизайн', 'faculty rename must not touch core roles');
  assert.deepEqual(catalogState.tasks, taskHistory, 'rename must preserve historical tasks');
  const archived = await request('/api/faculty/competency/delete', adminCookie, { name: renamed.label });
  assert.equal(archived.response.status, 200);
  assert.equal(archived.data.facultyCompetencies.includes(renamed.label), false);
  catalogState = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(catalogState.settings.facultyModule.roleCatalog.find(role => role.id === designId).active, false);
  assert.equal(catalogState.users.find(user => user.id === 'u_faculty_b').primaryCompetency, renamed.label);
  const archivedVersion = catalogState.settings.facultyModule.roleCatalog.find(role => role.id === designId).version;
  await request('/api/faculty/competency/delete', adminCookie, { name: renamed.label });
  assert.equal((await request('/api/mf/roles', adminCookie)).data.roles.find(role => role.id === designId).version, archivedVersion);
  const restored = await request('/api/faculty/competency/add', adminCookie, { name: renamed.label });
  assert.equal(restored.response.status, 200);
  const dto = await request('/api/mf/roles', adminCookie);
  assert.equal(dto.response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(dto.data).sort(), ['initialized', 'roles']);
  assert.equal(dto.data.roles.find(role => role.id === designId).active, true);
  assert.ok(dto.data.roles.every(role => Object.keys(role).sort().join(',') === 'active,id,label,version'));
  for (const cookie of ['', memberCookie, facultyBCookie]) {
    const denied = cookie ? 403 : 401;
    assert.equal((await request('/api/mf/registrations', cookie)).response.status, denied);
    assert.equal((await request('/api/mf/registrations/fa_queue_0/decision', cookie,
      { requesterId: 'u_admin', expectedVersion: 5, decision: 'approve' }, { key: 'decision-spoof-denied' })).response.status, denied);
  }
  let cursor;
  const pageIds = [];
  do {
    const page = await request(`/api/mf/registrations?limit=1${cursor ? `&cursor=${cursor}` : ''}`, adminCookie);
    assert.equal(page.response.status, 200);
    assert.equal(page.response.headers.get('cache-control'), 'no-store');
    assert.equal(page.data.total, 3);
    assert.equal(page.data.applications.length, 1);
    pageIds.push(page.data.applications[0].id);
    const entry = page.data.applications[0];
    assert.deepEqual(Object.keys(entry).sort(), ['faculty', 'id', 'realName', 'role', 'status', 'submittedAt', 'updatedAt', 'username', 'version']);
    assert.equal(JSON.stringify(page.data).includes('Секретный Черновик'), false);
    cursor = page.data.nextCursor;
  } while (cursor);
  assert.deepEqual(pageIds, ['fa_queue_2', 'fa_queue_1', 'fa_queue_0']);
  const firstPage = (await request('/api/mf/registrations?limit=1', adminCookie)).data;
  for (const query of ['limit=0', 'limit=51', 'status=draft', 'cursor=broken', 'search[a]=b', 'unknown=1', `limit=2&cursor=${firstPage.nextCursor}`]) {
    assert.equal((await request(`/api/mf/registrations?${query}`, adminCookie)).response.status, 400);
  }
  assert.equal((await request('/api/mf/registrations?search=queue_1', adminCookie)).data.total, 1);
  const pendingLogin = await request('/api/user/get-or-create', '', { initData: telegramInitData({ id: 600, username: 'queue_0' }) });
  assert.equal(pendingLogin.response.status, 403);
  const beforeOnboarding = (await writeFixture({ kind: 'verify-persisted-state' }));
  const onboardLogin = await request('/api/user/get-or-create', '', { intent: 'faculty-registration', initData: telegramInitData({ id: 600, username: 'queue_0' }) });
  assert.equal(onboardLogin.response.status, 200);
  assert.equal(onboardLogin.data.scope, 'onboarding');
  assert.equal('user' in onboardLogin.data, false);
  const onboardCookie = onboardLogin.response.headers.get('set-cookie').split(';')[0];
  const onboardMe = await request('/api/auth/me?userId=u_admin', onboardCookie);
  assert.equal(onboardMe.data.scope, 'onboarding');
  assert.deepEqual(onboardMe.data.application, { id: 'fa_queue_0', version: 5, status: 'pending', step: 'confirm' });
  assert.equal(JSON.stringify(onboardMe.data).includes('telegramId'), false);
  assert.equal(JSON.stringify(onboardMe.data).includes('history'), false);
  const ownRegistration = await request('/api/faculty/registration', onboardCookie);
  assert.equal(ownRegistration.response.status, 200);
  assert.equal(ownRegistration.data.application.id, 'fa_queue_0');
  assert.deepEqual(Object.keys(ownRegistration.data.application).sort(), ['id', 'version', 'status', 'step', 'realName', 'facultyId', 'primaryRoleId', 'expiresAt', 'expired', 'rejectionReason'].sort());
  assert.equal(ownRegistration.data.application.expired, false);
  assert.equal((await request('/api/faculty/registration?telegramId=601', onboardCookie)).response.status, 400);
  assert.equal((await request('/api/faculty/registration', onboardCookie, { realName: 'Forged' })).response.status, 403);
  assert.equal((await request('/api/faculty/registration', adminCookie)).response.status, 403);
  assert.equal((await request('/api/faculty/registration', facultyBCookie)).response.status, 403);
  const catalog = await request('/api/faculty/catalog', onboardCookie);
  assert.equal(catalog.response.status, 200);
  assert.ok(catalog.data.roles.every(item => Object.keys(item).sort().join(',') === 'id,label'));
  assert.ok(catalog.data.faculties.every(item => Object.keys(item).sort().join(',') === 'id,name'));
  assert.deepEqual((await request('/api/faculty/catalog', facultyBCookie)).data, catalog.data);
  assert.deepEqual((await request('/api/faculty/catalog', memberCookie)).data, catalog.data);
  for (const route of ['/api/state', '/api/faculty/me', '/api/faculty/my-tasks', '/api/faculty/access-changes', '/api/mf/access-changes', '/api/mf/registrations', '/api/admin/diagnostics']) {
    assert.equal((await request(route, onboardCookie)).response.status, 403);
  }
  assert.equal((await request('/api/faculty/access-change', onboardCookie, { facultyId: 'fac_a', primaryRoleId: 'fr_design' }, { key: 'access-onboarding-denied' })).response.status, 403);
  assert.equal((await request('/api/user/update', onboardCookie, { userId: 'u_admin', role: 'admin' })).response.status, 403);
  assert.equal((await request('/api/faculty/catalog', onboardCookie, {})).response.status, 403);
  const afterOnboarding = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.deepEqual(afterOnboarding.users, beforeOnboarding.users);
  assert.deepEqual(afterOnboarding.settings.facultyModule, beforeOnboarding.settings.facultyModule);
  assert.equal((await request('/api/user/get-or-create', '', { intent: 'faculty-registration', initData: telegramInitData({ id: 500, username: 'unknown' }) })).response.status, 403);
  const newApplicant = await request('/api/user/get-or-create', '', { intent: 'faculty-registration', initData: telegramInitData({ id: 777, username: 'new_applicant' }) });
  const newCookie = newApplicant.response.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/api/auth/me', newCookie)).data.accessState, 'not_started');
  assert.equal((await request('/api/faculty/registration', newCookie)).data.application, null);
  assert.equal((await request('/api/auth/logout', newCookie, {})).response.status, 200);
  assert.equal((await request('/api/auth/me', newCookie)).response.status, 401);
  assert.equal((await request('/api/mf/registrations/fa_queue_0/decision', adminCookie, { decision: 'approve', expectedVersion: 5 })).response.status, 400);
  assert.equal((await request('/api/mf/registrations/fa_queue_0/decision', adminCookie, { decision: 'approve', expectedVersion: 4 }, { key: 'decision-stale' })).response.status, 409);
  assert.equal((await request('/api/mf/registrations/fa_queue_0/decision', adminCookie, { decision: 'approve', expectedVersion: 5, role: 'admin' }, { key: 'decision-mass-assignment' })).response.status, 400);
  assert.equal((await request('/api/mf/registrations/fa_queue_0/decision', adminCookie, { decision: 'reject', expectedVersion: 5 }, { key: 'decision-empty-reason' })).response.status, 400);
  const decisions = await Promise.all(Array.from({ length: 8 }, () => request('/api/mf/registrations/fa_queue_0/decision', adminCookie,
    { decision: 'approve', expectedVersion: 5 }, { key: 'decision-approve-same-key' })));
  assert.ok(decisions.every(result => result.response.status === 200));
  assert.equal(new Set(decisions.map(result => result.data.userId)).size, 1);
  assert.equal(decisions.filter(result => result.response.headers.get('idempotency-replayed') === 'true').length, 7);
  const applicantCookie = await authenticate(600, 'queue_0');
  assert.equal((await request('/api/auth/me', onboardCookie)).response.status, 401, 'approval never upgrades an onboarding token');
  assert.equal((await request('/api/state', applicantCookie)).response.status, 403);
  assert.equal((await request('/api/mf/registrations', applicantCookie)).response.status, 403);
  const approvedState = (await writeFixture({ kind: 'verify-persisted-state' }));
  const approvedUser = approvedState.users.find(user => user.telegramId === '600');
  assert.equal(approvedUser.role, 'faculty_helper');
  assert.equal(approvedState.users.filter(user => user.telegramId === '600').length, 1);
  assert.equal(approvedState.settings.notificationDeliveries.filter(item => item.dedupeKey === 'faculty-decision:fa_queue_0:6').length, 1);
  const membershipPath = `/api/mf/users/${approvedUser.id}/membership`;
  assert.equal(approvedUser.facultyId, 'fac_b');
  const membershipBody = { expectedVersion: 1, facultyId: 'fac_a', roleIds: ['fr_design'], primaryRoleId: 'fr_design' };
  for (const cookie of [memberCookie, applicantCookie]) {
    assert.equal((await request(membershipPath, cookie, { ...membershipBody, requesterId: 'u_admin' }, { method: 'PATCH', key: 'membership-denied' })).response.status, 403);
  }
  assert.equal((await request(membershipPath, adminCookie, membershipBody, { method: 'PATCH' })).response.status, 400);
  assert.equal((await request(membershipPath, adminCookie, { ...membershipBody, role: 'admin' }, { method: 'PATCH', key: 'membership-mass-assignment' })).response.status, 400);
  const memberships = await Promise.all(Array.from({ length: 4 }, () => request(membershipPath, adminCookie, membershipBody, { method: 'PATCH', key: 'membership-move' })));
  assert.ok(memberships.every(item => item.response.status === 200));
  assert.equal(memberships.filter(item => item.response.headers.get('idempotency-replayed') === 'true').length, 3);
  assert.deepEqual(Object.keys(memberships[0].data).sort(), ['success', 'userId', 'version']);
  assert.equal(memberships[0].data.version, 2);
  const movedState = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(movedState.users.find(user => user.id === approvedUser.id).facultyId, 'fac_a');
  assert.equal(movedState.settings.facultyModule.accessByUser[approvedUser.id].facultyId, 'fac_a');
  assert.equal(movedState.settings.facultyModule.accessByUser[approvedUser.id].decidedBy, 'u_admin');
  assert.equal(movedState.users.find(user => user.id === approvedUser.id).role, 'faculty_helper');
  assert.deepEqual(movedState.settings.facultyModule.applications, approvedState.settings.facultyModule.applications);
  assert.deepEqual(movedState.tasks, approvedState.tasks);
  assert.equal((await request(membershipPath, adminCookie, membershipBody, { method: 'PATCH', key: 'membership-stale' })).response.status, 409);
  const managedBefore = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal((await request('/api/user/update', adminCookie, { userId: approvedUser.id, realName: 'Must not persist', role: 'organizer' })).response.status, 409);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).users, managedBefore.users);
  const currentLabel = managedBefore.settings.facultyModule.roleCatalog.find(item => item.id === 'fr_design').label;
  assert.equal((await request('/api/faculty/competency/delete', adminCookie, { name: currentLabel })).response.status, 200);
  const legacyMembershipBody = { userId: approvedUser.id, realName: ' Updated Applicant ', username: '@queue_0', role: 'faculty_helper', facultyId: 'fac_b', competencies: [currentLabel] };
  assert.equal((await request('/api/faculty/user/update', adminCookie, legacyMembershipBody)).response.status, 200);
  const legacyMoved = (await writeFixture({ kind: 'verify-persisted-state' }));
  const legacyUser = legacyMoved.users.find(item => item.id === approvedUser.id);
  assert.equal(legacyUser.facultyId, 'fac_b');
  assert.equal(legacyUser.realName, 'Updated Applicant');
  assert.deepEqual(legacyUser.competencies, [currentLabel], 'old form must preserve an existing archived role');
  assert.equal(legacyMoved.settings.facultyModule.accessByUser[approvedUser.id].facultyId, 'fac_b');
  assert.equal(legacyMoved.settings.facultyModule.accessByUser[approvedUser.id].version, 3);
  assert.deepEqual(legacyMoved.settings.facultyModule.accessByUser[approvedUser.id].roleIds, ['fr_design']);
  for (const invalid of [{ competencies: [] }, { competencies: ['unknown'] }, { facultyId: 'all' }]) {
    const denied = await request('/api/faculty/user/update', adminCookie, { ...legacyMembershipBody, ...invalid });
    assert.ok([400, 409].includes(denied.response.status));
    const after = (await writeFixture({ kind: 'verify-persisted-state' }));
    assert.deepEqual(after.users, legacyMoved.users);
    assert.deepEqual(after.settings.facultyModule, legacyMoved.settings.facultyModule);
  }
  assert.equal((await request('/api/faculty/competency/add', adminCookie, { name: currentLabel })).response.status, 200);
  const race = await Promise.all(['approve', 'reject'].map((decision, index) => request('/api/mf/registrations/fa_queue_1/decision', adminCookie,
    { decision, expectedVersion: 5, ...(decision === 'reject' ? { reason: 'Проверь факультет' } : {}) }, { key: `decision-race-${index}` })));
  assert.deepEqual(race.map(result => result.response.status).sort(), [200, 409]);
  async function waitDecisionDeliveries(count) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const state = (await writeFixture({ kind: 'verify-persisted-state' }));
      if ((state.settings.notificationDeliveries || []).filter(item => item.category === 'faculty_registration_decision' && item.status === 'sent').length === count) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Decision outbox did not reach expected sent count');
  }
  await waitDecisionDeliveries(2);
  assert.equal(withoutSqliteWarning(stderr), draftFaultAttempted ? '{"event":"synthetic_decision_write_rejected"}\n{"event":"synthetic_bot_draft_commit_rejected"}\n' : '');
  decisionFaultAttempted = true;
  const failedDecision = await request('/api/mf/registrations/fa_queue_2/decision', adminCookie,
    { decision: 'approve', expectedVersion: 5 }, { key: 'decision-failed-write' });
  assert.equal(failedDecision.response.status, 503);
  const afterFailedDecision = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(afterFailedDecision.settings.facultyModule.applications.find(item => item.id === 'fa_queue_2').status, 'pending');
  assert.equal(afterFailedDecision.users.some(user => user.telegramId === '602'), false);
  assert.equal(afterFailedDecision.settings.notificationDeliveries.some(item => item.dedupeKey === 'faculty-decision:fa_queue_2:6'), false);
  assert.equal(afterFailedDecision.settings.idempotencyRecords.some(item => item.key === 'decision-failed-write'), false);
  assert.equal(telegramCalls.some(call => call.path.endsWith('/sendMessage') && String(call.body.chat_id) === '602'), false);
  assert.match(stderr, /synthetic_decision_write_rejected/);
  const rejected = await request('/api/mf/registrations/fa_queue_2/decision', adminCookie,
    { decision: 'reject', expectedVersion: 5, reason: 'Уточни роль на факультете' }, { key: 'decision-reject' });
  assert.equal(rejected.response.status, 200);
  const rejectedPage = (await request('/api/mf/registrations?status=rejected&search=queue_2', adminCookie)).data;
  assert.equal(rejectedPage.total, 1);
  assert.equal(rejectedPage.applications[0].decision.reason, 'Уточни роль на факультете');
  assert.equal((await request('/api/user/get-or-create', '', { initData: telegramInitData({ id: 602, username: 'queue_2' }) })).response.status, 403);
  await waitDecisionDeliveries(3);
  assert.equal((await request('/api/mf/registrations?status=approved&search=queue_0', adminCookie)).data.applications[0].decision.notificationStatus, 'sent');
  assert.equal((await request('/api/mf/registrations?status=rejected&search=queue_2', adminCookie)).data.applications[0].decision.notificationStatus, 'sent');
  const decisionMessages = telegramCalls.filter(call => /\/send(?:Rich)?Message$/.test(call.path));
  assert.equal(decisionMessages.filter(call => String(call.body.chat_id) === '600'
    && (call.body.rich_message?.html ?? call.body.text ?? '').includes('Заявка одобрена')).length, 1);
  assert.equal(decisionMessages.filter(call => String(call.body.chat_id) === '602'
    && (call.body.rich_message?.html ?? call.body.text ?? '').includes('Уточни роль на факультете')).length, 1);
  assert.equal((await request('/api/faculty/user/add', adminCookie,
    { realName: 'Новый участник', username: {}, role: 'faculty_helper', facultyId: 'fac_b' })).response.status, 400);
  const freshBody = { realName: '  Новая Карточка  ', username: ' fresh_invitee ', role: 'faculty_helper', facultyId: 'fac_b', competencies: [] };
  const fresh = await request('/api/faculty/user/add', adminCookie, freshBody, { key: 'faculty-fresh-invite' });
  assert.equal(fresh.response.status, 200);
  assert.equal(fresh.data.user.username, '@fresh_invitee');
  assert.equal(fresh.data.user.realName, 'Новая Карточка');
  assert.equal(fresh.data.user.registered, false);
  assert.equal(fresh.data.user.telegramId, undefined);
  const freshReplay = await request('/api/faculty/user/add', adminCookie, freshBody, { key: 'faculty-fresh-invite' });
  assert.equal(freshReplay.response.status, 200);
  assert.equal(freshReplay.data.user.id, fresh.data.user.id);
  assert.equal(freshReplay.response.headers.get('idempotency-replayed'), 'true');
  assert.equal((await writeFixture({ kind: 'verify-persisted-state' })).settings.facultyModule.accessByUser[fresh.data.user.id], undefined);
  // Access-change API: exact self scope, atomic decision, durable pre-revocation.
  assert.equal((await request('/api/faculty/access-changes')).response.status, 401);
  assert.equal((await request('/api/faculty/access-changes', memberCookie)).response.status, 403);
  assert.equal((await request('/api/faculty/access-changes?userId=u_admin', facultyBCookie)).response.status, 400);
  assert.equal((await request('/api/mf/access-changes', facultyBCookie)).response.status, 403);
  assert.equal((await request('/api/mf/access-changes', memberCookie)).response.status, 403);
  assert.equal((await request('/api/mf/access-changes?status=wrong', adminCookie)).response.status, 400);
  assert.equal((await request('/api/mf/access-changes?status=', adminCookie)).response.status, 400);
  assert.equal((await request('/api/mf/access-changes?offset=-1', adminCookie)).response.status, 400);
  const changeBody = { facultyId: 'fac_a', primaryRoleId: 'fr_design', requesterId: 'u_admin' };
  assert.equal((await request('/api/faculty/access-change', facultyBCookie, { ...changeBody, userId: 'u_admin' }, { key: 'access-foreign-user' })).response.status, 400);
  assert.equal((await request('/api/faculty/access-change', facultyBCookie, changeBody)).response.status, 400);
  const changeCreated = await request('/api/faculty/access-change', facultyBCookie, changeBody, { key: 'access-create-001' });
  assert.equal(changeCreated.response.status, 200);
  const changeId = changeCreated.data.requestId;
  const changePath = `/api/mf/access-changes/${changeId}/decision`;
  assert.equal((await request('/api/faculty/access-change', facultyBCookie, changeBody, { key: 'access-create-001' })).response.headers.get('idempotency-replayed'), 'true');
  assert.equal((await request('/api/faculty/access-change', facultyBCookie, changeBody, { key: 'access-create-duplicate' })).response.status, 409);
  const selfChanges = await request('/api/faculty/access-changes', facultyBCookie);
  assert.equal(selfChanges.data.requests.length, 1);
  assert.equal(selfChanges.data.requests[0].id, changeId);
  for (const forbidden of ['baseAccessHash', 'telegramId', 'userId', 'user', 'currentRoleIds']) assert.equal(forbidden in selfChanges.data.requests[0], false);
  assert.equal((await request('/api/faculty/access-changes', applicantCookie)).data.requests.length, 0);
  assert.equal((await request('/api/faculty/access-change/cancel', applicantCookie, { requestId: changeId, expectedVersion: 1 }, { key: 'access-other-cancel' })).response.status, 404);
  const adminChanges = await request('/api/mf/access-changes', adminCookie);
  assert.equal(adminChanges.data.requests[0].user.id, 'u_faculty_b');
  assert.equal(JSON.stringify(adminChanges.data).includes('baseAccessHash'), false);
  assert.equal(JSON.stringify(adminChanges.data).includes('telegramId'), false);
  const changeDecision = { expectedVersion: 1, decision: 'approve', roleIds: ['fr_design'] };
  assert.equal((await request(changePath, facultyBCookie, changeDecision, { key: 'access-self-approve' })).response.status, 403);
  const faultRequest = async operationId => {
    const response = await fetch(`http://127.0.0.1:${port}${changePath}`, { method: 'POST', headers: { Cookie: adminCookie, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'access-approve-001', 'X-Request-ID': operationId }, body: JSON.stringify(changeDecision) });
    return response;
  };
  const beforeAccessFault = (await writeFixture({ kind: 'verify-persisted-state' }));
  await writeFile(accessFaultMarker, 'session');
  assert.equal((await faultRequest('access-session-fault')).status, 503);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })), beforeAccessFault);
  await rm(accessFaultMarker);
  assert.equal((await request('/api/faculty/me', facultyBCookie)).response.status, 200, 'failed registry save must preserve the old cached session');
  await writeFile(accessFaultMarker, 'database');
  assert.equal((await faultRequest('access-database-fault')).status, 503);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })), beforeAccessFault);
  await rm(accessFaultMarker);
  assert.equal((await request('/api/faculty/me', facultyBCookie)).response.status, 401, 'durable revocation may precede a failed DB commit, without granting rights');
  const retryCookie = await authenticate(400, 'faculty_b');
  assert.equal((await request('/api/faculty/me', retryCookie)).data.user.facultyId, 'fac_b');
  const approvedChange = await request(changePath, adminCookie, changeDecision, { key: 'access-approve-001' });
  assert.equal(approvedChange.response.status, 200);
  assert.equal((await request('/api/faculty/me', retryCookie)).response.status, 401);
  const changedCookie = await authenticate(400, 'faculty_b');
  assert.equal((await request('/api/faculty/me', changedCookie)).data.user.facultyId, 'fac_a');
  assert.equal((await request(changePath, adminCookie, changeDecision, { key: 'access-approve-001' })).response.headers.get('idempotency-replayed'), 'true');
  assert.equal((await request('/api/faculty/me', changedCookie)).response.status, 200, 'replaying an approval must not revoke a new session');
  const changedState = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(changedState.settings.notificationDeliveries.filter(item => item.dedupeKey === `faculty-access-change:${changeId}:2`).length, 1);
  const backBody = { facultyId: 'fac_b', primaryRoleId: 'fr_design' };
  const backChange = await request('/api/faculty/access-change', changedCookie, backBody, { key: 'access-back-create' });
  const rejectPath = `/api/mf/access-changes/${backChange.data.requestId}/decision`;
  assert.equal((await request(rejectPath, adminCookie, { expectedVersion: 1, decision: 'reject', reason: 'Проверь факультет' }, { key: 'access-back-reject' })).response.status, 200);
  assert.equal((await request('/api/faculty/me', changedCookie)).data.user.facultyId, 'fac_a');
  const cancelledChange = await request('/api/faculty/access-change', changedCookie, backBody, { key: 'access-cancel-create' });
  assert.equal((await request('/api/faculty/access-change/cancel', changedCookie, { requestId: cancelledChange.data.requestId, expectedVersion: 1 }, { key: 'access-cancel-own' })).response.status, 200);
  assert.equal((await request('/api/mf/access-changes?status=cancelled', adminCookie)).data.total, 1);
  console.log('Access-change HTTP passed: scoped DTO/ownership, replay, registry fault rollback, DB fault safe logout, fresh-login access and no revocation on replay.');
  const facultyRemoval = await request('/api/faculty/user/delete', adminCookie, { userId: approvedUser.id, confirmTaskRelease: true });
  assert.equal(facultyRemoval.response.status, 200);
  const revokedState = (await writeFixture({ kind: 'verify-persisted-state' }));
  const revokedAccess = revokedState.settings.facultyModule.accessByUser[approvedUser.id];
  assert.equal(revokedAccess.status, 'revoked');
  assert.equal(revokedAccess.version, 4);
  assert.equal(revokedAccess.decidedBy, 'u_admin');
  assert.equal(revokedAccess.decidedAt, revokedState.users.find(user => user.id === approvedUser.id).deactivatedAt);
  assert.equal(revokedState.settings.facultyModule.applications.find(item => item.id === 'fa_queue_0').status, 'approved', 'approval remains historical');
  assert.equal((await request('/api/auth/me', applicantCookie)).response.status, 401);
  assert.equal((await request('/api/user/get-or-create', '', { initData: telegramInitData({ id: 600, username: 'queue_0' }) })).response.status, 403);
  assert.equal((await request(membershipPath, adminCookie, { ...membershipBody, expectedVersion: 4 }, { method: 'PATCH', key: 'membership-revoked' })).response.status, 409);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).settings.facultyModule.accessByUser[approvedUser.id], revokedAccess);
  assert.equal((await request('/api/faculty/user/update', adminCookie, legacyMembershipBody)).response.status, 409);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).settings.facultyModule.accessByUser[approvedUser.id], revokedAccess);
  assert.equal((await request('/api/faculty/user/delete', adminCookie, { userId: approvedUser.id, confirmTaskRelease: true })).response.status, 200);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).settings.facultyModule.accessByUser[approvedUser.id], revokedAccess);
  const workflowCookie = await authenticate(888888, 'faculty_workflow');
  assert.equal((await request('/api/faculty/tasks/task_workflow', workflowCookie)).response.status, 200);
  const actionPath = '/api/faculty/tasks/task_workflow/action';
  const actionBody = { action: 'start', expectedVersion: 2 };
  const actionBefore = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const [cookie, body, key, status] of [
    [adminCookie, actionBody, 'start-http-core', 404],
    [workflowCookie, { ...actionBody, action: 'accept' }, 'start-http-review', 400],
    [workflowCookie, { ...actionBody, userId: 'u_admin' }, 'start-http-extra', 400],
    [workflowCookie, { action: 'start' }, 'start-http-version', 400],
    [workflowCookie, { ...actionBody, expectedVersion: 1 }, 'start-http-stale', 409],
    [workflowCookie, actionBody, '', 400],
  ]) assert.equal((await request(actionPath, cookie, body, { key })).response.status, status);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks, actionBefore.tasks);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).settings.idempotencyRecords, actionBefore.settings.idempotencyRecords);
  const actionCalls = telegramCalls.length;
  await writeFile(accessFaultMarker, 'database');
  const failedStart = await request(actionPath, workflowCookie, actionBody, { key: 'start-http-success' });
  assert.equal(failedStart.response.status, 503);
  await rm(accessFaultMarker);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })), actionBefore, 'failed start must not commit Task/history/receipt');
  assert.equal((await request('/api/faculty/tasks/task_workflow', workflowCookie)).data.task.version, 2, 'failed write must not publish a new cached Task');
  const started = await request(actionPath, workflowCookie, actionBody, { key: 'start-http-success' });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.version, 3);
  assert.equal(started.data.phase, 'in_progress');
  const actionAfter = (await writeFixture({ kind: 'verify-persisted-state' }));
  const replayStart = await request(actionPath, workflowCookie, actionBody, { key: 'start-http-success' });
  assert.equal(replayStart.response.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(replayStart.data, started.data);
  assert.equal((await request(actionPath, workflowCookie, { ...actionBody, expectedVersion: 3 }, { key: 'start-http-success' })).response.status, 409);
  assert.equal((await request(actionPath, workflowCookie, actionBody, { key: 'start-http-other' })).response.status, 409);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks, actionAfter.tasks);
  assert.equal(telegramCalls.length, actionCalls, 'start does not promise a result/review notification');
  await writeFixture({ kind: 'verify-http-result-setup' });
  const otherCoreCookie = await authenticate(960012, 'http_other_core', 'core');
  const resultPath = '/api/faculty/tasks/task_http_result/action';
  const reviewPath = '/api/mf/tasks/task_http_result/review';
  const submitBody = { action: 'submit', expectedVersion: 2, text: 'PRIVATE HTTP RESULT', link: 'https://example.com/private-http-result' };
  const resultBefore = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const extra of [{ taskId: 'task_workflow' }, { role: 'admin' }, { expectedSubmissionVersion: 1 }]) {
    assert.equal((await request(resultPath, workflowCookie, { ...submitBody, ...extra }, { key: 'result-unknown-fields' })).response.status, 400);
  }
  assert.equal((await request(reviewPath, workflowCookie, { action: 'accept', expectedVersion: 2, expectedSubmissionVersion: 1 }, { key: 'result-faculty-review' })).response.status, 403);
  resultFaultAttempted = true;
  await writeFile(accessFaultMarker, 'database');
  assert.equal((await request(resultPath, workflowCookie, submitBody, { key: 'result-submit-http' })).response.status, 503);
  await rm(accessFaultMarker);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })), resultBefore, 'failed submit must not commit Task/history/receipt/notification');
  const submitted = await Promise.all(['result-submit-http', 'result-submit-race'].map(key => request(resultPath, workflowCookie, submitBody, { key })));
  assert.deepEqual(submitted.map(item => item.response.status).sort(), [200, 409]);
  const submitWinner = submitted.findIndex(item => item.response.status === 200);
  const submitKey = ['result-submit-http', 'result-submit-race'][submitWinner];
  assert.equal(submitted[submitWinner].data.notificationQueued, true);
  assert.doesNotMatch(JSON.stringify(submitted[submitWinner].data), /PRIVATE|private-http-result/);
  const replaySubmit = await request(resultPath, workflowCookie, submitBody, { key: submitKey });
  assert.equal(replaySubmit.response.headers.get('idempotency-replayed'), 'true');
  assert.deepEqual(replaySubmit.data, submitted[submitWinner].data);
  const returnBody = { action: 'return', expectedVersion: 3, expectedSubmissionVersion: 1, reason: 'PRIVATE HTTP REASON' };
  assert.equal((await request(reviewPath, otherCoreCookie, returnBody, { key: 'result-wrong-reviewer' })).response.status, 403);
  assert.equal((await request(reviewPath, memberCookie, { ...returnBody, expectedSubmissionVersion: 2 }, { key: 'result-stale-submission' })).response.status, 409);
  assert.equal((await request(reviewPath, memberCookie, { ...returnBody, reason: '' }, { key: 'result-empty-reason' })).response.status, 400);
  const reviewed = await Promise.all(['result-return-one', 'result-return-two'].map(key => request(reviewPath, memberCookie, returnBody, { key })));
  assert.deepEqual(reviewed.map(item => item.response.status).sort(), [200, 409]);
  const returnKey = ['result-return-one', 'result-return-two'][reviewed.findIndex(item => item.response.status === 200)];
  assert.equal((await request(reviewPath, memberCookie, returnBody, { key: returnKey })).response.headers.get('idempotency-replayed'), 'true');
  const resubmitted = await request(resultPath, workflowCookie, { ...submitBody, expectedVersion: 4 }, { key: 'result-resubmit-http' });
  assert.equal(resubmitted.response.status, 200);
  assert.equal((await request(reviewPath, memberCookie, { action: 'accept', expectedVersion: 5, expectedSubmissionVersion: 1 }, { key: 'result-old-review' })).response.status, 409);
  const acceptBody = { action: 'accept', expectedVersion: 5, expectedSubmissionVersion: 2 };
  const accepted = await request(reviewPath, adminCookie, acceptBody, { key: 'result-accept-http' });
  assert.equal(accepted.response.status, 200);
  assert.equal(accepted.data.phase, 'completed');
  assert.equal((await request(reviewPath, adminCookie, acceptBody, { key: 'result-accept-http' })).response.headers.get('idempotency-replayed'), 'true');
  await writeFixture({ kind: 'verify-workflow-flush' });
  const resultAfter = (await writeFixture({ kind: 'verify-persisted-state' }));
  const resultTask = resultAfter.tasks.find(task => task.id === 'task_http_result');
  assert.equal(resultTask.version, 6);
  assert.deepEqual(resultTask.facultyWorkflow.history.map(event => event.action), ['start', 'submit', 'return', 'submit', 'accept']);
  const resultIntents = resultAfter.settings.notificationDeliveries.filter(item => item.category === 'faculty_task' && decodeURIComponent(item.dedupeKey).includes('task_http_result'));
  assert.equal(resultIntents.length, 6, 'replays/races must not duplicate the 2+1+2+1 notification intents');
  assert.equal(new Set(resultIntents.map(item => item.dedupeKey)).size, 6);
  {
  const resultReadPath = '/api/faculty/tasks/task_http_result/workflow';
  const firstPage = await request(resultReadPath + '?limit=2', workflowCookie);
  assert.equal(firstPage.response.status, 200);
  assert.equal(firstPage.response.headers.get('cache-control'), 'no-store');
  assert.equal(firstPage.data.mode, 'review');
  assert.equal(firstPage.data.phase, 'completed');
  assert.equal(firstPage.data.shared, true);
  assert.equal(firstPage.data.submission.text, 'PRIVATE HTTP RESULT');
  assert.equal(firstPage.data.submission.submittedByLabel, 'Вы');
  const secondPage = await request(resultReadPath + '?limit=2&after=' + firstPage.data.nextAfter, workflowCookie);
  const thirdPage = await request(resultReadPath + '?limit=2&after=' + secondPage.data.nextAfter, workflowCookie);
  assert.deepEqual([...firstPage.data.history, ...secondPage.data.history, ...thirdPage.data.history].map(event => event.action), ['start', 'submit', 'return', 'submit', 'accept']);
  assert.equal(thirdPage.data.nextAfter, null);
  assert.doesNotMatch(JSON.stringify(firstPage.data), /"(?:actorId|submittedBy|telegramId|assigneeNotes|completionComments|creatorId|assignedTo|role)":/);
  assert.equal((await request('/api/mf/tasks/task_http_result/workflow', memberCookie)).response.status, 200);
  assert.equal((await request('/api/mf/tasks/task_http_result/workflow', adminCookie)).response.status, 200);
  assert.equal((await request('/api/mf/tasks/task_http_result/workflow', otherCoreCookie)).response.status, 404);
  assert.equal((await request('/api/mf/tasks/task_http_result/workflow', workflowCookie)).response.status, 403);
  for (const id of ['task_b', 'task_core', 'missing']) {
    assert.equal((await request('/api/faculty/tasks/' + id + '/workflow', workflowCookie)).response.status, 404);
  }
  for (const query of ['limit=0', 'limit=51', 'limit=2&limit=3', 'after=-1', 'after=999', 'userId=u_admin']) {
    assert.equal((await request(resultReadPath + '?' + query, workflowCookie)).response.status, 400);
  }
  const legacyWorkflow = await request('/api/faculty/tasks/task_legacy_all/workflow', changedCookie);
  assert.equal(legacyWorkflow.response.status, 200);
  assert.deepEqual(legacyWorkflow.data, { taskId: 'task_legacy_all', taskVersion: resultAfter.tasks.find(task => task.id === 'task_legacy_all').version, mode: 'legacy' });
  }
  assert.doesNotMatch(JSON.stringify(telegramCalls.filter(call => call.path.endsWith('/sendMessage') && call.body.text.includes('факультетск'))), /PRIVATE HTTP|private-http-result/);
  await writeFixture({ kind: 'verify-discussion-setup' });
  const otherParticipantCookie = await authenticate(960013, 'http_other_faculty');
  const discussionPath = '/api/faculty/tasks/task_http_result/discussion';
  const commentPath = '/api/faculty/tasks/task_http_result/comment';
  const beforeComment = (await writeFixture({ kind: 'verify-persisted-state' }));
  const commentBody = { expectedVersion: beforeComment.tasks.find(task => task.id === 'task_http_result').version, text: 'PRIVATE COMMENT A' };
  for (const extra of [{ participantId: 'u_http_other_faculty' }, { side: 'coordinator' }, { assigneeId: 'u_admin' }]) assert.equal((await request(commentPath, workflowCookie, { ...commentBody, ...extra }, { key: 'comment-spoof-target' })).response.status, 400);
  discussionFaultAttempted = true;
  await writeFile(accessFaultMarker, 'database');
  assert.equal((await request(commentPath, workflowCookie, commentBody, { key: 'comment-failed-write' })).response.status, 503);
  await rm(accessFaultMarker);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })), beforeComment);
  assert.equal((await request(commentPath, workflowCookie, commentBody, { key: 'comment-failed-write' })).response.status, 200);
  assert.equal((await request(commentPath, workflowCookie, commentBody, { key: 'comment-failed-write' })).response.headers.get('idempotency-replayed'), 'true');
  let thread = await request(discussionPath, otherParticipantCookie);
  assert.deepEqual(thread.data.messages, []);
  assert.equal((await request(commentPath, otherParticipantCookie, { expectedVersion: thread.data.taskVersion, text: 'PRIVATE COMMENT B' }, { key: 'comment-b-http' })).response.status, 200);
  thread = await request(discussionPath, workflowCookie);
  assert.deepEqual(thread.data.messages.map(item => item.text), ['PRIVATE COMMENT A']);
  const coreCommentPath = '/api/mf/tasks/task_http_result/comment';
  assert.equal((await request(coreCommentPath, memberCookie, { expectedVersion: thread.data.taskVersion, participantId: 'u_faculty_workflow', text: 'PRIVATE REPLY A' }, { key: 'comment-author-http' })).response.status, 200);
  thread = await request('/api/mf/tasks/task_http_result/discussion?participantId=u_faculty_workflow&limit=1', memberCookie);
  assert.equal(thread.data.messages.length, 1);
  const nextThread = await request('/api/mf/tasks/task_http_result/discussion?participantId=u_faculty_workflow&after=' + thread.data.nextAfter, memberCookie);
  assert.deepEqual(nextThread.data.messages.map(item => item.text), ['PRIVATE REPLY A']);
  assert.equal((await request('/api/mf/tasks/task_http_result/discussion?participantId=u_faculty_workflow', otherCoreCookie)).response.status, 404);
  assert.equal((await request(discussionPath + '?participantId=u_faculty_workflow', otherParticipantCookie)).response.status, 400);
  assert.doesNotMatch(JSON.stringify((await request('/api/faculty/tasks/task_http_result/workflow', workflowCookie)).data), /PRIVATE COMMENT|PRIVATE REPLY/);
  const versionForRace = nextThread.data.taskVersion;
  const commentRace = await Promise.all([workflowCookie, otherParticipantCookie].map((cookie, index) => request(commentPath, cookie, { expectedVersion: versionForRace, text: 'RACE ' + index }, { key: 'comment-race-' + index })));
  assert.deepEqual(commentRace.map(item => item.response.status).sort(), [200, 409]);
  await writeFixture({ kind: 'verify-http-result-cleanup' });
  const workflowBeforeRevocation = (await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_workflow');
  const revokeWorkflow = await request('/api/faculty/user/delete', adminCookie, { userId: 'u_faculty_workflow' });
  assert.equal(revokeWorkflow.response.status, 200, 'a review assignment must not block revoking access');
  assert.deepEqual(revokeWorkflow.data.impact.activeTaskIds, []);
  assert.deepEqual(revokeWorkflow.data.impact.retainedReviewTaskIds, ['task_workflow']);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_workflow'), workflowBeforeRevocation);
  await writeFixture({ kind: 'verify-reminder-throttle' });
  const reminderCallStart = telegramCalls.length;
  const reminderRequest = request('/api/task/notify', adminCookie, { taskId: 'task_reminder_race' });
  reminderRequest.catch(() => {});
  let waitingDelivery;
  for (let attempt = 0; attempt < 150; attempt++) {
    waitingDelivery = await writeFixture({ kind: 'verify-reminder-pending' });
    if (waitingDelivery) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(waitingDelivery, 'second reminder must enter the real sender throttle wait');
  await writeFixture({ kind: 'verify-reminder-reassign' });
  const reminderResponse = await reminderRequest;
  assert.equal(reminderResponse.response.status, 200);
  assert.equal(reminderResponse.data.delivered, 1, JSON.stringify((await writeFixture({ kind: 'verify-persisted-state' })).settings.notificationDeliveries.filter(delivery => delivery.category === 'task_reminder').map(delivery => ({ recipient: delivery.recipientId, status: delivery.status, code: delivery.lastErrorCode }))));
  const reminderCalls = telegramCalls.slice(reminderCallStart)
    .filter(call => /\/send(?:Rich)?Message$/.test(call.path))
    .map(call => ({ chatId: String(call.body.chat_id), text: call.body.rich_message?.html ?? call.body.text ?? '' }))
    .filter(call => call.text.includes('Reminder race privacy'));
  assert.equal(reminderCalls.length, 1, 'reassignment during throttle must prevent the second actual Telegram request');
  assert.equal(reminderCalls[0].chatId, '910001');
  assert.ok(reminderCalls[0].text.includes('Private A reminder'));
  assert.equal(reminderCalls[0].text.includes('Private B reminder'), false);
  const finalReminderState = (await writeFixture({ kind: 'verify-persisted-state' }));
  assert.equal(finalReminderState.settings.notificationDeliveries.find(delivery => delivery.id === waitingDelivery.id).lastErrorCode, 'stale_task_reminder');
  assert.equal(finalReminderState.messages.u_reminder_a.some(message => message.text.includes('Reminder race privacy') && message.text.includes('Private B reminder')), false);
  for (const mode of ['revocation', 'binding', 'event', 'comment']) {
    await writeFixture({ kind: 'verify-workflow-intent-setup', mode });
    const callStart = telegramCalls.length;
    const run = writeFixture({ kind: 'verify-workflow-flush' });
    run.catch(() => {});
    let pending;
    for (let attempt = 0; attempt < 150; attempt++) {
      pending = await writeFixture({ kind: 'verify-workflow-intent-pending', mode });
      if (pending) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(pending, mode + ': workflow delivery must reach real sender throttle');
    if (mode === 'comment') {
      const login = await request('/api/user/get-or-create', '', { initData: telegramInitData({ id: 950031, username: 'intent_commenta' }) });
      const cookie = login.response.headers.get('set-cookie').split(';')[0];
      const comment = await request('/api/faculty/tasks/task_intent_comment/comment', cookie, { expectedVersion: 4, text: 'PRIVATE COMMENT DURING THROTTLE' }, { key: 'held-workflow-comment' });
      assert.equal(comment.response.status, 200);
    } else await writeFixture({ kind: 'verify-workflow-intent-change', mode });
    await run;
    const index = ['revocation', 'binding', 'event', 'comment'].indexOf(mode);
    const sends = telegramCalls.slice(callStart).filter(call => /\/send(?:Rich)?Message$/.test(call.path)
      && [String(950001 + index * 10), String(950002 + index * 10)].includes(String(call.body.chat_id)));
    assert.equal(sends.length, mode === 'comment' ? 2 : 1, mode + ': current workflow event survives private comment; superseded/revoked event never sends');
    assert.equal(String(sends[0].body.chat_id), String(950001 + index * 10));
    assert.doesNotMatch(JSON.stringify(sends), /PRIVATE|private-result|message_thread_id/);
    assert.equal(sends[0].body.reply_markup.inline_keyboard[0][0].callback_data, 'task_view:task_intent_' + mode);
    const latest = (await writeFixture({ kind: 'verify-persisted-state' }));
    const task = latest.tasks.find(task => task.id === 'task_intent_' + mode);
    assert.equal(task.version, ['event', 'comment'].includes(mode) ? 5 : 4, 'binding/access proof must be independent of Task version');
    const delivery = latest.settings.notificationDeliveries.find(item => item.id === pending.id);
    assert.equal(delivery.status, mode === 'comment' ? 'sent' : 'failed');
    if (mode !== 'comment') assert.equal(delivery.lastErrorCode, 'stale_faculty_task');
  }
  await writeFixture({ kind: 'verify-scheduled-setup' });
  const scheduledCallsStart = telegramCalls.length;
  const scheduledRun = writeFixture({ kind: 'verify-scheduled-run' });
  scheduledRun.catch(() => {});
  await Promise.race([scheduledSendHeld, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Scheduled worker did not reach the final mock send hold')), 5000); timer.unref(); })]);
  await writeFixture({ kind: 'verify-scheduled-advance-cycle' });
  releaseScheduledSend();
  await scheduledRun;
  const afterScheduled = (await writeFixture({ kind: 'verify-persisted-state' }));
  const lateTask = afterScheduled.tasks.find(task => task.id === 'task_scheduled_late');
  assert.equal(lateTask.version, 2, 'late worker ack must not overwrite a newer cycle/version');
  assert.equal(lateTask.reminders[0].sentAt, undefined);
  assert.equal(lateTask.reminders[1].sentAt, '2026-10-25T18:00:00.000Z');
  const successTask = afterScheduled.tasks.find(task => task.id === 'task_scheduled_success');
  assert.equal(successTask.version, 2, 'two current sibling reminders must acknowledge with one version increment');
  assert.ok(successTask.reminders.every(reminder => reminder.sentAt));
  const scheduledCalls = telegramCalls.slice(scheduledCallsStart).filter(call => sendsTelegramMessage(call.path) && /Scheduled (late|success) ack/.test(telegramBodyText(call.body)));
  assert.equal(scheduledCalls.filter(call => telegramBodyText(call.body).includes('Scheduled late ack')).length, 4);
  assert.equal(scheduledCalls.filter(call => telegramBodyText(call.body).includes('Scheduled success ack')).length, 4);
  for (const mode of ['revocation', 'binding', 'cycle']) {
    await writeFixture({ kind: 'verify-prefetch-setup', mode });
    const callStart = telegramCalls.length;
    const run = writeFixture({ kind: 'verify-scheduled-run' });
    run.catch(() => {});
    let pending;
    for (let attempt = 0; attempt < 150; attempt++) {
      pending = await writeFixture({ kind: 'verify-prefetch-pending', mode });
      if (pending) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(pending, mode + ': real scheduled delivery must reach throttle wait');
    await writeFixture({ kind: 'verify-prefetch-change', mode });
    await run;
    const sent = telegramCalls.slice(callStart).filter(call => sendsTelegramMessage(call.path) && telegramBodyText(call.body).includes('Prefetch ' + mode));
    assert.equal(sent.length, 1, mode + ': second request must be rejected after throttle');
    const latest = (await writeFixture({ kind: 'verify-persisted-state' }));
    const task = latest.tasks.find(task => task.id === 'task_prefetch_' + mode);
    assert.equal(task.version, 1, 'no task-version change masks the independent ' + mode + ' check');
    assert.equal(task.reminders[0].sentAt, mode === 'cycle' ? '2026-10-25T18:00:00.000Z' : undefined, 'late ack must preserve the current ' + mode + ' state');
    assert.equal(latest.settings.notificationDeliveries.find(delivery => delivery.id === pending.id).lastErrorCode, 'stale_task_reminder');
  }
  await writeFixture({ kind: 'verify-partial-setup' });
  const partialCallsStart = telegramCalls.length;
  await writeFixture({ kind: 'verify-scheduled-run' });
  const partialBeforeRetry = (await writeFixture({ kind: 'verify-persisted-state' }));
  const partialTask = partialBeforeRetry.tasks.find(task => task.id === 'task_partial_retry');
  assert.equal(partialTask.version, 1, 'a partial sibling must not change task version or invalidate other queued contexts');
  assert.ok(partialTask.reminders.every(reminder => !reminder.sentAt));
  const partialDeliveries = partialBeforeRetry.settings.notificationDeliveries.filter(delivery => delivery.text.includes('Scheduled partial retry'));
  assert.equal(partialDeliveries.length, 4);
  assert.equal(partialDeliveries.filter(delivery => delivery.status === 'sent').length, 3);
  assert.equal(partialDeliveries.filter(delivery => delivery.status === 'retry').length, 1);
  const partialMessageIds = Object.fromEntries(['u_partial_a', 'u_partial_b'].map(id => [id, partialBeforeRetry.messages[id].map(message => message.id)]));
  await writeFixture({ kind: 'verify-partial-ready' });
  await writeFixture({ kind: 'verify-scheduled-run' });
  const partialAfterRetry = (await writeFixture({ kind: 'verify-persisted-state' }));
  const finalPartialTask = partialAfterRetry.tasks.find(task => task.id === 'task_partial_retry');
  assert.equal(finalPartialTask.version, 2);
  assert.ok(finalPartialTask.reminders.every(reminder => reminder.sentAt));
  assert.equal(finalPartialTask.reminders[0].sentAt, finalPartialTask.reminders[1].sentAt);
  const finalPartialDeliveries = partialAfterRetry.settings.notificationDeliveries.filter(delivery => delivery.text.includes('Scheduled partial retry'));
  assert.deepEqual(finalPartialDeliveries.map(delivery => [delivery.id, delivery.dedupeKey]), partialDeliveries.map(delivery => [delivery.id, delivery.dedupeKey]), 'retry must reuse all four durable records and keys');
  assert.ok(finalPartialDeliveries.every(delivery => delivery.status === 'sent'));
  for (const delivery of finalPartialDeliveries) assert.equal(delivery.attempts, partialDeliveries.find(previous => previous.id === delivery.id).status === 'retry' ? 2 : 1);
  for (const id of ['u_partial_a', 'u_partial_b']) assert.deepEqual(partialAfterRetry.messages[id].map(message => message.id), partialMessageIds[id], 'already-sent in-app messages must not duplicate');
  const partialCalls = telegramCalls.slice(partialCallsStart).filter(call => sendsTelegramMessage(call.path) && telegramBodyText(call.body).includes('Scheduled partial retry'));
  assert.equal(partialCalls.length, 5, 'three successful sends plus one rate limit and its sole retry');
  assert.equal(partialCalls.filter(call => String(call.body.chat_id) === '940001').length, 2);
  assert.equal(partialCalls.filter(call => String(call.body.chat_id) === '940002').length, 3);
  const legacyArchive = await request('/api/task/archive/preview', adminCookie, {});
  const beforeLegacyClear = (await writeFixture({ kind: 'verify-persisted-state' }));
  const legacyClear = await request('/api/task/archive/clear', adminCookie, { taskIds: legacyArchive.data.taskIds });
  assert.equal(legacyClear.response.status, 200, 'legacy-only closed tasks remain clearable even with active workflow tasks');
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.filter(task => task.facultyWorkflow !== undefined), beforeLegacyClear.tasks.filter(task => task.facultyWorkflow !== undefined));
  await writeFixture({ kind: 'verify-archive-workflow-setup' });
  const archivePreview = await request('/api/task/archive/preview', adminCookie, {});
  assert.ok(archivePreview.data.taskIds.includes('task_workflow_closed_archive'));
  const seasonPreview = await request('/api/task/season-reset/preview', adminCookie, {});
  const protectedBefore = (await writeFixture({ kind: 'verify-persisted-state' }));
  for (const [route, body] of [
    ['/api/task/archive/clear', { taskIds: archivePreview.data.taskIds }],
    ['/api/task/season-reset', { taskIds: seasonPreview.data.taskIds, confirmation: 'СБРОСИТЬ СЕЗОН' }],
  ]) {
    const denied = await request(route, adminCookie, body);
    assert.equal(denied.response.status, 409);
    assert.equal(denied.data.code, 'review_required');
    assert.match(denied.data.error, /История факультетских задач сохраняется/);
    assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })), protectedBefore, 'bulk rejection must precede all persistence changes');
  }
  assert.equal((await request('/api/faculty/tasks/task_workflow', workflowCookie)).response.status, 401);
  assert.equal((await request('/api/auth/me', workflowCookie)).response.status, 401);
  assert.equal((await request('/api/faculty/tasks/task_workflow/workflow', workflowCookie)).response.status, 401);
  assert.equal((await request(actionPath, workflowCookie, actionBody, { key: 'start-http-success' })).response.status, 401, 'receipt must not restore revoked session');
  assert.equal((await request('/api/faculty/user/delete', adminCookie, { userId: 'u_faculty_workflow', confirmTaskRelease: true })).response.status, 200);
  assert.deepEqual((await writeFixture({ kind: 'verify-persisted-state' })).tasks.find(task => task.id === 'task_workflow'), workflowBeforeRevocation);
  // MF06 actual production-auth preview -> atomic batch -> outbox -> private visibility.
  await writeFixture({ kind: 'verify-workflow-flush' });
  await writeFixture({ kind: 'verify-batch-setup', mode: 'five' });
  const batchInput = { selector: { faculties: ['batch_f0', 'batch_f1', 'batch_f2', 'batch_f3', 'batch_f4'], audience: 'all' }, task: { title: 'HTTP batch assignment', description: 'PRIVATE ASSIGNMENT DESCRIPTION', deadline: '2030-12-31' } };
  assert.equal((await request('/api/mf/task-batches/preview', changedCookie, batchInput)).response.status, 403);
  assert.equal((await request('/api/mf/task-batches/preview', memberCookie, { ...batchInput, assignedTo: ['u_admin'] })).response.status, 400);
  const batchPreview = await request('/api/mf/task-batches/preview', memberCookie, batchInput);
  assert.equal(batchPreview.response.status, 200); assert.equal(batchPreview.data.totalRecipients, 6);
  const batchBody = { ...batchInput, expectedFingerprint: batchPreview.data.fingerprint };
  const batchBeforeFault = await writeFixture({ kind: 'verify-batch-read' });
  await writeFile(accessFaultMarker, 'database'); batchFaultAttempted = true;
  const batchFailed = await request('/api/mf/task-batches', memberCookie, batchBody, { key: 'batch-http-commit' });
  await rm(accessFaultMarker);
  assert.equal(batchFailed.response.status, 503);
  assert.deepEqual(await writeFixture({ kind: 'verify-batch-read' }), batchBeforeFault, 'failed batch commit must preserve whole DB including receipts and outbox');
  const batchCreated = await request('/api/mf/task-batches', memberCookie, batchBody, { key: 'batch-http-commit' });
  assert.equal(batchCreated.response.status, 200, JSON.stringify(batchCreated.data)); assert.equal(batchCreated.data.rows.length, 5);
  const batchReplay = await request('/api/mf/task-batches', memberCookie, batchBody, { key: 'batch-http-commit' });
  assert.equal(batchReplay.response.headers.get('idempotency-replayed'), 'true'); assert.deepEqual(batchReplay.data, batchCreated.data);
  await writeFixture({ kind: 'verify-workflow-flush' });
  const batchStatus = await request('/api/mf/task-batches/' + batchCreated.data.batchId, memberCookie);
  const batchCoreState = await request('/api/state', memberCookie);
  assert.equal(batchCoreState.response.status, 200);
  assert.ok(batchCreated.data.rows.every(row => batchCoreState.data.tasks.some(task => task.id === row.taskId)), 'all created faculty Tasks must be visible in current core MF state');
  assert.equal(batchStatus.data.rows.reduce((n, row) => n + row.notification.sent, 0), 2);
  assert.equal(batchStatus.data.rows.reduce((n, row) => n + row.notification.unbound, 0), 4);
  const batchOwnCookie = await authenticate(992001, 'u_batch_five_0');
  const ownBatchList = await request('/api/faculty/my-tasks', batchOwnCookie);
  const ownTaskId = batchCreated.data.rows[0].taskId;
  assert.equal(ownBatchList.data.tasks.some(task => task.id === ownTaskId), true);
  assert.equal(ownBatchList.data.tasks.some(task => task.id === batchCreated.data.rows[1].taskId), false);
  assert.equal((await request('/api/faculty/tasks/' + batchCreated.data.rows[1].taskId + '/workflow', batchOwnCookie)).response.status, 404);
  assert.equal((await request('/api/mf/task-batches/' + batchCreated.data.batchId, adminCookie)).response.status, 200);
  const staleBatchPreview = await request('/api/mf/task-batches/preview', memberCookie, batchInput);
  await writeFixture({ kind: 'verify-batch-change', userId: 'u_batch_five_0', mode: 'aba' });
  const staleBatchBefore = await writeFixture({ kind: 'verify-batch-read' });
  assert.equal((await request('/api/mf/task-batches', memberCookie, { ...batchInput, expectedFingerprint: staleBatchPreview.data.fingerprint }, { key: 'stale-batch-http' })).response.status, 409);
  assert.deepEqual(await writeFixture({ kind: 'verify-batch-read' }), staleBatchBefore);
  // Authorization still precedes replay; audience changes do not lose a durable core receipt.
  assert.deepEqual((await request('/api/mf/task-batches', memberCookie, batchBody, { key: 'batch-http-commit' })).data, batchCreated.data);
  for (const mode of ['revoke', 'binding', 'aba']) {
    await writeFixture({ kind: 'verify-workflow-flush' });
    await writeFixture({ kind: 'verify-batch-setup', mode });
    const input = { ...batchInput, selector: { faculties: ['batch_f0'], audience: 'all', userIds: [0, 1].map(i => 'u_batch_' + mode + '_' + i) } };
    const preview = await request('/api/mf/task-batches/preview', memberCookie, input);
    const callStart = telegramCalls.length;
    const created = await request('/api/mf/task-batches', memberCookie, { ...input, expectedFingerprint: preview.data.fingerprint }, { key: 'batch-held-' + mode });
    assert.equal(created.response.status, 200);
    let pending;
    for (let attempt = 0; attempt < 150; attempt++) {
      const current = await writeFixture({ kind: 'verify-batch-read' });
      pending = current.settings.notificationDeliveries.find(item => item.recipientId === 'u_batch_' + mode + '_1' && item.status === 'sending');
      if (pending) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(pending, mode + ': assigned notice must reach real pre-fetch throttle');
    await writeFixture({ kind: 'verify-batch-change', userId: 'u_batch_' + mode + '_1', mode });
    await writeFixture({ kind: 'verify-workflow-flush' });
    const index = ['five', 'revoke', 'binding', 'aba'].indexOf(mode);
    const sends = telegramCalls.slice(callStart).filter(call => sendsTelegramMessage(call.path)
      && [String(992001 + index * 10), String(992002 + index * 10)].includes(String(call.body.chat_id)));
    assert.equal(sends.length, 1, mode + ': stale assignment cannot reach Telegram');
    assert.doesNotMatch(JSON.stringify(sends), /PRIVATE|message_thread_id/);
    const latest = await writeFixture({ kind: 'verify-batch-read' });
    assert.equal(latest.tasks.find(task => task.id === created.data.rows[0].taskId).version, 1, 'access/binding guards must work independently of Task version');
    assert.equal(latest.settings.notificationDeliveries.find(item => item.id === pending.id).lastErrorCode, 'stale_faculty_task');
  }
  await writeFixture({ kind: 'verify-batch-setup', mode: 'retry' });
  const retryInput = { ...batchInput, selector: { faculties: ['batch_f0'], audience: 'all', userIds: ['u_batch_retry_0', 'u_batch_retry_1'] } };
  const retryPreview = await request('/api/mf/task-batches/preview', memberCookie, retryInput);
  const retryBody = { ...retryInput, expectedFingerprint: retryPreview.data.fingerprint };
  const concurrentBatch = await Promise.all([0, 1].map(() => request('/api/mf/task-batches', memberCookie, retryBody, { key: 'batch-concurrent-retry' })));
  assert.deepEqual(concurrentBatch.map(item => item.response.status), [200, 200]);
  assert.deepEqual(concurrentBatch[0].data, concurrentBatch[1].data);
  await writeFixture({ kind: 'verify-workflow-flush' });
  const retryStatus = await request('/api/mf/task-batches/' + concurrentBatch[0].data.batchId, memberCookie);
  assert.deepEqual(retryStatus.data.rows[0].notification, { queued: 0, sent: 1, retry: 1, failed: 0, unbound: 0 });
  const retryBefore = await writeFixture({ kind: 'verify-batch-read' });
  const retryIds = retryBefore.settings.notificationDeliveries.filter(item => item.recipientId?.startsWith('u_batch_retry_')).map(item => item.id);
  await writeFixture({ kind: 'verify-batch-retry-due' }); await writeFixture({ kind: 'verify-workflow-flush' });
  const retryAfter = await writeFixture({ kind: 'verify-batch-read' });
  const retryDeliveries = retryAfter.settings.notificationDeliveries.filter(item => item.recipientId?.startsWith('u_batch_retry_'));
  assert.deepEqual(retryDeliveries.map(item => item.id), retryIds); assert.deepEqual(retryDeliveries.map(item => item.attempts), [1, 2]);
  assert.equal((await request('/api/mf/task-batches/' + concurrentBatch[0].data.batchId, memberCookie)).data.rows[0].notification.sent, 2);
  assert.equal(telegramCalls.filter(call => sendsTelegramMessage(call.path) && String(call.body.chat_id) === '992041').length, 1);
  const emptyInput = { ...batchInput, selector: { faculties: ['batch_f5'], audience: 'all' } };
  const emptyPreview = await request('/api/mf/task-batches/preview', memberCookie, emptyInput);
  assert.equal(emptyPreview.data.totalRecipients, 0);
  const emptyBefore = await writeFixture({ kind: 'verify-batch-read' });
  assert.equal((await request('/api/mf/task-batches', memberCookie, { ...emptyInput, expectedFingerprint: emptyPreview.data.fingerprint, confirmEmpty: true }, { key: 'batch-empty-actual' })).response.status, 409);
  assert.deepEqual(await writeFixture({ kind: 'verify-batch-read' }), emptyBefore);
  await writeFixture({ kind: 'verify-mf-query-setup' }); await writeFixture({ kind: 'verify-workflow-flush' });
  const mfCookie = await authenticate(993001, 'mf_query');
  const mfFirst = await request('/api/mf/tasks?q=MF07&limit=20', memberCookie);
  assert.equal(mfFirst.response.status, 200); assert.equal(mfFirst.data.total, 55); assert.equal(mfFirst.data.tasks.length, 20);
  const mfSecond = await request('/api/mf/tasks?q=MF07&limit=20&after=' + mfFirst.data.nextAfter, memberCookie);
  const mfThird = await request('/api/mf/tasks?q=MF07&limit=20&after=' + mfSecond.data.nextAfter, memberCookie);
  assert.equal(new Set([...mfFirst.data.tasks, ...mfSecond.data.tasks, ...mfThird.data.tasks].map(task => task.id)).size, 55);
  assert.doesNotMatch(JSON.stringify(mfFirst.data), /PRIVATE|mf_query_55|telegramId|username|assigneeNotes|drafts/);
  for (const path of ['/api/mf/tasks', '/api/mf/tasks/mf_query_0', '/api/mf/tasks/mf_query_0/history']) assert.equal((await request(path, mfCookie)).response.status, 403);
  for (const query of ['limit=51', 'from=2026-02-30', 'status=waiting', 'overdue=true', 'q=MF07&after=' + mfFirst.data.nextAfter + '&facultyId=fac_b', 'q=x&q=y']) assert.equal((await request('/api/mf/tasks?' + query, memberCookie)).response.status, 400);
  assert.equal((await request('/api/mf/tasks/mf_query_55', memberCookie)).response.status, 404);
  const mfObserver = await request('/api/mf/tasks/mf_query_0', otherCoreCookie);
  assert.equal(mfObserver.response.status, 200); assert.deepEqual(mfObserver.data.workflow.allowedActions, []);
  assert.doesNotMatch(JSON.stringify(mfObserver.data), /PRIVATE|private-mf07|assigneeNotes|telegramId|username/);
  assert.equal((await request('/api/mf/tasks/mf_query_0', memberCookie)).data.workflow.submission.text, 'PRIVATE MF07 RESULT');
  assert.equal((await request('/api/mf/tasks/mf_query_0/workflow', otherCoreCookie)).response.status, 404);
  const mfHistory = await request('/api/mf/tasks/mf_query_0/history?limit=1', otherCoreCookie);
  assert.equal(mfHistory.response.status, 200); assert.equal(mfHistory.data.history.length, 1); assert.doesNotMatch(JSON.stringify(mfHistory.data), /PRIVATE/);
  assert.equal((await request('/api/mf/tasks/mf_query_0/discussion?participantId=u_mf_query', otherCoreCookie)).response.status, 404);
  assert.equal((await request('/api/mf/tasks/mf_query_0/review', otherCoreCookie, { action: 'accept', expectedVersion: 3, expectedSubmissionVersion: 1 }, { key: 'mf-observer-denied' })).response.status, 403);
  const mfReadBefore = await writeFixture({ kind: 'verify-persisted-state' });
  const mfFilters = await request('/api/mf/tasks?q=MF07&status=review&authorId=u_member&assigneeId=u_mf_query&facultyId=fac_a&from=2030-12-31&to=2030-12-31', memberCookie);
  assert.equal(mfFilters.data.total, 1); assert.equal(mfFilters.data.summary.review, 1);
  assert.deepEqual(await writeFixture({ kind: 'verify-persisted-state' }), mfReadBefore, 'read-only filters/detail/history must not save');
  assert.equal((await request('/api/mf/tasks/mf_query_0/review', memberCookie, { action: 'accept', expectedVersion: 3, expectedSubmissionVersion: 1 }, { key: 'mf-author-accept' })).response.status, 200);
  await writeFixture({ kind: 'verify-workflow-flush' });
  const cleanupState = await writeFixture({ kind: 'verify-persisted-state' });
  const oldSubmits = cleanupState.settings.notificationDeliveries.filter(d => d.category === 'faculty_task' && decodeURIComponent(d.dedupeKey).includes('"taskId":"mf_query_0"') && decodeURIComponent(d.dedupeKey).includes('"action":"submit"'));
  assert.ok(oldSubmits.length > 0); assert.ok(oldSubmits.every(d => d.status === 'sent' && d.telegramDeletedAt));
  for (const notice of oldSubmits) assert.ok(telegramCalls.some(c => c.path.endsWith('/deleteMessage') && String(c.body.chat_id) === notice.chatId && c.body.message_id === notice.telegramMessageId));
  await writeFixture({ kind: 'verify-cleanup-fixture' });
  await writeFixture({ kind: 'verify-workflow-flush' });
  let cleanupRetryState = await writeFixture({ kind: 'verify-persisted-state' });
  let cleanupRetry = cleanupRetryState.settings.notificationDeliveries.find(d => d.id === 'cleanup-903001');
  assert.equal(cleanupRetry.status, 'sent'); assert.equal(cleanupRetry.telegramDeleteErrorCode, 'telegram_429');
  assert.ok(Date.parse(cleanupRetry.telegramDeleteRetryAt) - Date.now() > 110000);
  await writeFixture({ kind: 'verify-workflow-flush' });
  cleanupRetryState = await writeFixture({ kind: 'verify-persisted-state' });
  for (const messageId of [903002, 903004]) assert.ok(cleanupRetryState.settings.notificationDeliveries.find(d => d.id === 'cleanup-' + messageId).telegramDeleteAbandonedAt);
  assert.ok(cleanupRetryState.settings.notificationDeliveries.find(d => d.id === 'cleanup-903003').telegramDeletedAt);
  for (const messageId of [903004, 903005]) assert.equal(telegramCalls.filter(c => c.path.endsWith('/deleteMessage') && c.body.message_id === messageId).length, 0);
  assert.equal(telegramCalls.filter(c => c.path.endsWith('/deleteMessage') && c.body.message_id === 903001).length, 1);
  await writeFixture({ kind: 'verify-cleanup-fixture', retry: true }); await writeFixture({ kind: 'verify-workflow-flush' });
  cleanupRetry = (await writeFixture({ kind: 'verify-persisted-state' })).settings.notificationDeliveries.find(d => d.id === 'cleanup-903001');
  assert.ok(cleanupRetry.telegramDeletedAt); assert.equal(cleanupRetry.status, 'sent');
  await writeFixture({ kind: 'verify-cleanup-fixture', held: true });
  const heldCleanup = writeFixture({ kind: 'verify-workflow-flush' });
  await Promise.race([cleanupDeleteHeld, new Promise((_, reject) => setTimeout(() => reject(new Error('Cleanup delete did not enter')), 5000))]);
  await writeFixture({ kind: 'verify-cleanup-fixture', concurrent: true });
  releaseCleanupDelete(); await heldCleanup;
  const afterHeldCleanup = await writeFixture({ kind: 'verify-persisted-state' });
  assert.equal(afterHeldCleanup.users.find(u => u.id === 'u_mf_query').realName, 'Cleanup concurrent preserved');
  assert.ok(afterHeldCleanup.settings.notificationDeliveries.find(d => d.id === 'cleanup-held').telegramDeletedAt);
  assert.equal((await request('/api/mf/tasks?q=MF07&view=completed', memberCookie)).data.total, 1);
  // MF08 static calendar route, shared selection/counts and actual deadline atomicity/effects.
  const calendarQuery = 'q=MF07&month=2030-12&day=2030-12-31';
  const calendarRead = await request('/api/mf/tasks/calendar?' + calendarQuery, otherCoreCookie);
  assert.equal(calendarRead.response.status, 200); assert.equal(calendarRead.data.calendar.days.length, 31);
  assert.equal(calendarRead.data.calendar.days[30].total, 53); assert.equal(calendarRead.data.calendar.days[30].tasks.length, 3);
  assert.equal(calendarRead.data.calendar.outsideTotal, 1); assert.equal(calendarRead.data.total, 54);
  assert.deepEqual(calendarRead.data.summary, (await request('/api/mf/tasks?q=MF07', otherCoreCookie)).data.summary);
  assert.doesNotMatch(JSON.stringify(calendarRead.data), /PRIVATE|assigneeNotes|facultyWorkflow|telegramId|username/);
  assert.equal((await request('/api/mf/tasks/calendar?' + calendarQuery, mfCookie)).response.status, 403);
  for (const query of ['month=2026-13', 'month=2026-02&day=2026-02-30', 'month=x&month=y', 'month=2030-12&day=unscheduled&after=' + calendarRead.data.nextAfter, 'unknown=1']) assert.equal((await request('/api/mf/tasks/calendar?' + query, memberCookie)).response.status, 400);
  await writeFixture({ kind: 'verify-calendar-setup', mode: 'success' });
  const deadlinePath = '/api/mf/tasks/calendar_success/deadline', deadlineBody = { action: 'deadline', expectedVersion: 1, deadline: '2031-01-01' };
  const deadlineBefore = await writeFixture({ kind: 'verify-persisted-state' });
  for (const [cookie, body, status] of [[otherCoreCookie, deadlineBody, 403], [mfCookie, deadlineBody, 403], [memberCookie, { ...deadlineBody, rawTask: {} }, 400], [memberCookie, { ...deadlineBody, deadline: '2031-02-30' }, 400]]) {
    assert.equal((await request(deadlinePath, cookie, body, { key: 'calendar-denied-http' })).response.status, status);
    assert.deepEqual(await writeFixture({ kind: 'verify-persisted-state' }), deadlineBefore);
  }
  await writeFile(accessFaultMarker, 'database'); calendarFaultAttempted = true;
  const failedDeadline = await request(deadlinePath, memberCookie, deadlineBody, { key: 'calendar-deadline-http' }); await rm(accessFaultMarker);
  assert.equal(failedDeadline.response.status, 503); assert.deepEqual(await writeFixture({ kind: 'verify-persisted-state' }), deadlineBefore);
  const savedDeadline = await request(deadlinePath, memberCookie, deadlineBody, { key: 'calendar-deadline-http' });
  assert.equal(savedDeadline.response.status, 200); assert.equal(savedDeadline.data.version, 2); assert.equal(savedDeadline.data.notificationQueued, true);
  const replayDeadline = await request(deadlinePath, memberCookie, deadlineBody, { key: 'calendar-deadline-http' });
  assert.equal(replayDeadline.response.headers.get('idempotency-replayed'), 'true'); assert.deepEqual(replayDeadline.data, savedDeadline.data);
  assert.equal((await request(deadlinePath, memberCookie, { ...deadlineBody, deadline: '2031-01-02' }, { key: 'calendar-deadline-http' })).response.status, 409);
  await writeFixture({ kind: 'verify-workflow-flush' });
  assert.equal((await request('/api/mf/tasks/calendar?q=MF08&month=2031-01&day=2031-01-01', memberCookie)).data.calendar.dayTotal, 1);
  const deadlineObserver = await request('/api/mf/tasks/calendar_success/history', otherCoreCookie);
  assert.equal(deadlineObserver.data.history[0].fromDeadline, '2026-10-28'); assert.equal(deadlineObserver.data.history[0].toDeadline, '2031-01-01');
  const competingDeadlines = await Promise.all(['2031-01-03', '2031-01-04'].map((deadline, index) => request(deadlinePath, memberCookie, { ...deadlineBody, expectedVersion: 2, deadline }, { key: 'calendar-race-' + index })));
  assert.deepEqual(competingDeadlines.map(item => item.response.status).sort(), [200, 409]); await writeFixture({ kind: 'verify-workflow-flush' });
  for (const mode of ['revoke', 'binding', 'aba', 'event']) {
    await writeFixture({ kind: 'verify-calendar-setup', mode }); const callStart = telegramCalls.length;
    assert.equal((await request('/api/mf/tasks/calendar_' + mode + '/deadline', memberCookie, deadlineBody, { key: 'calendar-held-' + mode })).response.status, 200);
    let pending;
    for (let attempt = 0; attempt < 150; attempt++) {
      pending = (await writeFixture({ kind: 'verify-persisted-state' })).settings.notificationDeliveries.find(item => item.recipientId === 'u_calendar_' + mode + '_1' && item.status === 'sending');
      if (pending) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(pending, 'deadline B must reach actual pre-fetch throttle: ' + mode);
    await writeFixture({ kind: 'verify-calendar-change', mode }); await writeFixture({ kind: 'verify-workflow-flush' });
    const latest = await writeFixture({ kind: 'verify-persisted-state' });
    assert.equal(latest.settings.notificationDeliveries.find(item => item.id === pending.id).lastErrorCode, 'stale_faculty_task');
    assert.equal(latest.tasks.find(task => task.id === 'calendar_' + mode).version, mode === 'event' ? 3 : 2);
    const sends = telegramCalls.slice(callStart).filter(call => sendsTelegramMessage(call.path) && String(call.body.chat_id).startsWith('994'));
    assert.equal(sends.length, mode === 'event' ? 3 : 1, 'old deadline must not reach a stale private context');
    assert.doesNotMatch(JSON.stringify(sends), /PRIVATE|message_thread_id|2031-01/);
  }
  console.log('State access verification passed: existing auth/workflow/reminder/batch/MF07 regressions; MF08 actual bounded static calendar/shared counts/privacy/roles/paging, deadline DB fault whole-state rollback/same-key replay/CAS race/history/moved day and real held pre-fetch revocation/binding/ABA/supersession effects.');
} finally {
  releaseCleanupDelete();
  releaseDraftText();
  releaseBotStart();
  releaseBotOpen();
  releaseOldProfileWriter();
  releaseCompletionWriter();
  releaseScheduledSend();
  if (!app.killed) app.kill();
  await once(app, 'exit');
  await new Promise((resolve) => fakeTelegram.close(resolve));
  if (path.resolve(tempRoot).startsWith(path.resolve(os.tmpdir()))) {
    await rm(tempRoot, { recursive: true, force: true });
  }
  const unexpected = withoutSqliteWarning(stderr).split('\n').filter(line => {
    if (!line.trim()) return false;
    try {
      const event = JSON.parse(line);
      if (event.event === 'telegram_delivery_failed' && event.category === 'task_reminder' && event.outcome === 'permanent' && event.code === 'stale_task_reminder') return false;
      if (event.event === 'telegram_delivery_failed' && event.category === 'faculty_task' && event.outcome === 'permanent' && event.code === 'stale_faculty_task') return false;
      if (event.event === 'telegram_delivery_failed' && event.category === 'task_reminder' && event.outcome === 'rate_limited' && event.code === '429') return false;
      if (event.event === 'telegram_delivery_failed' && event.category === 'faculty_task' && event.outcome === 'rate_limited' && event.code === '429') return false;
      return !(Object.keys(event).length === 1 && ['synthetic_decision_write_rejected', 'synthetic_bot_draft_commit_rejected'].includes(event.event))
        && !(event.event === 'http_request_failed' && ['access-session-fault', 'access-database-fault'].includes(event.requestId)
          && event.operationId === 'access-approve-001' && /^\/api\/mf\/access-changes\/fc_[a-f0-9-]+\/decision$/.test(event.path) && event.status === 503)
        && !(event.event === 'http_request_failed' && event.operationId === 'decision-failed-write'
        && event.path === '/api/mf/registrations/fa_queue_2/decision' && event.status === 503)
        && !(event.event === 'http_request_failed' && event.operationId === 'start-http-success'
        && event.path === '/api/faculty/tasks/task_workflow/action' && event.status === 503)
        && !(event.event === 'http_request_failed' && event.operationId === 'result-submit-http'
        && event.path === '/api/faculty/tasks/task_http_result/action' && event.status === 503)
        && !(event.event === 'http_request_failed' && event.operationId === 'comment-failed-write'
        && event.path === '/api/faculty/tasks/task_http_result/comment' && event.status === 503)
        && !(event.event === 'http_request_failed' && event.operationId === 'batch-http-commit' && event.path === '/api/mf/task-batches' && event.status === 503)
        && !(event.event === 'http_request_failed' && event.operationId === 'calendar-deadline-http' && event.path === '/api/mf/tasks/calendar_success/deadline' && event.status === 503);
    } catch { return true; }
  });
  assert.deepEqual(unexpected, []);
  if (decisionFaultAttempted) assert.equal(stderr.split('\n').filter(line => line === '{"event":"synthetic_decision_write_rejected"}').length, (resultFaultAttempted ? 4 : 3) + Number(draftFaultAttempted) + Number(discussionFaultAttempted) + Number(batchFaultAttempted) + Number(calendarFaultAttempted));
  if (draftFaultAttempted) assert.equal(stderr.split('\n').filter(line => line === '{"event":"synthetic_bot_draft_commit_rejected"}').length, 1);
}
