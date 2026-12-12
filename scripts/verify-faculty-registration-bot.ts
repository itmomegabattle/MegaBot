import assert from 'node:assert/strict';
import { applyFacultyCommand } from '../src/facultyRegistration.js';
import { FACULTY_BOT_LIMITS, isFacultyRegistrationUpdate, preserveFacultyRegistrationOnStaleSave, processFacultyRegistrationUpdate } from '../src/facultyRegistrationBot.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { createNotificationDelivery } from '../src/notificationDelivery.js';
import type { SimulationState } from '../src/types.js';

const now = new Date('2026-10-22T09:00:00.000Z');
let state: SimulationState = {
  users: [{ id: 'a', username: '@admin', telegramId: '100', realName: 'Admin', avatarSeed: 'a', role: 'admin', registered: true }],
  faculties: [{ id: 'f1', name: 'Первый' }, { id: 'f2', name: 'Второй' }],
  facultyCompetencies: ['Звукарь', 'Световик', 'Экранщик', 'Хореограф', 'Помощник', 'Режиссёр', 'Ответственный'],
  tasks: [], meetings: [], availabilities: {}, messages: {}, settings: {},
};
let sequence = 1000;
const update = (text: string, id = 300): Record<string, any> => ({ update_id: ++sequence, message: { text, from: { id, username: 'new_user' }, chat: { id, type: 'private' } } });
const callback = (data: string, id = 300): Record<string, any> => ({ update_id: ++sequence, callback_query: { id: `cb${sequence}`, data, from: { id, username: 'new_user' }, message: { chat: { id, type: 'private' } } } });
const application = () => state.settings!.facultyModule!.applications.find(item => item.telegramId === '300')!;
const reply = () => state.settings!.notificationDeliveries!.at(-1)!;
function process(input: Record<string, any>, time = now) {
  // Delivery completion normally happens in the existing server worker between turns.
  for (const item of state.settings!.notificationDeliveries || []) item.status = 'sent';
  const clock = new Date(time.getTime() + (sequence - 1000) * 10_000);
  return processFacultyRegistrationUpdate(state, input, clock);
}
function press(label: string, id = 300) {
  const rows = reply().replyMarkup!.inline_keyboard as Array<Array<{ text: string; callback_data: string }>>;
  const selected = rows.flat().find(item => item.text === label);
  assert.ok(selected, `Missing button ${label}`);
  const input = callback(selected.callback_data, id);
  assert.equal(process(input), true);
  return input;
}
assert.equal(processFacultyRegistrationUpdate(state, update('/start'), now), false, 'module is not auto-initialized');
applyFacultyCommand(state, { kind: 'member', userId: 'a' }, 'initialize-test', { type: 'catalog.initialize' }, now);
const inactive = structuredClone(state);
inactive.users[0].active = false;
assert.equal(processFacultyRegistrationUpdate(inactive, update('/start', 100), now), false);
for (const input of [update('/start', 100), { ...update('/start'), __megaInviteHash: 'x' },
  { update_id: ++sequence, message: { text: '/start', from: { id: 300 }, chat: { id: -1, type: 'group' } } },
  { update_id: ++sequence, message: { text: '/start', from: { id: 300 }, chat: { id: 400, type: 'private' } } },
  { update_id: ++sequence, message: { text: '/start', from: { id: 300, is_bot: true }, chat: { id: 300, type: 'private' } } }]) {
  const before = structuredClone(state);
  assert.equal(isFacultyRegistrationUpdate(state, input), false);
  assert.equal(processFacultyRegistrationUpdate(state, input, now), false);
  assert.deepEqual(state, before);
}
process(update('/start'));
assert.equal(state.settings!.facultyModule!.applications.length, 0);
press('Присоединиться от факультета');
assert.equal(application().step, 'name');
const badName = update('Я');
process(badName);
assert.match(reply().text, /Укажи фамилию/);
assert.equal(application().version, 1);
const name = update('Иванов Иван');
process(name);
const count = state.settings!.notificationDeliveries!.length;
const saved = JSON.stringify(state);
state = sanitizeSimulationState(JSON.parse(saved));
process(name);
assert.equal(state.settings!.notificationDeliveries!.length, count);
assert.equal(application().version, 2, 'replay after restart must not reinterpret a name as a new step');
assert.equal(application().step, 'faculty');
const oldFacultyButton = (reply().replyMarkup!.inline_keyboard as any[][])[0][0].callback_data;
press('Первый');
assert.equal(application().step, 'role');
press('Дальше →');
assert.match(reply().text, /Страница 2 из 2/);
press('Ответственный');
assert.equal(application().step, 'confirm');
assert.match(reply().text, /Иванов Иван[\s\S]*Первый[\s\S]*Ответственный/);
press('Назад');
assert.equal(application().step, 'role');
press('Световик');
const version = application().version;
process(callback(oldFacultyButton));
assert.equal(application().version, version);
assert.match(reply().text, /кнопка устарела/);
const stale = structuredClone(state);
const submitted = press('Отправить заявку');
assert.equal(application().status, 'pending');
assert.equal(state.users.length, 1, 'pending does not create a working account');
process(submitted);
assert.equal(application().history.filter(item => item.action === 'submit').length, 1);
const pending = structuredClone(application());
process(callback(`mfreg:${application().version}:submit`, 400));
assert.deepEqual(application(), pending, 'another sender cannot use owner buttons');
process(update('/start'));
assert.match(reply().text, /ожидает проверки/);
press('Отозвать заявку');
assert.equal(application().status, 'cancelled');
press('Присоединиться от факультета');
assert.equal(application().step, 'name');
process(update('Петров Пётр'));
press('Первый');
const roleButton = (reply().replyMarkup!.inline_keyboard as any[][])[0][0].callback_data;
state.settings!.facultyModule!.roleCatalog[0].version++;
state.settings!.facultyModule!.roleCatalog[0].label = 'Другое название';
process(callback(roleButton));
assert.match(reply().text, /Список изменился/);
assert.equal(application().step, 'role');
process(update('/start'), new Date('2026-11-01T09:00:00Z'));
assert.match(reply().text, /Срок черновика истёк/);
const current = structuredClone(state);
current.settings!.notificationDeliveries!.push(createNotificationDelivery({ category: 'faculty_registration_decision', chatId: '300', text: 'Доступ открыт', dedupeKey: 'decision-stale-test' }, now));
current.settings!.notificationDeliveries!.forEach(item => { item.status = 'sent'; });
preserveFacultyRegistrationOnStaleSave(current, stale);
assert.deepEqual(stale.settings!.facultyModule, current.settings!.facultyModule);
assert.deepEqual(stale.settings!.notificationDeliveries, current.settings!.notificationDeliveries);
assert.deepEqual(stale.settings!.idempotencyRecords, current.settings!.idempotencyRecords);
for (const delivery of state.settings!.notificationDeliveries!) {
  const rows = delivery.replyMarkup!.inline_keyboard as any[][];
  assert.ok(rows.flat().every(item => Buffer.byteLength(item.callback_data) <= 64));
  assert.ok(!JSON.stringify(rows).includes('open_tma'), 'onboarding must not offer core app controls');
}
const bounded = structuredClone(state);
const seed = bounded.settings!.notificationDeliveries!.at(-1)!;
bounded.settings!.notificationDeliveries = Array.from({ length: FACULTY_BOT_LIMITS.replies }, (_, index) => ({ ...seed, id: `delivery${index}`, dedupeKey: `bounded${index}`, status: 'sent' as const }));
const boundedBefore = structuredClone(bounded);
for (let index = 0; index < 30; index++) processFacultyRegistrationUpdate(bounded, callback('mfreg:0:page:999'), now);
assert.deepEqual(bounded, boundedBefore, 'full outbox rejects input without application/receipt/outbox changes');
let rate = structuredClone(state);
rate.settings!.notificationDeliveries = Array.from({ length: FACULTY_BOT_LIMITS.perSenderMinute }, (_, index) => ({
  ...createNotificationDelivery({ dedupeKey: `rate${index}`, category: 'faculty_registration', chatId: '300', text: 'Тест' }, now), status: 'sent' as const,
}));
rate = sanitizeSimulationState(JSON.parse(JSON.stringify(rate)));
const rateBefore = structuredClone(rate);
for (let index = 0; index < 30; index++) processFacultyRegistrationUpdate(rate, update('invalid'), now);
assert.deepEqual(rate, rateBefore, 'per-sender rate limit does not enqueue error replies');
rate.settings!.notificationDeliveries = [{ ...seed, status: 'retry' }];
const pendingBefore = structuredClone(rate);
processFacultyRegistrationUpdate(rate, update('/start'), now);
assert.deepEqual(rate, pendingBefore, 'pending replies cannot accumulate');
console.log('Faculty bot verification passed: private identity, explicit start, durable steps/replay, dynamic roles/pages, back/cancel/TTL, stale buttons and stale-save protection.');
