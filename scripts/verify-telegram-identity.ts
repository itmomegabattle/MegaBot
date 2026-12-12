import assert from 'node:assert/strict';
import { prepareIdentityRestore } from '../src/identityRestore.js';
import { consumeTelegramInvite, consumeTelegramInviteHash, findUserByTelegramIdentity, issueTelegramInvite, mergeTelegramIdentityUsers, protectTelegramInviteUpdate, TelegramIdentityError } from '../src/telegramIdentity.js';
import { sanitizeSimulationState } from '../src/stateMaintenance.js';
import { deactivateUser } from '../src/userLifecycle.js';
import { recordTelegramUpdates } from '../src/telegramInbox.js';
import type { SimulationState } from '../src/types.js';

const now = new Date('2026-10-22T10:00:00.000Z');
const makeState = (): SimulationState => ({ users: [
  { id: 'admin', role: 'admin', realName: 'Admin', username: '@admin', avatarSeed: 'a', registered: true, telegramId: '100' },
  { id: 'member', role: 'organizer', realName: 'Member', username: '@member', avatarSeed: 'm', registered: true, telegramId: '200' },
  { id: 'invitee', role: 'organizer', realName: 'Invited', username: '@invited', avatarSeed: 'i', registered: false },
], tasks: [], meetings: [], availabilities: {}, messages: {} });
let state = makeState();
function rejects(action: () => unknown, status: number) {
  const before = structuredClone(state);
  assert.throws(action, (error) => error instanceof TelegramIdentityError && error.status === status);
  assert.deepEqual(state, before, 'invalid invitation must never change users');
}
assert.equal(findUserByTelegramIdentity(state, 300), undefined);
assert.equal(findUserByTelegramIdentity(state, 200)?.id, 'member');
rejects(() => issueTelegramInvite(state, 'member', 'invitee', 0, now), 403);
rejects(() => issueTelegramInvite(state, 'admin', 'member', 0, now), 409);
rejects(() => issueTelegramInvite(state, 'admin', 'invitee', 1, now), 409);
const first = issueTelegramInvite(state, 'admin', 'invitee', 0, now);
assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
assert.equal(JSON.stringify(state).includes(first.token), false);
const expired = new Date(now.getTime() + 7 * 86400000);
rejects(() => consumeTelegramInvite(state, first.token, '300', 'invited', expired), 403);
rejects(() => consumeTelegramInvite(state, first.token, '200', 'invited', now), 403);
rejects(() => consumeTelegramInvite(state, first.token, '0300', 'invited', now), 403);
rejects(() => consumeTelegramInvite(state, first.token, '9007199254740992', 'invited', now), 403);
rejects(() => consumeTelegramInvite(state, 'invalid', '300', 'invited', now), 403);
const rotated = issueTelegramInvite(state, 'admin', 'invitee', first.version, now);
rejects(() => issueTelegramInvite(state, 'admin', 'invitee', first.version, now), 409);
rejects(() => consumeTelegramInvite(state, first.token, '300', 'invited', now), 403);
state = sanitizeSimulationState(JSON.parse(JSON.stringify(state)));
const user = consumeTelegramInvite(state, rotated.token, '300', 'changed_name', now);
assert.equal(user.id, 'invitee');
assert.equal(user.telegramId, '300');
assert.equal(user.username, '@changed_name');
assert.equal(user.role, 'organizer');
assert.equal(user.telegramInviteHash, undefined);
assert.equal(user.telegramInviteExpiresAt, undefined);
assert.equal(user.registered, true);
assert.equal(state.users.length, 3);
assert.equal(findUserByTelegramIdentity(state, 300)?.id, 'invitee');
rejects(() => consumeTelegramInvite(state, rotated.token, '301', 'invited', now), 403);
state.users.push({ ...state.users[2], id: 'duplicate', active: false });
assert.equal(findUserByTelegramIdentity(state, 300), undefined, 'duplicate binding, even inactive, must fail closed');

