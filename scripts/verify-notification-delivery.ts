import assert from 'node:assert/strict';
import {
  applyTelegramDeliveryOutcome,
  claimNotificationDelivery,
  createNotificationDelivery,
  notificationDeliverySummary,
  retryNotificationDelivery,
} from '../src/notificationDelivery.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { acknowledgeTaskReminders, canDeliverTaskReminder, readTaskReminderContext, taskReminderContext, taskReminderDeliveryKey } from '../src/taskReminderPolicy.js';
import type { SimulationState, Task, User } from '../src/types.js';

{
  const task = { id: 'task:with:separator', version: 4, status: 'assigned', assignedTo: ['member'], facultyId: 'f', createdAt: '2026-01-01T00:00:00.000Z', reminders: [{ id: 'r', type: 'repeat', value: 1, unit: 'hours', lastSentAt: '2026-10-25T10:00:00.000Z' }] } as Task;
  const user = { id: 'member', telegramId: '300', role: 'faculty_helper', facultyId: 'f', registered: true, active: true } as User;
  const state = { tasks: [task], users: [user], faculties: [{ id: 'f', name: 'Faculty' }], settings: {} } as SimulationState;
  const context = taskReminderContext(task, task.reminders![0], user);
  const key = taskReminderDeliveryKey(context);
  assert.deepEqual(readTaskReminderContext(key), context, 'colon IDs and ISO cycles round-trip without ambiguous splitting');
  assert.equal(canDeliverTaskReminder(state, context, '300'), true);
  assert.equal(canDeliverTaskReminder(state, context, '999'), false);
  const revoked = structuredClone(state);
  revoked.settings.facultyModule = { version: 1, roleCatalog: [], applications: [], accessByUser: {
    member: { userId: 'member', facultyId: 'f', status: 'revoked', roleIds: [], primaryRoleId: '', source: 'admin', version: 2, decidedBy: 'admin', decidedAt: '2026-10-25T12:00:00.000Z' },
  } };
  assert.equal(canDeliverTaskReminder(revoked, context, '300'), false);
  const delivery = createNotificationDelivery({ category: 'task_reminder', dedupeKey: key, recipientId: user.id, chatId: '300', text: 'Reminder' });
  const sanitized = sanitizeSimulationState({ ...state, availabilities: {}, messages: {}, meetings: [], settings: { notificationDeliveries: [delivery] } });
  assert.equal(sanitized.settings.notificationDeliveries![0].dedupeKey, key);
  assert.deepEqual(readTaskReminderContext(JSON.parse(JSON.stringify(sanitized)).settings.notificationDeliveries[0].dedupeKey), context);
  for (const mutate of [
    (s: SimulationState) => { s.tasks[0].version!++; },
    (s: SimulationState) => { s.tasks[0].assignedTo = []; },
    (s: SimulationState) => { s.tasks[0].status = 'completed'; },
    (s: SimulationState) => { s.tasks[0].status = 'cancelled'; },
    (s: SimulationState) => { s.tasks[0].facultyWorkflow = { schema: 1, phase: 'new', history: [] }; },
    (s: SimulationState) => { s.users[0].active = false; },
    (s: SimulationState) => { s.users[0].registered = false; },
    (s: SimulationState) => { s.users[0].facultyId = 'other'; },
    (s: SimulationState) => { s.users[0].telegramId = '301'; },
    (s: SimulationState) => { s.tasks[0].reminders = []; },
    (s: SimulationState) => { s.tasks[0].reminders![0].lastSentAt = '2026-10-25T11:00:00.000Z'; },
    (s: SimulationState) => { s.tasks = []; },
    (s: SimulationState) => { s.users = []; },
  ]) {
    const changed = structuredClone(state);
    mutate(changed);
    assert.equal(canDeliverTaskReminder(changed, context, '300'), false);
  }
  const once = structuredClone(state);
  once.tasks[0].reminders![0].type = 'before_deadline';
  const onceContext = taskReminderContext(once.tasks[0], once.tasks[0].reminders![0], user);
  assert.equal(canDeliverTaskReminder(once, onceContext), true);
  once.tasks[0].reminders![0].sentAt = '2026-10-25T12:00:00.000Z';
  assert.equal(canDeliverTaskReminder(once, onceContext), false);
  const siblings = structuredClone(state);
  siblings.tasks[0].reminders!.push({ id: 'once', type: 'before_deadline', value: 1, unit: 'days' });
  const outcomes = siblings.tasks[0].reminders!.map(reminder => ({ context: taskReminderContext(siblings.tasks[0], reminder, user), delivered: true }));
  assert.equal(acknowledgeTaskReminders(siblings, outcomes, new Date('2026-10-25T12:00:00.000Z')), 1);
  assert.equal(siblings.tasks[0].version, 5);
  assert.equal(siblings.tasks[0].reminders![0].lastSentAt, '2026-10-25T12:00:00.000Z');
  assert.equal(siblings.tasks[0].reminders![1].sentAt, '2026-10-25T12:00:00.000Z');
  assert.equal(acknowledgeTaskReminders(siblings, outcomes, new Date()), 0);
  const partial = structuredClone(state);
  const secondRecipient = { ...user, id: 'other', telegramId: '301' };
  partial.users.push(secondRecipient);
  partial.tasks[0].assignedTo!.push(secondRecipient.id);
  partial.tasks[0].reminders!.push({ id: 'once', type: 'before_deadline', value: 1, unit: 'days' });
  const partialOutcomes = partial.tasks[0].reminders!.flatMap(reminder => [user, secondRecipient].map(recipient => ({ context: taskReminderContext(partial.tasks[0], reminder, recipient), delivered: !(reminder.id === 'once' && recipient.id === 'other') })));
  const partialBefore = structuredClone(partial);
  const originalKeys = partialOutcomes.map(outcome => taskReminderDeliveryKey(outcome.context));
  assert.equal(acknowledgeTaskReminders(partial, partialOutcomes, new Date()), 0, 'a sibling partial recipient failure must not invalidate pending delivery contexts');
  assert.deepEqual(partial, partialBefore);
  assert.deepEqual(partialOutcomes.map(outcome => taskReminderDeliveryKey(outcome.context)), originalKeys, 'already-sent recipients keep their durable dedupe keys');
  assert.equal(acknowledgeTaskReminders(partial, partialOutcomes.map(outcome => ({ ...outcome, delivered: true })), new Date()), 1);
  assert.equal(partial.tasks[0].version, 5);
  const stale = structuredClone(state);
  stale.tasks[0].version = 5;
  const staleBefore = structuredClone(stale);
  assert.equal(acknowledgeTaskReminders(stale, [{ context, delivered: true }], new Date()), 0);
  assert.deepEqual(stale, staleBefore);
  const manual = taskReminderContext(task, undefined, user);
  assert.equal(canDeliverTaskReminder(state, manual, '300'), true);
  assert.deepEqual(readTaskReminderContext(taskReminderDeliveryKey(manual)), manual);
  for (const bad of ['task_reminder:old:r:once:member', 'task_reminder:v2:%', taskReminderDeliveryKey({ ...context, schema: 2 } as never), taskReminderDeliveryKey({ ...context, taskVersion: 0 }), taskReminderDeliveryKey({ ...context, extra: 'actor' } as never)]) {
    assert.equal(readTaskReminderContext(bad), undefined);
  }
}

