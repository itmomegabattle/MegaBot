import crypto from 'node:crypto';
import { applyFacultyCommand, FacultyCommandError, type FacultyCommand } from './facultyRegistration.js';
import { createNotificationDelivery } from './notificationDelivery.js';
import type { FacultyApplication, SimulationState } from './types.js';

type Button = { text: string; callback_data: string };
// ponytail: bounded onboarding outbox; revisit these ceilings with measured registration traffic.
export const FACULTY_BOT_LIMITS = { replies: 2000, perSenderMinute: 12 } as const;
const token = (id: string, label: string) => crypto.createHash('sha256').update(JSON.stringify([id, label])).digest('hex').slice(0, 16);
const button = (text: string, callback_data: string): Button => ({ text: [...text].slice(0, 60).join(''), callback_data });

/** Only an unbound private sender can enter onboarding; inactive/core bindings stay closed. */
export function isFacultyRegistrationUpdate(state: SimulationState, update: Record<string, any>) {
  const callback = update.callback_query;
  const message = callback?.message || update.message;
  const sender = callback?.from || message?.from;
  return Boolean(state.settings?.facultyModule && !update.__megaInviteHash
    && message?.chat?.type === 'private' && Number.isSafeInteger(sender?.id) && sender.id > 0
    && message.chat.id === sender.id && sender.is_bot !== true
    && !state.users.some(user => user.telegramId === String(sender.id))
    && (callback ? typeof callback.data === 'string' && callback.data.startsWith('mfreg:') : typeof message?.text === 'string')
    && Number.isSafeInteger(update.update_id) && update.update_id >= 0);
}

