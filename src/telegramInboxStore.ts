import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { recordTelegramUpdates } from './telegramInbox.js';
import type { TelegramInboxEntry } from './types.js';

export function openTelegramInboxStore(path: string, legacy: TelegramInboxEntry[]) {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS inbox_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inbox (
      id INTEGER PRIMARY KEY,
      chat TEXT NOT NULL,
      status TEXT NOT NULL,
      due TEXT NOT NULL,
      entry TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS inbox_chat_status ON inbox (chat, status, id);
    CREATE INDEX IF NOT EXISTS inbox_due ON inbox (status, due, id);
  `);
  db.prepare("INSERT OR IGNORE INTO inbox_meta VALUES ('id', ?)").run(randomUUID());
  const id = String(db.prepare("SELECT value FROM inbox_meta WHERE key = 'id'").get()?.value);
  const insert = db.prepare('INSERT OR IGNORE INTO inbox VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE inbox SET status = ?, due = ?, entry = ? WHERE id = ?');
  const byId = db.prepare('SELECT entry FROM inbox WHERE id = ?');
  const all = db.prepare('SELECT entry FROM inbox ORDER BY id');
  const next = db.prepare(`
    SELECT item.id FROM inbox AS item
    WHERE item.status IN ('received', 'retry', 'processing') AND item.due <= ?
      AND NOT EXISTS (
        SELECT 1 FROM inbox AS earlier WHERE earlier.chat = item.chat AND earlier.id < item.id
          AND earlier.status IN ('received', 'retry', 'processing')
      )
    ORDER BY item.id LIMIT 1
  `);
  const due = (entry: TelegramInboxEntry) => entry.status === 'processing' ? entry.leasedUntil || '' : entry.availableAt;
  const parse = (row: { entry?: unknown } | undefined): TelegramInboxEntry | undefined =>
    row ? JSON.parse(String(row.entry)) : undefined;
  function transaction<T>(action: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function add(entry: TelegramInboxEntry) {
    return insert.run(entry.updateId, entry.chatKey, entry.status, due(entry), JSON.stringify(entry)).changes > 0;
  }

  try {
    transaction(() => legacy.forEach(add));
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    id,
    record(updates: unknown[]) {
      const { inserted } = recordTelegramUpdates({ settings: {} }, updates);
      return transaction(() => ({ inserted: inserted.filter(add) }));
    },
    entries() {
      return all.all().map(row => parse(row)!);
    },
    next(now = new Date()) {
      const row = next.get(now.toISOString());
      return row ? Number(row.id) : undefined;
    },
    mutate<T>(id: number, action: (entry: TelegramInboxEntry) => T) {
      return transaction(() => {
        const entry = parse(byId.get(id));
        if (!entry) return;
        const result = action(entry);
        update.run(entry.status, due(entry), JSON.stringify(entry), id);
        return result;
      });
    },
    close() {
      db.close();
    },
  };
}