const start = new Date('2026-09-28T09:00:00.000Z');
const rateLimited = createNotificationDelivery({
  id: 'delivery-rate-limit', dedupeKey: 'broadcast-1:user-1', category: 'broadcast',
  recipientId: 'user-1', chatId: '100', text: 'Проверка', disableNotification: true,
}, start);
const firstLease = claimNotificationDelivery(rateLimited, start);
assert.ok(firstLease);
assert.equal(rateLimited.status, 'sending');
assert.equal(rateLimited.attempts, 1);
assert.equal(applyTelegramDeliveryOutcome(rateLimited, firstLease, {
  kind: 'rate_limited', retryAfterSeconds: 17, code: '429', message: 'Too Many Requests',
}, start), true);
assert.equal(rateLimited.status, 'retry');
assert.equal(rateLimited.availableAt, '2026-09-28T09:00:17.000Z');
assert.equal(claimNotificationDelivery(rateLimited, new Date('2026-09-28T09:00:16.999Z')), undefined);
const secondLease = claimNotificationDelivery(rateLimited, new Date('2026-09-28T09:00:17.000Z'));
assert.ok(secondLease);
applyTelegramDeliveryOutcome(rateLimited, secondLease, { kind: 'sent', messageId: 501 }, new Date('2026-09-28T09:00:18.000Z'));
assert.equal(rateLimited.status, 'sent');
assert.equal(rateLimited.telegramMessageId, 501);

