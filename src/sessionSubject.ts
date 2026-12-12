export type SessionSubject = { subject: 'member'; userId: string } | { subject: 'onboarding'; telegramId: string };

/** Legacy records without a tag are members only; malformed tags never acquire member authority. */
export function sessionSubject(value: unknown): SessionSubject | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.subject === undefined || record.subject === 'member') {
    if (typeof record.userId !== 'string' || !record.userId.trim() || record.userId.length > 200 || record.telegramId !== undefined) return undefined;
    return { subject: 'member', userId: record.userId };
  }
  if (record.subject === 'onboarding' && record.userId === undefined && typeof record.telegramId === 'string'
    && /^[1-9]\d*$/.test(record.telegramId) && Number.isSafeInteger(Number(record.telegramId))) {
    return { subject: 'onboarding', telegramId: record.telegramId };
  }
  return undefined;
}
