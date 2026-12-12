import assert from 'node:assert/strict';
import { applyFacultyTaskCommand, applyFacultyTaskComment, facultyTaskListView, facultyTaskDiscussionView, facultyTaskWorkflowView, validateFacultyTaskWorkflow, preserveFacultyTaskWorkflowsOnStaleSave, FacultyTaskCommandError, type FacultyTaskCommand, type ReviewedFacultyTask } from '../src/facultyTaskWorkflow.js';
import { StorageFormatError } from '../src/facultyModule.js';
import { deactivateUser } from '../src/userLifecycle.js';
import { canReadFacultyTask } from '../src/userAccess.js';
import type { SimulationState, User } from '../src/types.js';
import { canDeliverFacultyTaskNotification, facultyTaskNoticeCleanup, facultyTaskNotificationKey, readFacultyTaskNotificationContext, FACULTY_TASK_NOTIFICATION_LIMIT } from '../src/facultyTaskNotifications.js';
import { createFacultyTaskBotContext, applyFacultyTaskBotContext, beginFacultyTaskBotDraft, saveFacultyTaskBotDraft, ownFacultyTaskBotDraft, commitFacultyTaskBotDraft, cancelFacultyTaskBotDraft, FACULTY_TASK_BOT_CONTEXT_MS } from '../src/facultyTaskBot.js';
const now = new Date('2026-10-25T12:00:00.000Z');
function seed(): SimulationState {
  const task: ReviewedFacultyTask = { id: 't', version: 1, title: 'Task', description: '', deadline: '31.12.30', facultyId: 'f', assignedTo: ['a', 'b'], creatorId: 'owner', sow: '', tips: [], priority: 'normal', status: 'waiting', facultyWorkflow: { schema: 1, phase: 'new', history: [] } };
  return { users: [
    { id: 'a', role: 'faculty_helper', facultyId: 'f' }, { id: 'b', role: 'faculty_responsible', facultyId: 'f' },
    { id: 'foreign', role: 'faculty_helper', facultyId: 'other' }, { id: 'owner', role: 'organizer' }, { id: 'other_owner', role: 'organizer' }, { id: 'admin', role: 'admin' },
  ].map(user => ({ ...user, registered: true, active: true, username: `@${user.id}`, realName: user.id, avatarSeed: user.id } as User)),
  faculties: [{ id: 'f', name: 'Faculty' }, { id: 'other', name: 'Other' }], tasks: [task], meetings: [], messages: {}, availabilities: {}, settings: {} };
}
const currentTask = (state: SimulationState) => state.tasks[0] as ReviewedFacultyTask;
{
  const list = seed();
  list.tasks = Array.from({ length: 55 }, (_, index) => ({ ...structuredClone(list.tasks[0]), id: `page_${String(index).padStart(2, '0')}` }));
  list.tasks.push({ ...structuredClone(list.tasks[0]), id: 'hidden', facultyId: 'other', title: 'SECRET', assignedTo: ['foreign'] });
  let cursor: string | null = null; const ids: string[] = [];
  do { const page = facultyTaskListView(list, 'a', { ...(cursor ? { after: cursor } : {}), limit: '20' }); assert.equal(page.total, 55); ids.push(...page.tasks.map(task => task.id)); cursor = page.nextAfter; } while (cursor);
  assert.equal(new Set(ids).size, 55); assert.equal(ids.includes('hidden'), false);
  assert.equal(facultyTaskListView(list, 'a', { q: 'SECRET' }).total, 0);
  assert.equal(facultyTaskListView(list, 'a', { status: 'new' }).total, 55);
  const cancelled = list.tasks[0]; cancelled.status = 'cancelled'; cancelled.cancelledAt = now.toISOString(); cancelled.cancelledBy = 'admin';
  assert.equal(facultyTaskListView(list, 'a', { status: 'cancelled' }).total, 1);
  assert.equal(facultyTaskListView(list, 'a', { status: 'new' }).total, 54);
  assert.equal(facultyTaskListView(list, 'a', { status: 'in_progress' }).total, 0);
  for (const query of [{ limit: '51' }, { q: 'x'.repeat(121) }, { after: 'bad' }, { participantId: 'foreign' }, { status: 'unknown' }]) assert.throws(() => facultyTaskListView(list, 'a', query), FacultyTaskCommandError);
  const first = facultyTaskListView(list, 'a', { limit: '1' });
  const secondId = facultyTaskListView(list, 'a', { limit: '1', after: first.nextAfter! }).tasks[0].id;
  list.tasks.unshift({ ...structuredClone(list.tasks[0]), id: 'before_first' });
  assert.equal(facultyTaskListView(list, 'a', { limit: '1', after: first.nextAfter! }).tasks[0].id, secondId, 'insertion outside the current keyset does not duplicate first page');
}
{
  const list = seed(); const source = structuredClone(list.tasks[0]);
  list.tasks = ['overdue', 'today', 'later', 'unscheduled', 'review', 'accepted', 'cancelled', 'hidden'].map(id => ({ ...structuredClone(source), id,
    deadline: id === 'unscheduled' ? '' : id === 'today' ? '2026-10-25' : id === 'later' ? '2026-11-01' : '2026-10-24' }));
  list.tasks.at(-1)!.facultyId = 'other'; list.tasks.at(-1)!.assignedTo = ['foreign'];
  for (const id of ['review', 'accepted']) {
    applyFacultyTaskCommand(list, 'a', 'start-list-' + id, { type: 'start', taskId: id, expectedVersion: 1 }, now);
    applyFacultyTaskCommand(list, 'a', 'submit-list-' + id, { type: 'submit', taskId: id, expectedVersion: 2, text: 'Evidence' }, now);
  }
  applyFacultyTaskCommand(list, 'owner', 'accept-list', { type: 'accept', taskId: 'accepted', expectedVersion: 3, expectedSubmissionVersion: 1 }, now);
  const cancelled = list.tasks.find(task => task.id === 'cancelled')!; cancelled.status = 'cancelled'; cancelled.cancelledAt = now.toISOString(); cancelled.cancelledBy = 'owner';
  const page = facultyTaskListView(list, 'a', { view: 'active' }, now);
  assert.deepEqual(page.summary, { action: 4, review: 1, overdue: 1 });
  assert.deepEqual(page.tasks.map(task => task.deadlineGroup), ['Просрочено', 'Сегодня', 'Позже', 'Без срока', 'На проверке']);
  assert.equal(facultyTaskListView(list, 'a', { view: 'completed' }, now).total, 2);
  assert.equal(facultyTaskListView(list, 'a', { view: 'active', status: 'overdue' }, now).tasks[0].id, 'overdue');
  assert.equal(facultyTaskListView(list, 'a', { view: 'active', status: 'action' }, now).total, 4);
  assert.equal(facultyTaskListView(list, 'a', { q: 'missing' }, now).summary.action, 0);
  assert.equal(facultyTaskListView(list, 'a', {}, new Date('2026-10-25T20:59:59.999Z')).summary.overdue, 1);
  assert.equal(facultyTaskListView(list, 'a', {}, new Date('2026-10-25T21:00:00.000Z')).summary.overdue, 2, 'Moscow end-of-day boundary');
  const beforeMidnight = facultyTaskListView(list, 'a', { limit: '1' }, new Date('2026-10-25T20:59:59.999Z'));
  assert.throws(() => facultyTaskListView(list, 'a', { after: beforeMidnight.nextAfter! }, new Date('2026-10-25T21:00:00.000Z')), (error: unknown) => error instanceof FacultyTaskCommandError && error.status === 400, 'old Moscow-day cursor requires reset instead of silently skipping moved groups');
  assert.throws(() => facultyTaskListView(list, 'a', { view: 'foreign' }, now), FacultyTaskCommandError);
}
function rejected(state: SimulationState, actor: string, key: string, command: FacultyTaskCommand, status: number) {
  const before = structuredClone(state);
  assert.throws(() => applyFacultyTaskCommand(state, actor, key, command, now), (error: unknown) => error instanceof FacultyTaskCommandError && error.status === status);
  assert.deepEqual(state, before, 'rejected command must not reserve receipt or alter task');
}
const start: FacultyTaskCommand = { type: 'start', taskId: 't', expectedVersion: 1 };
const state = seed();
for (const actor of ['foreign', 'owner', 'admin']) rejected(state, actor, 'start-key', start, 404);
rejected(state, 'a', 'start-key', { ...start, taskId: 'unknown' }, 404);
rejected(state, 'a', 'start-key', { ...start, expectedVersion: 2 }, 409);
rejected(state, 'a', 'start-key', { ...start, extra: 'role' } as FacultyTaskCommand, 400);
rejected(state, 'a', 'bad', start, 400);
const first = applyFacultyTaskCommand(state, 'a', 'start-key', start, now);
assert.equal(first.result.phase, 'in_progress');
const afterStart = structuredClone(state);
assert.equal(applyFacultyTaskCommand(state, 'a', 'start-key', start, now).replayed, true);
assert.deepEqual(state, afterStart, 'replay must not append history');
const roundTrip = JSON.parse(JSON.stringify(state)) as SimulationState;
assert.equal(applyFacultyTaskCommand(roundTrip, 'a', 'start-key', start, now).replayed, true);
assert.deepEqual(roundTrip, JSON.parse(JSON.stringify(afterStart)), 'JSON receipt replay is stable; this does not test persisted readers');
rejected(state, 'a', 'start-key', { type: 'submit', taskId: 't', expectedVersion: 2, text: 'Changed operation' }, 409);
for (const [text, link] of [['', undefined], ['Valid', 'javascript:alert(1)'], ['Valid', 'https://user:password@example.com/'], ['Bad\u0000', undefined]]) {
  rejected(state, 'a', 'invalid-submit', { type: 'submit', taskId: 't', expectedVersion: 2, text: text!, link }, 400);
}
const submit: FacultyTaskCommand = { type: 'submit', taskId: 't', expectedVersion: 2, text: '  Shared result  ', link: 'https://example.com/result' };
applyFacultyTaskCommand(state, 'b', 'submit-key', submit, now);
assert.equal(currentTask(state).status, 'in_progress', 'submission is not completion');
assert.equal(currentTask(state).facultyWorkflow!.submission!.text, 'Shared result');
assert.deepEqual(currentTask(state).assignedTo, ['a', 'b']);
{
  const revoked = structuredClone(state);
  const taskBefore = structuredClone(currentTask(revoked));
  const receiptsBefore = structuredClone(revoked.settings.idempotencyRecords);
  const result = deactivateUser(revoked, 'b', 'admin');
  assert.equal(result.ok, true, 'a review task must not prevent access revocation');
  assert.deepEqual(result.impact.retainedReviewTaskIds, ['t']);
  assert.deepEqual(currentTask(revoked), taskBefore, 'revocation must preserve result, history, assignment and version');
  assert.deepEqual(revoked.settings.idempotencyRecords, receiptsBefore);
  assert.equal(canReadFacultyTask(revoked, revoked.users.find(user => user.id === 'b')!, currentTask(revoked)), false);
  assert.equal(canReadFacultyTask(revoked, revoked.users.find(user => user.id === 'a')!, currentTask(revoked)), true);
  rejected(revoked, 'b', 'submit-key', submit, 403);
  const mixed = structuredClone(state);
  mixed.tasks.push({ ...structuredClone(taskBefore), id: 'legacy', facultyWorkflow: undefined });
  const before = structuredClone(mixed);
  assert.equal(deactivateUser(mixed, 'b', 'admin').ok, false);
  assert.deepEqual(mixed, before, 'unconfirmed legacy release remains atomic');
  assert.equal(deactivateUser(mixed, 'b', 'admin', true).ok, true);
  assert.deepEqual(currentTask(mixed), taskBefore);
  assert.deepEqual(mixed.tasks[1].assignedTo, ['a']);
  assert.equal(deactivateUser(mixed, 'b', 'admin', true).ok, true);
  assert.deepEqual(currentTask(mixed), taskBefore);
}
rejected(state, 'a', 'concurrent-submit', submit, 409);
const review: FacultyTaskCommand = { type: 'accept', taskId: 't', expectedVersion: 3, expectedSubmissionVersion: 1 };
for (const actor of ['a', 'b', 'other_owner']) rejected(state, actor, 'review-key', review, 403);
rejected(state, 'owner', 'review-key', { ...review, expectedSubmissionVersion: 2 }, 409);
rejected(state, 'owner', 'return-key', { ...review, type: 'return', reason: ' ' }, 400);
applyFacultyTaskCommand(state, 'owner', 'return-key', { ...review, type: 'return', reason: 'Add evidence' }, now);
assert.equal(currentTask(state).facultyWorkflow!.phase, 'in_progress');
applyFacultyTaskCommand(state, 'a', 'resubmit-key', { ...submit, expectedVersion: 4, text: 'Updated result' }, now);
assert.equal(currentTask(state).facultyWorkflow!.submission!.version, 2);
rejected(state, 'owner', 'old-review-key', { ...review, expectedVersion: 5 }, 409);
applyFacultyTaskCommand(state, 'admin', 'accept-key', { ...review, expectedVersion: 5, expectedSubmissionVersion: 2 }, now);
assert.equal(currentTask(state).status, 'completed');
assert.equal(currentTask(state).completedBy, 'a', 'completion executor is the submitter, reviewer is recorded separately');
assert.equal(currentTask(state).facultyWorkflow!.history.at(-1)!.actorId, 'admin');
assert.equal(currentTask(state).facultyWorkflow!.history.length, 5);
{
  const thread = structuredClone(state);
  const first = { taskId: 't', expectedVersion: thread.tasks[0].version!, text: 'PRIVATE A' };
  applyFacultyTaskComment(thread, 'a', 'comment-a-one', first, false, now);
  const after = structuredClone(thread);
  assert.equal(applyFacultyTaskComment(thread, 'a', 'comment-a-one', first, false, now).replayed, true);
  assert.deepEqual(thread, after);
  assert.throws(() => applyFacultyTaskComment(thread, 'b', 'comment-b-stale', { ...first, text: 'PRIVATE B' }, false, now), FacultyTaskCommandError);
  assert.deepEqual(thread, after);
  applyFacultyTaskComment(thread, 'b', 'comment-b-one', { ...first, expectedVersion: thread.tasks[0].version!, text: 'PRIVATE B' }, false, now);
  applyFacultyTaskComment(thread, 'owner', 'comment-owner-a', { ...first, expectedVersion: thread.tasks[0].version!, participantId: 'a', text: 'PRIVATE RESPONSE A' }, true, now);
  assert.deepEqual(facultyTaskDiscussionView(thread, 'a', 't').messages.map(message => message.text), ['PRIVATE A', 'PRIVATE RESPONSE A']);
  assert.deepEqual(facultyTaskDiscussionView(thread, 'b', 't').messages.map(message => message.text), ['PRIVATE B']);
  assert.throws(() => facultyTaskDiscussionView(thread, 'b', 't', { participantId: 'a' }), FacultyTaskCommandError);
  assert.throws(() => facultyTaskDiscussionView(thread, 'other_owner', 't', { participantId: 'a' }, true), FacultyTaskCommandError);
  assert.doesNotMatch(JSON.stringify(facultyTaskWorkflowView(thread, 'b', 't')), /PRIVATE A|PRIVATE RESPONSE A|PRIVATE B/);
  const page = facultyTaskDiscussionView(thread, 'owner', 't', { participantId: 'a', limit: '1' }, true);
  assert.equal(page.messages.length, 1);
  assert.equal(facultyTaskDiscussionView(thread, 'owner', 't', { participantId: 'a', after: page.nextAfter! }, true).messages.length, 1);
  for (const corrupt of [
    (message: any) => { message.participantId = 'foreign'; },
    (message: any) => { message.version = thread.tasks[0].facultyWorkflow!.history[0].version; },
    (message: any) => { message.text = 'bad\u0000'; },
    (message: any) => { message.side = 'organizer'; },
  ]) { const malformed = structuredClone(thread.tasks[0]); corrupt(malformed.facultyWorkflow!.discussion![0]); assert.throws(() => validateFacultyTaskWorkflow(malformed), StorageFormatError); }
  thread.users[0].active = false;
  assert.throws(() => applyFacultyTaskComment(thread, 'a', 'comment-a-one', first, false, now), FacultyTaskCommandError);
}
{
  const hiddenActor = structuredClone(state);
  hiddenActor.users.find(user => user.id === 'a')!.active = false;
  const view = facultyTaskWorkflowView(hiddenActor, 'b', 't');
  assert.equal(view.mode, 'review');
  assert.equal(view.submission!.submittedByLabel, 'Участник задачи');
  assert.equal(view.history![0].actorLabel, 'Участник задачи');
  assert.equal(view.history!.at(-1)!.actorLabel, 'admin');
  assert.doesNotMatch(JSON.stringify(view), /"actorId":|"submittedBy":|"telegramId":/);
}
rejected(state, 'b', 'late-submit-key', { ...submit, expectedVersion: 6 }, 409);