const forbidden = createNotificationDelivery({ category: 'task', chatId: '200', text: 'Задача' }, start);
const forbiddenLease = claimNotificationDelivery(forbidden, start)!;
applyTelegramDeliveryOutcome(forbidden, forbiddenLease, { kind: 'forbidden', code: '403', message: 'bot was blocked' }, start);
assert.equal(forbidden.status, 'failed');
assert.equal(claimNotificationDelivery(forbidden, new Date('2026-09-28T10:00:00.000Z')), undefined);
assert.equal(retryNotificationDelivery(forbidden, new Date('2026-09-28T10:00:00.000Z')), true);
assert.equal(forbidden.status, 'retry');

const unknown = createNotificationDelivery({ category: 'meeting', chatId: '300', text: 'Встреча' }, start);
const unknownLease = claimNotificationDelivery(unknown, start)!;
applyTelegramDeliveryOutcome(unknown, unknownLease, { kind: 'unknown', code: 'timeout' }, start);
assert.equal(unknown.status, 'unknown');
assert.equal(claimNotificationDelivery(unknown, new Date('2026-09-29T09:00:00.000Z')), undefined, 'unknown must never retry automatically');

const expired = createNotificationDelivery({
  category: 'reminder', chatId: '400', text: 'Устарело', expiresAt: '2026-09-28T08:59:59.000Z',
}, start);
assert.equal(claimNotificationDelivery(expired, start), undefined);
assert.equal(expired.status, 'expired');

const summary = notificationDeliverySummary([rateLimited, forbidden, unknown, expired]);
assert.equal(summary.byStatus.sent, 1);
assert.equal(summary.byStatus.retry, 1);
assert.equal(summary.attention, 1);

const restarted = sanitizeSimulationState({
  users: [], availabilities: {}, meetings: [], tasks: [], messages: {},
  settings: { notificationDeliveries: [rateLimited, forbidden, unknown] },
}).settings?.notificationDeliveries || [];
assert.equal(claimNotificationDelivery(restarted.find((item) => item.status === 'sent')!, new Date('2026-09-30T09:00:00.000Z')), undefined);
assert.equal(claimNotificationDelivery(restarted.find((item) => item.status === 'unknown')!, new Date('2026-09-30T09:00:00.000Z')), undefined);
assert.ok(claimNotificationDelivery(restarted.find((item) => item.status === 'retry')!, new Date('2026-09-30T09:00:00.000Z')));

const manyDeliveries = Array.from({ length: 130 }, (_, index) => createNotificationDelivery({
  id: `delivery-${index}`, dedupeKey: `dedupe-${index}`, category: 'test', chatId: String(index + 1), text: `Message ${index}`,
}, new Date(start.getTime() + index)));
const sanitized = sanitizeSimulationState({
  users: [], availabilities: {}, meetings: [], tasks: [], messages: {},
  settings: { notificationDeliveries: manyDeliveries },
});
assert.equal(sanitized.settings?.notificationDeliveries?.length, 130, 'pending delivery history must not be silently truncated');

console.log('Notification delivery verification passed: 429 retry_after, 403 terminal failure, timeout uncertainty, manual retry, expiry, and non-truncating persistence.');
