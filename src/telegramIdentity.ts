import crypto from 'node:crypto';
import type { SimulationState, User } from './types.js';
import { isUserActive } from './userLifecycle.js';
import { isKnownUserRole } from './userAccess.js';
import { StorageFormatError } from './facultyModule.js';

export class TelegramIdentityError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'TelegramIdentityError';
  }
}

const canonicalId = (value: unknown): value is string => typeof value === 'string'
  && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

export function findUserByTelegramIdentity(state: SimulationState, telegramId: string | number): User | undefined {
  const id = String(telegramId);
  if (!canonicalId(id)) return undefined;
  const matches = state.users.filter((user) => user.telegramId === id);
  return matches.length === 1 && isUserActive(matches[0]) && isKnownUserRole(matches[0].role) ? matches[0] : undefined;
}

export function issueTelegramInvite(state: SimulationState, actorId: string, userId: string, expectedVersion: unknown, now = new Date()) {
  if (!state.users.some((user) => user.id === actorId && user.role === 'admin' && user.registered && isUserActive(user))) {
    throw new TelegramIdentityError(403, 'Приглашать участников может только администратор.');
  }
  const user = state.users.find((item) => item.id === userId);
  if (!user || !isUserActive(user) || !isKnownUserRole(user.role)) throw new TelegramIdentityError(404, 'Участник не найден.');
  if (user.telegramId) throw new TelegramIdentityError(409, 'Telegram уже подтверждён для этого участника.');
  const version = user.telegramInviteVersion || 0;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== version) throw new TelegramIdentityError(409, 'Приглашение уже изменилось. Обнови данные.');
  if (version >= Number.MAX_SAFE_INTEGER) throw new TelegramIdentityError(409, 'Достигнут лимит обновлений приглашения. Требуется проверка администратора.');
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + 7 * 86400000).toISOString();
  user.telegramInviteHash = crypto.createHash('sha256').update(token).digest('hex');
  user.telegramInviteExpiresAt = expiresAt;
  user.telegramInviteVersion = version + 1;
  // The raw token is returned once to the admin and never stored in the state/receipts.
  return { token, expiresAt, version: user.telegramInviteVersion };
}

export function consumeTelegramInvite(state: SimulationState, token: string, telegramId: string, username?: string, now = new Date()): User {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new TelegramIdentityError(403, 'Приглашение недействительно.');
  return consumeTelegramInviteHash(state, crypto.createHash('sha256').update(token).digest('hex'), telegramId, username, now);
}

// Called only for the hash derived at trusted inbox ingress, never for a client-supplied hash.
export function consumeTelegramInviteHash(state: SimulationState, tokenHash: string, telegramId: string, username?: string, now = new Date()): User {
  const invalid = () => new TelegramIdentityError(403, 'Приглашение недействительно. Попроси администратора прислать новую личную ссылку.');
  if (!canonicalId(telegramId) || !/^[a-f0-9]{64}$/.test(tokenHash)
    || state.users.some((user) => user.telegramId === telegramId)) throw invalid();
  const hash = Buffer.from(tokenHash, 'hex');
  const matches = state.users.filter((user) => /^[a-f0-9]{64}$/.test(user.telegramInviteHash || '')
    && crypto.timingSafeEqual(hash, Buffer.from(user.telegramInviteHash!, 'hex')));
  const user = matches.length === 1 ? matches[0] : undefined;
  if (!user || !isUserActive(user) || !isKnownUserRole(user.role) || user.telegramId
    || !Number.isSafeInteger(user.telegramInviteVersion) || !user.telegramInviteVersion
    || !user.telegramInviteExpiresAt || !(Date.parse(user.telegramInviteExpiresAt) > now.getTime())) throw invalid();
  if (user.telegramInviteVersion >= Number.MAX_SAFE_INTEGER) throw invalid();
  user.telegramInviteVersion++;
  user.telegramId = telegramId;
  if (username && /^[a-zA-Z0-9_]{1,32}$/.test(username)) user.username = `@${username}`;
  user.registered = true;
  user.joinedAt ||= now.toISOString();
  user.lastSeenAt = now.toISOString();
  delete user.telegramInviteHash;
  delete user.telegramInviteExpiresAt;
  return user;
}

export function protectTelegramInviteUpdate(update: Record<string, any>): Record<string, any> {
  const payload = structuredClone(update);
  delete payload.__megaInviteHash;
  const message = payload.message;
  const match = typeof message?.text === 'string' ? message.text.trim().match(/^\/start(?:@\w+)?\s+invite_([A-Za-z0-9_-]{43})$/i) : null;
  if (match && message.chat?.type === 'private' && Number.isSafeInteger(message.from?.id)
    && message.from.id > 0 && message.chat.id === message.from.id && message.from.is_bot !== true) {
    payload.__megaInviteHash = crypto.createHash('sha256').update(match[1]).digest('hex');
  }
  // Neither durable inbox nor user message history should retain a bearer secret.
  const redact = (value: any): any => {
    if (typeof value === 'string') return value.replace(/invite_[A-Za-z0-9_-]{43}/gi, '[личное приглашение]');
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) value[key] = redact(value[key]);
    }
    return value;
  };
  return redact(payload);
}

/** Preserve newer identities against every old async snapshot, in JSON and Sheets modes.
 * User deletion is soft; records added by a newer commit must not disappear either.
 */
export function mergeTelegramIdentityUsers(current: User[], incoming: User[]): User[] {
  const currentById = new Map(current.map((user) => [user.id, user]));
  const authorityFields: Array<keyof User> = ['realName', 'telegramId', 'telegramInviteHash', 'telegramInviteExpiresAt', 'registered', 'role', 'facultyId', 'active', 'deactivatedAt', 'deactivatedBy', 'competencies', 'primaryCompetency'];
  const merged = incoming.map((user) => {
    const latest = currentById.get(user.id);
    if (!latest) return user;
    const latestVersion = latest.telegramInviteVersion || 0;
    const incomingVersion = user.telegramInviteVersion || 0;
    if (latestVersion > incomingVersion) return structuredClone(latest);
    if (latestVersion === incomingVersion && authorityFields.some((field) => JSON.stringify(latest[field]) !== JSON.stringify(user[field]))) {
      if (latestVersion >= Number.MAX_SAFE_INTEGER) throw new StorageFormatError('Telegram identity revision limit reached');
      return { ...user, telegramInviteVersion: latestVersion + 1 };
    }
    return user;
  });
  const ids = new Set(incoming.map((user) => user.id));
  for (const user of current) if (!ids.has(user.id)) merged.push(structuredClone(user));
  return merged;
}
