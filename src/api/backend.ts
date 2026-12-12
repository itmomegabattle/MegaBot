/// <reference types="vite/client" />

import { parseProjectLocalDate } from '../projectTime';

export const usesJavaBackend = import.meta.env?.MODE === 'java';

const javaAuthRoutes: Record<string, string> = {
  '/api/user/get-or-create': '/api/v1/auth/telegram',
  '/api/auth/me': '/api/v1/me',
  '/api/auth/logout': '/api/v1/auth/logout',
};

export function backendPath(path: string) {
  return usesJavaBackend ? javaAuthRoutes[path] ?? path : path;
}

export function javaLocalDate(value: string) {
  const date = parseProjectLocalDate(value);
  return date ? [date.year, date.month, date.day].map(part => String(part).padStart(2, '0')).join('-') : null;
}

export function javaAvailabilityWeek(weekStart: string, slots: Record<number, number[]>, unavailable: number[],
  outOfWeek: boolean, expectedVersion: number, activeDays: number[]) {
  const days = outOfWeek ? [] : activeDays.map(offset => {
    const date = new Date(weekStart + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + offset);
    const hardUnavailable = unavailable.includes(offset);
    const startMinutes = hardUnavailable ? [] : (slots[offset] ?? []).map(hour => hour * 60);
    return {
      date: date.toISOString().slice(0, 10),
      status: hardUnavailable ? 'unavailable' : startMinutes.length ? 'available' : 'unanswered',
      startMinutes,
    };
  });
  return { outOfWeek, expectedVersion, days };
}

type MeetingInput = {
  title: string; kind: string; eventId?: string; date: string; time: string; duration: number;
  participants: string[] | 'all'; competency?: string; topic?: string; description?: string;
};

export function javaMeetingMutation(input: MeetingInput, competencyId?: string, expectedVersion = 0) {
  const date = javaLocalDate(input.date);
  if (!date) throw new Error('Проверь дату встречи.');
  if (input.competency && !competencyId) throw new Error('Выбранная компетенция недоступна.');
  return {
    title: input.title,
    kind: input.kind,
    eventId: input.eventId || null,
    date,
    time: input.time.padStart(5, '0'),
    durationMinutes: input.duration * 60,
    audienceMode: competencyId ? 'block' : input.participants === 'all' ? 'all' : 'selected',
    competencyId: competencyId ?? null,
    selectedUserIds: competencyId || input.participants === 'all' ? [] : input.participants,
    topic: input.topic,
    description: input.description,
    expectedVersion,
  };
}

export async function resolveJavaMeetingMutation(input: MeetingInput, expectedVersion = 0) {
  let competencyId: string | undefined;
  if (input.competency) {
    const response = await fetch('/api/v1/catalogs', { cache: 'no-store' });
    const data = backendJson('/api/v1/catalogs', response, await response.json());
    if (!response.ok) throw new Error(data.error || 'Не удалось загрузить компетенции.');
    competencyId = data.competencies?.find((item: { id: string; name: string; scope: string; active: boolean }) =>
      item.active && item.scope === 'core' && item.name === input.competency)?.id;
  }
  return javaMeetingMutation(input, competencyId, expectedVersion);
}

export function backendJson(path: string, response: Response, data: any) {
  if (!usesJavaBackend) return data;
  if (!response.ok) {
    return { ...data, error: typeof data?.error === 'string' ? data.error : data?.message };
  }
  if (path === '/api/auth/logout') return { success: true };
  if (path !== '/api/auth/me' && path !== '/api/user/get-or-create') return data;
  const user = path === '/api/auth/me' ? data : data?.user;
  const role = user?.role;
  const scope = ['faculty_responsible', 'faculty_helper'].includes(role) ? 'faculty'
    : ['admin', 'organizer'].includes(role) ? 'core' : undefined;
  return { success: Boolean(scope && typeof user?.id === 'string'), scope, user };
}