// Replays check current authority, but never reopen a closed task.
state.users.find(user => user.id === 'a')!.active = false;
rejected(state, 'a', 'start-key', start, 403);
const removed = seed();
applyFacultyTaskCommand(removed, 'a', 'start-key', start, now);
currentTask(removed).assignedTo = ['b'];
rejected(removed, 'a', 'start-key', start, 404);
for (const setup of [
  (task: ReviewedFacultyTask) => { delete task.facultyWorkflow; },
  (task: ReviewedFacultyTask) => { task.status = 'cancelled'; task.cancelledAt = now.toISOString(); task.cancelledBy = 'admin'; },
  (task: ReviewedFacultyTask) => { task.facultyWorkflow!.schema = 2 as 1; },
]) {
  const candidate = seed(); setup(currentTask(candidate));
  rejected(candidate, 'a', 'start-key', start, 409);
  if (candidate.tasks[0].status === 'cancelled') assert.deepEqual(facultyTaskWorkflowView(candidate, 'a', 't').allowedActions, ['comment']);
}
const legacyAll = seed(); currentTask(legacyAll).facultyId = 'all';
rejected(legacyAll, 'a', 'start-key', start, 404);
const capacity = seed();
capacity.settings.idempotencyRecords = Array.from({ length: 5000 }, (_, index) => ({ actorId: 'other', key: String(index), operation: 'old', status: 'completed', createdAt: now.toISOString(), bodyHash: 'old' }));
rejected(capacity, 'a', 'start-key', start, 429);
const invalidTime = seed();
assert.throws(() => applyFacultyTaskCommand(invalidTime, 'a', 'start-key', start, new Date('invalid')), (error: unknown) => error instanceof FacultyTaskCommandError && error.status === 400);
assert.deepEqual(invalidTime, seed());
const oldTime = seed();
applyFacultyTaskCommand(oldTime, 'a', 'start-key', start, now);
const oldTimeBefore = structuredClone(oldTime);
assert.throws(() => applyFacultyTaskCommand(oldTime, 'a', 'old-time-submit', { ...submit }, new Date('2026-10-24T12:00:00.000Z')), (error: unknown) => error instanceof FacultyTaskCommandError && error.status === 409);
assert.deepEqual(oldTime, oldTimeBefore);
// Reader checks use a completed history with a return and a second submission.
const valid = structuredClone(currentTask(state));
const beforeRead = structuredClone(valid);
assert.deepEqual(validateFacultyTaskWorkflow(valid), valid.facultyWorkflow);
assert.deepEqual(valid, beforeRead, 'reader does not normalize or mutate source');
assert.deepEqual(validateFacultyTaskWorkflow(JSON.parse(JSON.stringify(valid))), valid.facultyWorkflow);
const read = validateFacultyTaskWorkflow(valid)!;
read.history[0].actorId = 'changed';
assert.deepEqual(valid, beforeRead, 'reader returns an independent copy');
const legacy = seed().tasks[0] as ReviewedFacultyTask; delete legacy.facultyWorkflow;
assert.equal(validateFacultyTaskWorkflow(legacy), undefined, 'missing marker stays legacy');
for (const breakData of [
  (task: any) => { task.facultyWorkflow = null; },
  (task: any) => { task.facultyWorkflow.schema = 2; },
  (task: any) => { task.facultyWorkflow.extra = 'future'; },
  (task: any) => { delete task.facultyWorkflow.history; },
  (task: any) => { task.facultyWorkflow.history = Array(1001).fill(task.facultyWorkflow.history[0]); },
  (task: any) => { task.facultyWorkflow.history[3].text = 'changed result'; },
  (task: any) => { task.facultyWorkflow.history[0].actorId = ''; },
  (task: any) => { task.facultyWorkflow.history[1].action = 'accept'; },
  (task: any) => { task.facultyWorkflow.history[1].link = 'javascript:alert(1)'; },
  (task: any) => { task.facultyWorkflow.history[2].text = ' '; },
  (task: any) => { task.facultyWorkflow.history[3].submissionVersion = 1; },
  (task: any) => { task.facultyWorkflow.history[3].version = 2; },
  (task: any) => { task.facultyWorkflow.history[3].at = '2026-10-24T00:00:00.000Z'; },
  (task: any) => { task.facultyWorkflow.history[4].extra = 'private'; },
  (task: any) => { task.facultyWorkflow.phase = 'review'; },
  (task: any) => { task.facultyWorkflow.submission.version = 8; },
  (task: any) => { task.facultyWorkflow.submission.extra = 'future'; },
  (task: any) => { task.facultyWorkflow.submission.submittedBy = 'admin'; },
  (task: any) => { task.facultyWorkflow.history.push({ ...task.facultyWorkflow.history[4], version: 7 }); task.version = 7; },
  (task: any) => { task.status = 'in_progress'; },
  (task: any) => { task.completedBy = 'admin'; },
  (task: any) => { task.facultyId = 'all'; },
  (task: any) => { task.assignedTo = ['a', 'a']; },
  (task: any) => { task.version = 2; },
]) {
  const broken = structuredClone(valid); breakData(broken);
  const snapshot = structuredClone(broken);
  assert.throws(() => validateFacultyTaskWorkflow(broken), StorageFormatError);
  assert.deepEqual(broken, snapshot, 'malformed input is rejected without deleting/repairing evidence');
}
const latest = seed();
const stale = structuredClone(latest);
delete stale.tasks[0].facultyWorkflow;
stale.tasks[0].title = 'STALE TITLE';
applyFacultyTaskCommand(latest, 'a', 'start-key', start, now);
applyFacultyTaskCommand(latest, 'b', 'submit-key', submit, now);
latest.settings.databaseRevision = 2;
stale.tasks.push({ ...stale.tasks[0], id: 'unrelated', title: 'Keep unrelated write' });
stale.settings.idempotencyRecords = [{ actorId: 'a', key: 'start-key', operation: 'unrelated:collision', status: 'completed', bodyHash: 'a'.repeat(64), createdAt: now.toISOString() }, { actorId: 'other', key: 'independent', operation: 'other:create', status: 'completed', bodyHash: 'b'.repeat(64), createdAt: now.toISOString() }];
const latestBefore = structuredClone(latest);
preserveFacultyTaskWorkflowsOnStaleSave(latest, stale);
assert.deepEqual(stale.tasks[0], latest.tasks[0], 'old writer cannot delete metadata or roll back the whole protected task');
assert.equal(stale.tasks[1].title, 'Keep unrelated write');
assert.equal(stale.settings.idempotencyRecords.filter(record => record.actorId === 'a' && record.key === 'start-key').length, 1, 'current namespace wins actor/key collision');
assert.ok(stale.settings.idempotencyRecords.some(record => record.operation === 'other:create'));
assert.deepEqual(stale.settings.idempotencyRecords.filter(record => record.operation.startsWith('mf:task:')), latest.settings.idempotencyRecords);
assert.deepEqual(latest, latestBefore, 'merge must not mutate authoritative state');
const missing = seed(); missing.tasks = [];
preserveFacultyTaskWorkflowsOnStaleSave(latest, missing);
assert.deepEqual(missing.tasks, latest.tasks, 'old snapshot missing a newly committed task preserves it');
const deleted = structuredClone(latest); deleted.tasks = []; deleted.settings.databaseRevision = 3;
const oldDeleted = structuredClone(latest);
delete oldDeleted.tasks[0].facultyWorkflow;
preserveFacultyTaskWorkflowsOnStaleSave(deleted, oldDeleted);
assert.deepEqual(oldDeleted.tasks, [], 'receipt task identity also protects deletion when old snapshot lost metadata');
const fresh = structuredClone(latest); fresh.tasks[0].title = 'Fresh edit';
const freshBefore = structuredClone(fresh);
preserveFacultyTaskWorkflowsOnStaleSave(latest, fresh);
assert.deepEqual(fresh, freshBefore, 'fresh synchronous commands remain authoritative');
{
  const notified = seed();
  notified.users.forEach((user, index) => { user.telegramId = String(810000 + index); });
  applyFacultyTaskCommand(notified, 'a', 'notify-start', start, now);
  applyFacultyTaskCommand(notified, 'b', 'notify-submit', submit, now);
  const queued = notified.settings.notificationDeliveries!;
  assert.deepEqual(queued.map(item => item.recipientId).sort(), ['admin', 'owner']);
  assert.equal(new Set(queued.map(item => item.dedupeKey)).size, 2);
  const snapshot = structuredClone(notified);
  assert.equal(applyFacultyTaskCommand(notified, 'b', 'notify-submit', submit, now).replayed, true);
  assert.deepEqual(notified, snapshot, 'replay must not enqueue another notification');
  for (const delivery of queued) {
    const context = readFacultyTaskNotificationContext(delivery.dedupeKey)!;
    assert.ok(context);
    assert.equal(facultyTaskNotificationKey(context), delivery.dedupeKey);
    assert.equal(canDeliverFacultyTaskNotification(notified, context, delivery.chatId), true);
    assert.equal(canDeliverFacultyTaskNotification(notified, context, '999999'), false);
    for (const mutate of [
      (copy: SimulationState) => { copy.users.find(user => user.id === context.recipientId)!.active = false; },
      (copy: SimulationState) => { copy.users.find(user => user.id === context.recipientId)!.telegramId = '999999'; },
      (copy: SimulationState) => { copy.tasks[0].status = 'cancelled'; },
    ]) {
      const copy = structuredClone(notified); mutate(copy);
      assert.equal(canDeliverFacultyTaskNotification(copy, context, delivery.chatId), false);
    }
    assert.equal(readFacultyTaskNotificationContext(delivery.dedupeKey + 'broken'), undefined);
    const commented = structuredClone(notified);
    applyFacultyTaskComment(commented, 'a', 'notify-comment-' + context.recipientId, { taskId: 't', expectedVersion: commented.tasks[0].version!, text: 'Private question' }, false, now);
    assert.equal(canDeliverFacultyTaskNotification(commented, context, delivery.chatId), true, 'a comment does not supersede the pending workflow event');
  }
  const old = seed(); old.settings.databaseRevision = 1;
  notified.settings.databaseRevision = 2;
  preserveFacultyTaskWorkflowsOnStaleSave(notified, old);
  assert.deepEqual(old.settings.notificationDeliveries, queued, 'stale save must retain atomic notification intents');
  applyFacultyTaskCommand(notified, 'owner', 'notify-return', { ...review, type: 'return', reason: 'PRIVATE RETURN REASON' }, now);
  const returned = notified.settings.notificationDeliveries!.filter(item => readFacultyTaskNotificationContext(item.dedupeKey)?.action === 'return');
  assert.deepEqual(returned.map(item => item.recipientId).sort(), ['a', 'b']);
  assert.equal(canDeliverFacultyTaskNotification(notified, readFacultyTaskNotificationContext(queued[0].dedupeKey)!, queued[0].chatId), false, 'old review intent becomes stale');
  for (const delivery of returned) {
    const context = readFacultyTaskNotificationContext(delivery.dedupeKey)!;
    const copy = structuredClone(notified);
    copy.users.find(user => user.id === context.recipientId)!.facultyId = 'other';
    assert.equal(canDeliverFacultyTaskNotification(copy, context, delivery.chatId), false);
    copy.users.find(user => user.id === context.recipientId)!.facultyId = 'f';
    copy.tasks[0].assignedTo = [];
    assert.equal(canDeliverFacultyTaskNotification(copy, context, delivery.chatId), false);
    copy.tasks[0].assignedTo = ['a', 'b'];
    copy.settings.facultyModule = { version: 1, roleCatalog: [], applications: [], accessByUser: {
      [context.recipientId]: { userId: context.recipientId, facultyId: 'f', roleIds: [], primaryRoleId: 'role', status: 'revoked', source: 'admin', version: 1, decidedBy: 'admin', decidedAt: now.toISOString() },
    } };
    assert.equal(canDeliverFacultyTaskNotification(copy, context, delivery.chatId), false, 'revoked managed access denies even with unchanged Task version');
  }
  assert.doesNotMatch(JSON.stringify(notified.settings.notificationDeliveries), /PRIVATE RETURN REASON|Done|Updated result/);
  const full = structuredClone(snapshot);
  full.settings.notificationDeliveries = Array.from({ length: FACULTY_TASK_NOTIFICATION_LIMIT }, () => structuredClone(queued[0]));
  rejected(full, 'owner', 'notify-overflow', { ...review, type: 'return', reason: 'Private' }, 429);
  const accepted = structuredClone(snapshot);
  applyFacultyTaskCommand(accepted, 'admin', 'notify-accept', review, now);
  const acceptedIntents = accepted.settings.notificationDeliveries!.filter(item => readFacultyTaskNotificationContext(item.dedupeKey)?.action === 'accept');
  assert.deepEqual(acceptedIntents.map(item => item.recipientId).sort(), ['a', 'b']);
  assert.ok(acceptedIntents.every(item => canDeliverFacultyTaskNotification(accepted, readFacultyTaskNotificationContext(item.dedupeKey)!, item.chatId)));
}
console.log('Faculty task workflow passed: transitions/CAS/authority, strict storage, stale Task/receipt/outbox preservation, atomic intents/replay/capacity and current recipient policy. Submit/review HTTP remain disabled.');
{
  let draftState = seed();
  draftState.users.forEach((user, index) => { user.telegramId = String(830000 + index); });
  applyFacultyTaskCommand(draftState, 'a', 'draft-start', start, now);
  let saved = beginFacultyTaskBotDraft(draftState, '830000', '830000', 't', 'submit', now);
  saved = saveFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version, { text: 'Durable result' }, now);
  const beforeInvalid = structuredClone(draftState);
  assert.throws(() => saveFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version, { text: '   ' }, now), FacultyTaskCommandError);
  assert.deepEqual(draftState, beforeInvalid);
  assert.throws(() => saveFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version, { link: 'javascript:bad' }, now), FacultyTaskCommandError);
  assert.deepEqual(draftState, beforeInvalid);
  assert.throws(() => saveFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version - 1, { text: 'Old writer' }, now), FacultyTaskCommandError);
  draftState = JSON.parse(JSON.stringify(draftState));
  assert.equal(ownFacultyTaskBotDraft(draftState, '830000', '830000', 't')!.text, 'Durable result');
  const oldContext = saved.context;
  saved = beginFacultyTaskBotDraft(draftState, '830000', '830000', 't', 'submit', new Date(now.getTime() + FACULTY_TASK_BOT_CONTEXT_MS + 1));
  assert.equal(saved.text, 'Durable result');
  assert.notEqual(saved.context.nonce, oldContext.nonce);
  const resumedAt = new Date(now.getTime() + FACULTY_TASK_BOT_CONTEXT_MS + 1);
  assert.throws(() => saveFacultyTaskBotDraft(draftState, oldContext, '830000', '830000', saved.version, { text: 'Stale' }, resumedAt), FacultyTaskCommandError);
  saved = saveFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version, { link: 'https://example.com/evidence' }, resumedAt);
  commitFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version, resumedAt);
  assert.equal(currentTask(draftState).facultyWorkflow!.phase, 'review');
  assert.equal(currentTask(draftState).facultyWorkflow!.drafts!.a, undefined);
  const afterCommit = structuredClone(draftState);
  assert.equal(commitFacultyTaskBotDraft(draftState, saved.context, '830000', '830000', saved.version, resumedAt).replayed, true);
  assert.deepEqual(draftState, afterCommit);
  let reason = beginFacultyTaskBotDraft(draftState, '830003', '830003', 't', 'return', resumedAt);
  reason = saveFacultyTaskBotDraft(draftState, reason.context, '830003', '830003', reason.version, { reason: 'Need more evidence' }, resumedAt);
  cancelFacultyTaskBotDraft(draftState, '830003', '830003', 't', reason.context.nonce, reason.version);
  assert.equal(currentTask(draftState).facultyWorkflow!.phase, 'review');
  reason = beginFacultyTaskBotDraft(draftState, '830003', '830003', 't', 'return', resumedAt);
  reason = saveFacultyTaskBotDraft(draftState, reason.context, '830003', '830003', reason.version, { reason: 'Need evidence' }, resumedAt);
  commitFacultyTaskBotDraft(draftState, reason.context, '830003', '830003', reason.version, resumedAt);
  assert.equal(currentTask(draftState).facultyWorkflow!.phase, 'in_progress');
  assert.equal(currentTask(draftState).facultyWorkflow!.drafts!.owner, undefined);
}
{
  const bot = seed();
  bot.users.forEach((user, index) => { user.telegramId = String(820000 + index); });
  const context = createFacultyTaskBotContext(bot, '820000', '820000', 't', 'start', now);
  assert.ok(Buffer.byteLength(`fwt:${context.nonce}`) <= 64);
  const unchanged = structuredClone(bot);
  const rotatedActor = structuredClone(bot); rotatedActor.users[0].telegramInviteVersion = 1;
  assert.throws(() => applyFacultyTaskBotContext(rotatedActor, context, '820000', '820000', context.nonce, {}, now), FacultyTaskCommandError);
  const rotatedAccess = structuredClone(bot);
  rotatedAccess.settings.facultyModule = { version: 1, roleCatalog: [], applications: [], accessByUser: {
    a: { userId: 'a', facultyId: 'f', roleIds: [], primaryRoleId: 'role', status: 'approved', source: 'admin', version: 1, decidedBy: 'admin', decidedAt: now.toISOString() },
  } };
  assert.equal(canReadFacultyTask(rotatedAccess, rotatedAccess.users[0], rotatedAccess.tasks[0]), true);
  assert.throws(() => applyFacultyTaskBotContext(rotatedAccess, context, '820000', '820000', context.nonce, {}, now), FacultyTaskCommandError, 'restored authority does not restore an older access generation');
  for (const [telegramId, chatId, nonce, payload, time] of [
    ['820001', '820001', context.nonce, {}, now], ['820000', '-100', context.nonce, {}, now],
    ['820000', '820000', '0'.repeat(32), {}, now], ['820000', '820000', context.nonce, { expectedVersion: 1 }, now],
    ['820000', '820000', context.nonce, {}, new Date(now.getTime() + FACULTY_TASK_BOT_CONTEXT_MS)],
  ] as const) {
    assert.throws(() => applyFacultyTaskBotContext(bot, context, telegramId, chatId, nonce, payload, time), FacultyTaskCommandError);
    assert.deepEqual(bot, unchanged);
  }
  applyFacultyTaskBotContext(bot, context, '820000', '820000', context.nonce, {}, now);
  const started = structuredClone(bot);
  assert.equal(applyFacultyTaskBotContext(bot, context, '820000', '820000', context.nonce, {}, now).replayed, true);
  assert.deepEqual(bot, started);
  const submitContext = createFacultyTaskBotContext(bot, '820000', '820000', 't', 'submit', now);
  const stale = structuredClone(bot); stale.tasks[0].version!++;
  assert.throws(() => applyFacultyTaskBotContext(stale, submitContext, '820000', '820000', submitContext.nonce, { text: 'Done' }, now), FacultyTaskCommandError);
  applyFacultyTaskBotContext(bot, submitContext, '820000', '820000', submitContext.nonce, { text: 'Done' }, now);
  const reviewContext = createFacultyTaskBotContext(bot, '820003', '820003', 't', 'return', now);
  assert.equal(reviewContext.expectedSubmissionVersion, 1);
  applyFacultyTaskBotContext(bot, reviewContext, '820003', '820003', reviewContext.nonce, { reason: 'Evidence' }, now);
  assert.equal(bot.tasks[0].facultyWorkflow!.phase, 'in_progress');
  bot.users[0].active = false;
  assert.throws(() => applyFacultyTaskBotContext(bot, context, '820000', '820000', context.nonce, {}, now), FacultyTaskCommandError);
}