/** Run inside the existing synchronous durable mutation. Application, receipt and reply commit together. */
export function processFacultyRegistrationUpdate(state: SimulationState, update: Record<string, any>, now = new Date()) {
  if (!isFacultyRegistrationUpdate(state, update)) return false;
  const callback = update.callback_query;
  const sender = callback?.from || update.message.from;
  const telegramId = String(sender.id);
  const key = `faculty-bot:${update.update_id}`;
  const deliveries = state.settings!.notificationDeliveries || [];
  if (deliveries.some(item => item.dedupeKey === key)) return true;
  const replies = deliveries.filter(item => item.category === 'faculty_registration');
  const ownReplies = replies.filter(item => item.chatId === telegramId);
  // Admission precedes commands and enqueue: rejected public input cannot grow storage.
  if (replies.length >= FACULTY_BOT_LIMITS.replies
    || ownReplies.filter(item => Date.parse(item.intendedAt) > now.getTime() - 60_000).length >= FACULTY_BOT_LIMITS.perSenderMinute
    || ownReplies.some(item => ['planned', 'retry', 'sending'].includes(item.status))) return 'limited' as const;
  let application = state.settings!.facultyModule!.applications.find(item => item.telegramId === telegramId);
  let page = 0;
  let errorText = '';
  const text = String(update.message?.text || '').trim();
  const choices = (step: FacultyApplication['step']) => step === 'faculty'
    ? state.faculties.filter(item => item.id !== 'all').map(item => ({ id: item.id, label: item.name }))
    : state.settings!.facultyModule!.roleCatalog.filter(item => item.active).map(item => ({ id: item.id, label: item.label, revision: item.version }));
  try {
    let command: FacultyCommand | undefined;
    if (callback) {
      const match = String(callback.data).match(/^mfreg:(\d+):(start|back|cancel|submit|page|pick)(?::([a-f0-9]{16}|\d+))?$/);
      if (!match || Number(match[1]) !== (application?.version || 0)) throw new FacultyCommandError(409, 'Эта кнопка устарела. Используй актуальную анкету ниже.');
      const action = match[2];
      if (action === 'start') command = { type: 'application.start', username: sender.username, expectedVersion: application?.version };
      else {
        if (!application) throw new FacultyCommandError(409, 'Сначала начни регистрацию.');
        if (action === 'page') {
          if (application.status !== 'draft' || !['faculty', 'role'].includes(application.step) || !/^\d{1,5}$/.test(match[3] || '')) throw new FacultyCommandError(400, 'Выбери страницу из списка.');
          page = Number(match[3]);
          if (page * 6 >= choices(application.step).length) throw new FacultyCommandError(409, 'Список изменился. Выбери заново.');
        } else if (action === 'pick') {
          if (application.status !== 'draft' || !['faculty', 'role'].includes(application.step)) throw new FacultyCommandError(409, 'Этот шаг уже завершён.');
          const matches = choices(application.step).filter(item => token(item.id, JSON.stringify([item.label, 'revision' in item ? item.revision : null])) === match[3]);
          if (matches.length !== 1) throw new FacultyCommandError(409, 'Список изменился. Выбери заново.');
          command = { type: 'application.edit', expectedVersion: application.version, field: application.step === 'faculty' ? 'facultyId' : 'primaryRoleId', value: matches[0].id };
        } else command = { type: `application.${action}` as 'application.back' | 'application.cancel' | 'application.submit', expectedVersion: application.version };
      }
    } else if (/^\/start(?:@\w+)?$|^\/register_faculty(?:@\w+)?$/i.test(text)) {
      // /start resumes without creating an application. Starting requires an explicit button.
    } else if (/^\/cancel(?:@\w+)?$/i.test(text) && application) {
      command = { type: 'application.cancel', expectedVersion: application.version };
    } else if (application?.status === 'draft' && application.step === 'name') {
      command = { type: 'application.edit', expectedVersion: application.version, field: 'realName', value: text };
    }
    if (command) applyFacultyCommand(state, { kind: 'telegram', telegramId }, key, command, now);
  } catch (error) {
    if (!(error instanceof FacultyCommandError)) throw error;
    errorText = `${error.message}\n\n`;
  }
  application = state.settings!.facultyModule!.applications.find(item => item.telegramId === telegramId);
  const version = application?.version || 0;
  const action = (label: string, name: string) => button(label, `mfreg:${version}:${name}`);
  let prompt: string;
  let rows: Button[][] = [];
  if (!application || ['rejected', 'cancelled'].includes(application.status) || (application.status === 'draft' && application.expiresAt <= now.toISOString())) {
    prompt = application?.status === 'rejected' ? `Заявка не одобрена.\n${application.decision?.reason || ''}\n\nМожно заполнить новую анкету.`
      : application?.status === 'draft' ? 'Срок черновика истёк. Заполни анкету заново.' : 'Здесь можно подать заявку от факультета. Доступ к задачам откроется после проверки администратором.';
    rows = [[action('Присоединиться от факультета', 'start')]];
  } else if (application.status === 'pending') {
    prompt = 'Заявка отправлена и ожидает проверки. Рабочий доступ пока закрыт. Чтобы исправить анкету, отзови заявку и заполни её заново.';
    rows = [[action('Отозвать заявку', 'cancel')]];
  } else if (application.status === 'approved') {
    prompt = 'Заявка уже одобрена. Если вход недоступен, обратись к администратору.';
  } else {
    const step = application.step;
    if (step === 'name') prompt = 'Как тебя зовут?\nНапиши фамилию, имя и отчество, если оно есть.';
    else if (step === 'confirm') {
      const faculty = state.faculties.find(item => item.id === application!.facultyId);
      const role = state.settings!.facultyModule!.roleCatalog.find(item => item.id === application!.primaryRoleId);
      prompt = `Проверь анкету\n\nФИО: ${application.realName}\nФакультет: ${faculty?.name || 'больше недоступен'}\nРоль: ${role?.label || 'больше недоступна'}`;
      rows.push([action('Отправить заявку', 'submit')]);
    } else {
      const list = choices(step);
      prompt = step === 'faculty' ? 'Выбери факультет' : 'Какая у тебя роль на факультете?';
      if (!list.length) prompt += '\nСписок пока пуст. Обратись к администратору.';
      rows = list.slice(page * 6, page * 6 + 6).map(item => [action(item.label, `pick:${token(item.id, JSON.stringify([item.label, 'revision' in item ? item.revision : null]))}`)]);
      if (list.length > 6) {
        prompt += `\nСтраница ${page + 1} из ${Math.ceil(list.length / 6)}`;
        const navigation: Button[] = [];
        if (page > 0) navigation.push(action('← Назад по списку', `page:${page - 1}`));
        if ((page + 1) * 6 < list.length) navigation.push(action('Дальше →', `page:${page + 1}`));
        rows.push(navigation);
      }
    }
    rows.push([...(step !== 'name' ? [action('Назад', 'back')] : []), action('Отмена', 'cancel')]);
  }
  // applyFacultyCommand replaces settings, so acquire the current outbox after applying it.
  const outbox = state.settings!.notificationDeliveries ||= [];
  outbox.push(createNotificationDelivery({ dedupeKey: key, category: 'faculty_registration', chatId: telegramId,
    text: errorText + prompt, replyMarkup: { inline_keyboard: rows } }, now));
  return true;
}

/** Old async core handlers must not rewind onboarding or re-send its completed replies. */
export function preserveFacultyRegistrationOnStaleSave(current: SimulationState, incoming: SimulationState) {
  if (!current.settings?.facultyModule) return;
  incoming.settings ||= {};
  incoming.settings.facultyModule = structuredClone(current.settings.facultyModule);
  const replies = (current.settings.notificationDeliveries || []).filter(item => item.category === 'faculty_registration' || item.category === 'faculty_registration_decision');
  incoming.settings.notificationDeliveries = [
    ...(incoming.settings.notificationDeliveries || []).filter(item => item.category !== 'faculty_registration' && item.category !== 'faculty_registration_decision'),
    ...structuredClone(replies),
  ];
  const receipts = (current.settings.idempotencyRecords || []).filter(item => item.operation.startsWith('mf:'));
  incoming.settings.idempotencyRecords = [
    ...(incoming.settings.idempotencyRecords || []).filter(item => !item.operation.startsWith('mf:')),
    ...structuredClone(receipts),
  ];
}