state = makeState();
const invite = issueTelegramInvite(state, 'admin', 'invitee', 0, now);
const beforeIssue = makeState();
assert.equal(mergeTelegramIdentityUsers(state.users, beforeIssue.users)[2].telegramInviteHash, state.users[2].telegramInviteHash, 'a pre-issue snapshot must not erase an issued ticket');
const raw = { update_id: 42, __megaInviteHash: 'f'.repeat(64), message: { message_id: 42, chat: { type: 'private', id: 300 }, from: { id: 300, username: 'invited' }, text: `/start invite_${invite.token}` } };
const protectedUpdate = protectTelegramInviteUpdate(raw);
assert.notEqual(protectedUpdate.__megaInviteHash, raw.__megaInviteHash, 'external digest must be overwritten with one derived from the token');
assert.equal(JSON.stringify(protectedUpdate).includes(invite.token), false);
assert.ok(raw.message.text.includes(invite.token), 'receipt normalization must not modify the raw request');
const forged = protectTelegramInviteUpdate({ ...raw, message: { ...raw.message, text: '/start' } });
assert.equal(forged.__megaInviteHash, undefined, 'external digest alone is never trusted');
const grouped = protectTelegramInviteUpdate({ ...raw, message: { ...raw.message, chat: { type: 'supergroup', id: -100 } } });
assert.equal(grouped.__megaInviteHash, undefined);
assert.equal(JSON.stringify(grouped).includes(invite.token), false);
const wrongChat = protectTelegramInviteUpdate({ ...raw, message: { ...raw.message, chat: { type: 'private', id: 999 } } });
assert.equal(wrongChat.__megaInviteHash, undefined);
for (const content of [
  { message: { ...raw.message, text: `/START INVITE_${invite.token}` } },
  { message: { ...raw.message, text: 'Ответ', reply_to_message: raw.message } },
  { message: { caption: `INVITE_${invite.token}`, chat: raw.message.chat, from: raw.message.from } },
  { edited_message: raw.message },
  { message: { ...raw.message, text: 'Ссылка', entities: [{ type: 'text_link', url: `https://t.me/test?start=invite_${invite.token}` }] } },
]) {
  const synthetic = makeState();
  recordTelegramUpdates(synthetic, [{ update_id: 99, ...content }], now);
  assert.equal(JSON.stringify(synthetic).includes(invite.token), false, 'all nested text/URL payloads must redact the secret');
}
recordTelegramUpdates(state, [raw], now);
assert.equal(JSON.stringify(state).includes(invite.token), false, 'durable inbox must store no bearer secret');
state = sanitizeSimulationState(JSON.parse(JSON.stringify(state)));
const beforeConsume = structuredClone(state.users);
consumeTelegramInviteHash(state, String(state.settings!.telegramInbox![0].payload.__megaInviteHash), '300', 'invited', now);
state.users = mergeTelegramIdentityUsers(state.users, beforeConsume);
assert.equal(findUserByTelegramIdentity(state, 300)?.id, 'invitee', 'hash-only durable update must resume after restart');
assert.equal(state.users[2].telegramInviteHash, undefined, 'a pre-consume snapshot must not resurrect the ticket');
rejects(() => consumeTelegramInvite(state, invite.token, '301', 'other', now), 403);
const beforeRevoke = structuredClone(state.users);
const revokedMember = structuredClone(state.users);
revokedMember[2].role = 'faculty_helper';
const changed = mergeTelegramIdentityUsers(state.users, revokedMember);
assert.ok(changed[2].telegramInviteVersion! > state.users[2].telegramInviteVersion!);
assert.equal(mergeTelegramIdentityUsers(changed, beforeRevoke)[2].role, 'faculty_helper', 'old writers must not revert current authority');
const oldProfileWriter = structuredClone(changed);
const updatedProfile = structuredClone(changed);
updatedProfile[2].realName = 'Новое Имя';
const profileSaved = mergeTelegramIdentityUsers(changed, updatedProfile);
assert.ok(profileSaved[2].telegramInviteVersion! > changed[2].telegramInviteVersion!);
assert.equal(mergeTelegramIdentityUsers(profileSaved, oldProfileWriter)[2].realName, 'Новое Имя', 'old writers must not overwrite a saved profile name');

state = makeState();
const revoked = issueTelegramInvite(state, 'admin', 'invitee', 0, now);
assert.equal(deactivateUser(state, 'invitee', 'admin').ok, true);
rejects(() => consumeTelegramInvite(state, revoked.token, '300', 'invited', now), 403);
assert.equal(state.users[2].telegramInviteHash, undefined);
assert.equal(state.users[2].telegramInviteVersion, 2);
state = makeState();
issueTelegramInvite(state, 'admin', 'invitee', 0, now);
state.users[2].telegramInviteExpiresAt = '2026-02-30T12:00:00.000Z';
assert.equal(sanitizeSimulationState(state).users[2].telegramInviteHash, undefined, 'corrupt invite metadata must fail closed');
state = makeState();
const restoreInvite = issueTelegramInvite(state, 'admin', 'invitee', 0, now);
const oldBackup = structuredClone(state);
consumeTelegramInvite(state, restoreInvite.token, '300', 'invited', now);
const unsafeRestored = structuredClone(oldBackup);
assert.equal(consumeTelegramInvite(unsafeRestored, restoreInvite.token, '301', 'invited', now).telegramId, '301', 'negative control: an unprepared old backup revives a consumed invite');
const prepared = prepareIdentityRestore(oldBackup);
assert.equal(prepared.revokedInvites, 1);
assert.deepEqual(prepared.sessions, { version: 1, sessions: [] });
assert.deepEqual(oldBackup.users[2].telegramInviteHash !== undefined, true, 'backup input remains intact');
assert.deepEqual(prepared.state.users.slice(0, 2), oldBackup.users.slice(0, 2));
assert.deepEqual(prepared.state.tasks, oldBackup.tasks);
state = sanitizeSimulationState(JSON.parse(JSON.stringify(prepared.state)));
rejects(() => consumeTelegramInvite(state, restoreInvite.token, '302', 'invited', now), 403);
assert.equal(state.users[2].telegramInviteVersion, 2);
assert.deepEqual(prepareIdentityRestore(state).state, state, 'preparation is idempotent once artifacts are cleared');
const overflowBackup = structuredClone(oldBackup);
overflowBackup.users[2].telegramInviteVersion = Number.MAX_SAFE_INTEGER;
const beforeOverflow = structuredClone(overflowBackup);
assert.throws(() => prepareIdentityRestore(overflowBackup), /revision/);
assert.deepEqual(overflowBackup, beforeOverflow);
console.log('Telegram identity passed: numeric-only lookup, single-use invitations, revocation, secret-free inbox, restart binding and offline old-backup invite revocation rehearsal.');