{
  const state = seed(); state.users.find(u => u.id === 'owner')!.telegramId = '100';
  applyFacultyTaskCommand(state, 'a', 'cleanup-start', { type: 'start', taskId: 't', expectedVersion: 1 }, now);
  applyFacultyTaskCommand(state, 'a', 'cleanup-submit', { type: 'submit', taskId: 't', expectedVersion: 2, text: 'Result' }, now);
  const delivery = state.settings.notificationDeliveries!.find(d => d.recipientId === 'owner')!;
  Object.assign(delivery, { status: 'sent', telegramMessageId: 123, sentAt: now.toISOString() });
  const at = now.getTime();
  assert.equal(facultyTaskNoticeCleanup(state, delivery, at), undefined);
  assert.equal(facultyTaskNoticeCleanup(state, delivery, at + 47 * 3600000 - 1), undefined);
  assert.equal(facultyTaskNoticeCleanup(state, delivery, at + 47 * 3600000), 'delete');
  assert.equal(facultyTaskNoticeCleanup(state, delivery, at + 48 * 3600000), 'expired');
  applyFacultyTaskCommand(state, 'owner', 'cleanup-accept', { type: 'accept', taskId: 't', expectedVersion: 3, expectedSubmissionVersion: 1 }, now);
  assert.equal(facultyTaskNoticeCleanup(state, delivery, at), 'delete');
  for (const patch of [{ status: 'unknown' }, { telegramMessageId: undefined }, { chatId: '999' }, { sentAt: 'bad' },
    { telegramDeletedAt: now.toISOString() }, { telegramDeleteAbandonedAt: now.toISOString() },
    { telegramDeleteRetryAt: new Date(at + 60000).toISOString() }, { sentAt: new Date(at + 60000).toISOString() }]) {
    assert.equal(facultyTaskNoticeCleanup(state, { ...delivery, ...patch } as typeof delivery, at), undefined);
  }
  const retry = { ...delivery, telegramDeleteRetryAt: new Date(at + 49 * 3600000).toISOString() };
  assert.equal(facultyTaskNoticeCleanup(state, retry, at + 48 * 3600000), 'expired');
  state.settings.notificationDeliveries!.find(d => d.id === delivery.id)!.telegramDeletedAt = now.toISOString();
  const stale = structuredClone(state); stale.settings.notificationDeliveries![0].telegramDeletedAt = undefined;
  state.settings.databaseRevision = 2; stale.settings.databaseRevision = 1;
  preserveFacultyTaskWorkflowsOnStaleSave(state, stale);
  assert.equal(stale.settings.notificationDeliveries![0].telegramDeletedAt, now.toISOString());
}
