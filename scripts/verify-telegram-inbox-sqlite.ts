import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimTelegramInboxEntry, completeTelegramInboxEntry, recordTelegramUpdates } from '../src/telegramInbox.js';
import { openTelegramInboxStore } from '../src/telegramInboxStore.js';

const directory = mkdtempSync(join(tmpdir(), 'megabot-inbox-sqlite-'));
const path = join(directory, 'inbox.sqlite');
const now = new Date();
const event = (id: number, chat: number) => ({ update_id: id, message: { chat: { id: chat } } });
const legacy = recordTelegramUpdates({}, [event(1, 1)], now).inserted;
let store = openTelegramInboxStore(path, legacy);
try {
  assert.equal(store.record([event(1, 1), event(2, 1), event(3, 2)]).inserted.length, 2);
  const later = new Date(now.getTime() + 1000);
  assert.equal(store.next(later), 1);
  const lease = store.mutate(1, entry => claimTelegramInboxEntry(entry, later, 10_000))!;
  assert.ok(lease);
  assert.equal(store.next(later), 3);
  store.close();
  store = openTelegramInboxStore(path, legacy);
  assert.equal(store.next(later), 3);
  const expired = new Date(later.getTime() + 15_000);
  assert.equal(store.next(expired), 1);
  const newLease = store.mutate(1, entry => claimTelegramInboxEntry(entry, expired))!;
  assert.notEqual(newLease, lease);
  assert.equal(store.mutate(1, entry => completeTelegramInboxEntry(entry, lease)), false);
  assert.equal(store.mutate(1, entry => completeTelegramInboxEntry(entry, newLease)), true);
  assert.equal(store.next(expired), 2);
  assert.equal(store.record([event(1, 1)]).inserted.length, 0);
  console.log('SQLite inbox import, restart, ordering, lease fencing and deduplication passed.');
} finally {
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
