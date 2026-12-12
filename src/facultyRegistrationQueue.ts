import crypto from 'node:crypto';
import { FacultyCommandError } from './facultyRegistration.js';
import type { SimulationState } from './types.js';

/** Admin caller only. Draft contents and numeric Telegram bindings never enter the queue DTO. */
export function facultyRegistrationQueue(state: SimulationState, query: Record<string, unknown>) {
  const invalid = () => new FacultyCommandError(400, 'Некорректный фильтр или страница заявок. Обнови список.');
  if (Object.keys(query).some(key => !['status', 'search', 'limit', 'cursor'].includes(key))) throw invalid();
  const status = query.status === undefined ? 'pending' : query.status;
  if (!['pending', 'approved', 'rejected'].includes(status as string)) throw invalid();
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 160 || /[\u0000-\u001f\u007f]/.test(query.search))) throw invalid();
  const search = String(query.search || '').trim().toLocaleLowerCase('ru-RU');
  const limit = query.limit === undefined ? 20 : typeof query.limit === 'string' && /^[1-9]\d?$/.test(query.limit) ? Number(query.limit) : NaN;
  if (!(limit >= 1 && limit <= 50)) throw invalid();
  const scope = crypto.createHash('sha256').update(JSON.stringify([status, search, limit])).digest('hex');
  let anchor: { at: string; id: string } | undefined;
  if (query.cursor !== undefined) {
    if (typeof query.cursor !== 'string' || !/^[A-Za-z0-9_-]{1,600}$/.test(query.cursor)) throw invalid();
    try {
      const parsed = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'));
      if (!parsed || parsed.scope !== scope || typeof parsed.id !== 'string' || !parsed.id || parsed.id.length > 100
        || typeof parsed.at !== 'string' || new Date(parsed.at).toISOString() !== parsed.at) throw invalid();
      anchor = { at: parsed.at, id: parsed.id };
    } catch { throw invalid(); }
  }
  const module = state.settings?.facultyModule;
  const faculties = new Map((state.faculties || []).map(item => [item.id, item.name]));
  const roles = new Map((module?.roleCatalog || []).map(item => [item.id, item]));
  const notifications = new Map((state.settings?.notificationDeliveries || []).filter(item => item.category === 'faculty_registration_decision').map(item => [item.dedupeKey, item.status]));
  const matches = (module?.applications || []).filter(item => item.status === status && item.history.some(event => event.action === 'submit')
    && [item.realName, item.username, faculties.get(item.facultyId || '')].some(value => (value || '').toLocaleLowerCase('ru-RU').includes(search)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const remaining = anchor ? matches.filter(item => item.createdAt < anchor.at || (item.createdAt === anchor.at && item.id.localeCompare(anchor.id) < 0)) : matches;
  const page = remaining.slice(0, limit);
  const last = page.at(-1);
  return {
    initialized: Boolean(module), total: matches.length,
    applications: page.map(item => ({
      id: item.id, version: item.version, status: item.status, realName: item.realName || '', username: item.username || '',
      faculty: { id: item.facultyId || '', name: faculties.get(item.facultyId || '') || 'Факультет недоступен' },
      role: { id: item.primaryRoleId || '', label: roles.get(item.primaryRoleId || '')?.label || 'Роль недоступна', active: roles.get(item.primaryRoleId || '')?.active || false },
      updatedAt: item.updatedAt, submittedAt: item.history.filter(event => event.action === 'submit').at(-1)!.at,
      ...(item.decision ? { decision: { at: item.decision.at, reason: item.decision.reason || '', notificationStatus: notifications.get(`faculty-decision:${item.id}:${item.version}`) || 'not_recorded' } } : {}),
    })),
    nextCursor: remaining.length > limit && last ? Buffer.from(JSON.stringify({ scope, at: last.createdAt, id: last.id })).toString('base64url') : null,
  };
}
