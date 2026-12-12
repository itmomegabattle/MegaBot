import crypto from 'node:crypto';
import { FACULTY_STORAGE_LIMITS, validateFacultyModule } from './facultyModule.js';
import { completeIdempotency, idempotencyBodyHash, reserveIdempotency } from './idempotency.js';
import { isUserActive } from './userLifecycle.js';
import { createNotificationDelivery } from './notificationDelivery.js';
import type { FacultyApplication, FacultyModule, FacultyRole, SimulationState, User } from './types.js';

export type FacultyActor = { kind: 'member'; userId: string } | { kind: 'telegram'; telegramId: string };
export const FACULTY_DECISION_REPLY_LIMIT = 2000;
export type FacultyCommand =
  | { type: 'catalog.initialize' }
  | { type: 'profile.update'; expectedRealName: string; realName: string }
  | { type: 'access-change.create'; facultyId: string; primaryRoleId: string }
  | { type: 'access-change.cancel'; requestId: string; expectedVersion: number }
  | { type: 'access-change.decision'; requestId: string; expectedVersion: number; decision: 'approve' | 'reject'; roleIds?: string[]; reason?: string }
  | { type: 'role.create'; label: string }
  | { type: 'role.update'; roleId: string; expectedVersion: number; label?: string; active?: boolean }
  | { type: 'membership.update'; userId: string; expectedVersion: number; facultyId: string; roleIds: string[]; primaryRoleId: string }
  | { type: 'application.start'; username?: string; expectedVersion?: number }
  | { type: 'application.edit'; expectedVersion: number; field: 'realName' | 'facultyId' | 'primaryRoleId'; value: string }
  | { type: 'application.submit'; expectedVersion: number }
  | { type: 'application.back'; expectedVersion: number }
  | { type: 'application.cancel'; expectedVersion: number }
  | { type: 'application.decision'; applicationId: string; expectedVersion: number; decision: 'approve' | 'reject'; additionalRoleIds?: string[]; reason?: string };

export type FacultyCommandResult = {
  applicationId?: string;
  version?: number;
  status?: FacultyApplication['status'];
  step?: FacultyApplication['step'];
  userId?: string;
  roleId?: string;
  catalogCount?: number;
  requestId?: string;
};

export class FacultyCommandError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'FacultyCommandError';
  }
}

function requireCommand(condition: unknown, status: number, message: string): asserts condition {
  if (!condition) throw new FacultyCommandError(status, message);
}

const fields: Record<FacultyCommand['type'], string[]> = {
  'catalog.initialize': [],
  'profile.update': ['expectedRealName', 'realName'],
  'access-change.create': ['facultyId', 'primaryRoleId'],
  'access-change.cancel': ['requestId', 'expectedVersion'],
  'access-change.decision': ['requestId', 'expectedVersion', 'decision', 'roleIds', 'reason'],
  'role.create': ['label'],
  'role.update': ['roleId', 'expectedVersion', 'label', 'active'],
  'membership.update': ['userId', 'expectedVersion', 'facultyId', 'roleIds', 'primaryRoleId'],
  'application.start': ['username', 'expectedVersion'],
  'application.edit': ['expectedVersion', 'field', 'value'],
  'application.submit': ['expectedVersion'],
  'application.back': ['expectedVersion'],
  'application.cancel': ['expectedVersion'],
  'application.decision': ['applicationId', 'expectedVersion', 'decision', 'additionalRoleIds', 'reason'],
};
const labelKey = (value: string) => value.toLocaleLowerCase('ru-RU');
function label(value: unknown) {
  requireCommand(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 100
    && !/[\u0000-\u001f\u007f]/.test(value), 400, 'Укажи название роли длиной до 100 символов.');
  return value.trim();
}
function username(value: unknown) {
  if (value === undefined) return undefined;
  requireCommand(typeof value === 'string' && /^@?[a-zA-Z0-9_]{1,32}$/.test(value), 400, 'Некорректное имя пользователя Telegram.');
  return `@${value.replace(/^@/, '')}`;
}
function participantName(value: unknown) {
  requireCommand(typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value), 400, 'Укажи фамилию, имя и отчество, если оно есть.');
  const name = value.trim().replace(/\s+/g, ' ');
  requireCommand(name.length <= 200 && name.split(' ').length >= 2 && name.split(' ').every(part => /\p{L}/u.test(part))
    && /^[\p{L}\p{M}.'’ -]+$/u.test(name), 400, 'Укажи фамилию, имя и отчество, если оно есть.');
  return name;
}
function expectVersion(actual: number, expected: unknown) {
  requireCommand(Number.isSafeInteger(expected) && expected === actual, 409, 'Данные изменились. Обнови их и повтори действие.');
}
function activeFaculty(state: SimulationState, facultyId?: string) {
  requireCommand(facultyId && facultyId !== 'all' && state.faculties?.some((faculty) => faculty.id === facultyId), 409, 'Выбери действующий факультет.');
}
function activeRole(module: FacultyModule, roleId?: string): FacultyRole {
  const role = module.roleCatalog.find((item) => item.id === roleId && item.active);
  requireCommand(role, 409, 'Роль больше недоступна. Выбери другую роль.');
  return role;
}
function accessHash(user: User, module: FacultyModule) {
  return idempotencyBodyHash({ telegramId: user.telegramId || '', role: user.role, facultyId: user.facultyId || '', competencies: user.competencies || [], primaryCompetency: user.primaryCompetency || '', access: module.accessByUser[user.id] || null });
}
function updateMembership(state: SimulationState, module: FacultyModule, user: User, facultyId: string, roleIds: string[], primaryRoleId: string, actorId: string, at: string) {
  const access = module.accessByUser[user.id];
  requireCommand(isUserActive(user) && user.registered && ['faculty_helper', 'faculty_responsible'].includes(user.role)
    && (!access || access.status === 'approved'), 409, 'Допуск отозван или участник неактивен.');
  requireCommand(!access || (access.version < Number.MAX_SAFE_INTEGER && at >= access.decidedAt), 409, 'Версия или время допуска требуют проверки администратора.');
  activeFaculty(state, facultyId);
  requireCommand(Array.isArray(roleIds) && roleIds.length > 0 && roleIds.length <= FACULTY_STORAGE_LIMITS.roles
    && roleIds.every(id => typeof id === 'string') && new Set(roleIds).size === roleIds.length && roleIds.includes(primaryRoleId), 400, 'Выбери роли и основную роль участника.');
  const oldRoleIds = access?.roleIds || module.roleCatalog.filter(role => user.competencies?.includes(role.label)).map(role => role.id);
  const roles = roleIds.map(id => {
    const role = module.roleCatalog.find(item => item.id === id);
    requireCommand(role && (role.active || oldRoleIds.includes(id)), 409, 'Новое назначение архивной или неизвестной роли недоступно.');
    return role;
  });
  const primary = roles.find(role => role.id === primaryRoleId)!;
  requireCommand(primary.active || primary.id === access?.primaryRoleId, 409, 'Выбери действующую основную роль.');
  requireCommand(access || Object.keys(module.accessByUser).length < FACULTY_STORAGE_LIMITS.access, 429, 'Достигнут лимит участников.');
  module.accessByUser[user.id] = { userId: user.id, facultyId, roleIds: [...roleIds], primaryRoleId, status: 'approved',
    source: access?.source || 'admin', version: (access?.version || 0) + 1, decidedBy: actorId, decidedAt: at };
  user.facultyId = facultyId; user.competencies = roles.map(role => role.label); user.primaryCompetency = primary.label;
  return module.accessByUser[user.id];
}
function applicationResult(application: FacultyApplication): FacultyCommandResult {
  return { applicationId: application.id, version: application.version, status: application.status, step: application.step };
}
function history(application: FacultyApplication, action: FacultyApplication['history'][number]['action'], actorId: string, at: string, reason?: string) {
  requireCommand(application.history.length < FACULTY_STORAGE_LIMITS.history, 429, 'Достигнут лимит изменений анкеты. Обратись к администратору.');
  requireCommand(at >= application.updatedAt, 409, 'Время сервера изменилось. Повтори действие позже.');
  application.version++;
  application.updatedAt = at;
  application.history.push({ action, actorId, at, version: application.version, ...(reason ? { reason } : {}) });
}
function assertUnboundIdentity(state: SimulationState, telegramId: string, applicantUsername?: string) {
  requireCommand(!state.users.some((user) => user.telegramId === telegramId), 409, 'Этот Telegram-аккаунт уже связан с участником. Обратись к администратору.');
  // A public application never claims an invited/core account by a reusable username.
  requireCommand(!applicantUsername || !state.users.some((user) => labelKey(user.username) === labelKey(applicantUsername)),
    409, 'Для этого имени Telegram требуется подтверждение администратора.');
}

/** Synchronous domain transaction. Persist the resulting state once, before any network work.
 * Rejected commands do not alter the caller's state, including idempotency records.
 */
export function applyFacultyCommand(
  state: SimulationState,
  actor: FacultyActor,
  key: string,
  command: FacultyCommand,
  now = new Date(),
): { result: FacultyCommandResult; replayed: boolean } {
  requireCommand(typeof key === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(key), 400, 'Нужен корректный ключ повторного запроса.');
  requireCommand(command && Object.hasOwn(fields, command.type)
    && Object.keys(command).every((field) => field === 'type' || fields[command.type].includes(field)), 400, 'Неизвестная команда или поле.');
  const applicantCommand = command.type.startsWith('application.') && command.type !== 'application.decision';
  requireCommand(actor && (actor.kind === 'telegram' || actor.kind === 'member'), 403, 'Недостаточно прав.');
  let actorId: string;
  if (applicantCommand) {
    requireCommand(actor.kind === 'telegram' && typeof actor.telegramId === 'string' && /^[1-9]\d*$/.test(actor.telegramId)
      && Number.isSafeInteger(Number(actor.telegramId)), 403, 'Подтверди Telegram-аккаунт.');
    actorId = `telegram:${actor.telegramId}`;
  } else if (command.type === 'profile.update' || command.type === 'access-change.create' || command.type === 'access-change.cancel') {
    requireCommand(actor.kind === 'member', 403, 'Подтверди вход участника.');
    const user = state.users.find(item => item.id === actor.userId);
    const access = state.settings?.facultyModule?.accessByUser[actor.userId];
    requireCommand(user && user.registered && isUserActive(user)
      && ['faculty_helper', 'faculty_responsible'].includes(user.role) && (!access || access.status === 'approved'), 403, 'Нет доступа к профилю участника.');
    actorId = actor.userId;
  } else {
    requireCommand(actor.kind === 'member' && state.users.some((user) => user.id === actor.userId
      && user.role === 'admin' && user.registered && isUserActive(user)), 403, 'Это действие доступно только администратору.');
    actorId = actor.userId;
  }
  const draft = structuredClone(state);
  draft.settings ||= {};
  draft.settings.facultyModule = validateFacultyModule(draft.settings.facultyModule);
  const reservation = reserveIdempotency(draft, { actorId, key, operation: `mf:${command.type}`, bodyHash: idempotencyBodyHash(command) }, now);
  requireCommand(reservation.kind !== 'conflict', 409, 'Ключ уже использован для другого действия.');
  requireCommand(reservation.kind !== 'processing', 409, 'Предыдущее действие ещё не завершено.');
  requireCommand(reservation.kind !== 'full', 429, 'Достигнут лимит запросов. Обратись к администратору.');
  if (reservation.kind === 'replay') return { result: structuredClone(reservation.record.responseBody) as FacultyCommandResult, replayed: true };
  const at = now.toISOString();
  let result: FacultyCommandResult;
  if (command.type === 'profile.update') {
    const user = draft.users.find(item => item.id === actorId)!;
    requireCommand(typeof command.expectedRealName === 'string' && command.expectedRealName === user.realName, 409, 'Профиль изменился. Обнови данные перед сохранением.');
    user.realName = participantName(command.realName);
    result = { userId: user.id };
  } else if (command.type === 'catalog.initialize') {
    if (!draft.settings.facultyModule) {
      const labels = (draft.facultyCompetencies || []).map((value) => {
        const normalized = label(value);
        requireCommand(normalized === value, 409, 'Прежний каталог требует проверки названий без автоматического исправления.');
        return value;
      });
      requireCommand(new Set(labels.map(labelKey)).size === labels.length, 409, 'В прежнем каталоге есть неоднозначные названия. Требуется проверка администратора.');
      requireCommand(labels.length <= FACULTY_STORAGE_LIMITS.roles, 429, 'Достигнут лимит ролей.');
      draft.settings.facultyModule = { version: 1, roleCatalog: labels.map((value) => ({ id: `fr_${crypto.randomUUID()}`, label: value, active: true, version: 1 })), applications: [], accessByUser: {} };
    }
    result = { catalogCount: draft.settings.facultyModule.roleCatalog.length };
  } else {
    const module = draft.settings.facultyModule;
    requireCommand(module, 409, 'Регистрация ещё не включена администратором.');
    if (command.type === 'access-change.create' || command.type === 'access-change.cancel') {
      requireCommand(actor.kind === 'member', 403, 'Подтверди вход участника.');
      const user = draft.users.find(item => item.id === actorId)!;
      if (command.type === 'access-change.create') {
        activeFaculty(draft, command.facultyId);
        const role = activeRole(module, command.primaryRoleId);
        requireCommand(user.facultyId !== command.facultyId || user.primaryCompetency !== role.label, 409, 'Эти факультет и основная роль уже действуют.');
        requireCommand(!(module.accessChanges || []).some(item => item.userId === actorId && item.status === 'pending'), 409, 'Предыдущий запрос ещё рассматривается.');
        requireCommand((module.accessChanges || []).length < FACULTY_STORAGE_LIMITS.accessChanges, 429, 'Лимит запросов достигнут. Обратись к администратору.');
        const baseAccessHash = accessHash(user, module);
        const request = { id: `fc_${crypto.randomUUID()}`, userId: actorId, facultyId: command.facultyId, primaryRoleId: role.id,
          baseAccessHash, status: 'pending' as const, version: 1, createdAt: at, updatedAt: at };
        (module.accessChanges ||= []).push(request);
        result = { requestId: request.id, version: request.version };
      } else {
        const request = module.accessChanges?.find(item => item.id === command.requestId && item.userId === actorId);
        requireCommand(request, 404, 'Запрос не найден.');
        expectVersion(request.version, command.expectedVersion);
        requireCommand(request.status === 'pending' && at >= request.updatedAt, 409, 'Запрос уже завершён или время сервера изменилось.');
        request.status = 'cancelled'; request.version++; request.updatedAt = at;
        result = { requestId: request.id, version: request.version };
      }
    } else if (command.type === 'access-change.decision') {
      const request = module.accessChanges?.find(item => item.id === command.requestId);
      requireCommand(request, 404, 'Запрос не найден.');
      expectVersion(request.version, command.expectedVersion);
      requireCommand(request.status === 'pending' && at >= request.updatedAt, 409, 'Запрос уже завершён или время сервера изменилось.');
      requireCommand(command.decision === 'approve' || command.decision === 'reject', 400, 'Выбери решение по запросу.');
      requireCommand(command.reason === undefined || (typeof command.reason === 'string' && command.reason.trim().length > 0 && command.reason.trim().length <= 1000
        && !/[\u0000-\u001f\u007f]/.test(command.reason)), 400, 'Укажи причину длиной до 1000 символов.');
      const reason = command.reason?.trim();
      const user = draft.users.find(item => item.id === request.userId);
      requireCommand(user && typeof user.telegramId === 'string' && /^[1-9]\d*$/.test(user.telegramId) && Number.isSafeInteger(Number(user.telegramId)), 409, 'Telegram-привязка участника требует проверки.');
      if (command.decision === 'approve') {
        requireCommand(accessHash(user, module) === request.baseAccessHash, 409, 'Доступ участника изменился. Нужен новый запрос.');
        activeRole(module, request.primaryRoleId);
        const access = updateMembership(draft, module, user, request.facultyId, command.roleIds!, request.primaryRoleId, actorId, at);
        request.decision = { actorId, at, roleIds: [...access.roleIds], ...(reason ? { reason } : {}) };
      } else {
        requireCommand(reason && command.roleIds === undefined, 400, 'Для отказа нужна причина без изменения ролей.');
        request.decision = { actorId, at, reason };
      }
      request.status = command.decision === 'approve' ? 'approved' : 'rejected';
      request.version++; request.updatedAt = at;
      const deliveries = draft.settings.notificationDeliveries ||= [];
      requireCommand(deliveries.filter(item => item.category === 'faculty_registration_decision').length < FACULTY_DECISION_REPLY_LIMIT, 429, 'Очередь уведомлений о решениях заполнена.');
      deliveries.push(createNotificationDelivery({ dedupeKey: `faculty-access-change:${request.id}:${request.version}`, category: 'faculty_registration_decision',
        chatId: user.telegramId, recipientId: user.id, text: command.decision === 'approve'
          ? 'Запрос на смену факультета или роли одобрен. Открой приложение заново, чтобы проверить доступ и задачи.'
          : `Запрос на смену факультета или роли отклонён.\n${reason}\nДействующий доступ не изменён.` }, now));
      result = { requestId: request.id, userId: user.id, version: request.version, status: request.status };
    } else if (command.type === 'role.create' || command.type === 'role.update') {
      const previous = command.type === 'role.update' ? module.roleCatalog.find((role) => role.id === command.roleId) : undefined;
      if (command.type === 'role.update') {
        requireCommand(previous, 404, 'Роль не найдена.');
        expectVersion(previous.version, command.expectedVersion);
        requireCommand(command.label !== undefined || command.active !== undefined, 400, 'Выбери изменение роли.');
        requireCommand(command.active === undefined || typeof command.active === 'boolean', 400, 'Некорректное состояние роли.');
      }
      const nextLabel = command.type === 'role.create' || command.label !== undefined ? label(command.label) : previous!.label;
      requireCommand(!module.roleCatalog.some((role) => role.id !== previous?.id && labelKey(role.label) === labelKey(nextLabel)), 409, 'Роль с таким названием уже существует, в том числе в архиве.');
      if (!previous || nextLabel !== previous.label) {
        const legacyCollision = draft.users.some((user) => (user.role === 'faculty_helper' || user.role === 'faculty_responsible')
          && [...(user.competencies || []), user.primaryCompetency || ''].some((value) => value !== previous?.label && labelKey(value) === labelKey(nextLabel)));
        requireCommand(!legacyCollision, 409, 'Название совпадает с прежней ролью участника. Требуется проверка соответствий администратором.');
      }
      if (previous) {
        const previousLabel = previous.label;
        previous.label = nextLabel;
        if (command.type === 'role.update' && command.active !== undefined) previous.active = command.active;
        previous.version++;
        // Preserve legacy extra/archived memberships; rename exact faculty labels only.
        if (previousLabel !== nextLabel) {
          for (const user of draft.users) {
            if (user.role !== 'faculty_helper' && user.role !== 'faculty_responsible') continue;
            if (user.competencies) user.competencies = user.competencies.map((value) => value === previousLabel ? nextLabel : value);
            if (user.primaryCompetency === previousLabel) user.primaryCompetency = nextLabel;
          }
        }
        result = { roleId: previous.id, version: previous.version };
      } else {
        requireCommand(module.roleCatalog.length < FACULTY_STORAGE_LIMITS.roles, 429, 'Достигнут лимит ролей.');
        const role = { id: `fr_${crypto.randomUUID()}`, label: nextLabel, active: true, version: 1 };
        module.roleCatalog.push(role);
        result = { roleId: role.id, version: role.version };
      }
      draft.facultyCompetencies = module.roleCatalog.filter((role) => role.active).map((role) => role.label);
    } else if (command.type === 'membership.update') {
      const user = draft.users.find(item => item.id === command.userId);
      const access = module.accessByUser[command.userId];
      requireCommand(user && access && ['faculty_helper', 'faculty_responsible'].includes(user.role), 404, 'Факультетский допуск не найден.');
      expectVersion(access.version, command.expectedVersion);
      const updated = updateMembership(draft, module, user, command.facultyId, command.roleIds, command.primaryRoleId, actorId, at);
      result = { userId: user.id, version: updated.version };
    } else if (actor.kind === 'telegram') {
      let application = module.applications.find((item) => item.telegramId === actor.telegramId);
      if (command.type === 'application.start') {
        const applicantUsername = username(command.username);
        assertUnboundIdentity(draft, actor.telegramId, applicantUsername || application?.username);
        if (application && (application.status === 'pending' || (application.status === 'draft' && application.expiresAt > at))) {
          result = applicationResult(application);
        } else if (application) {
          expectVersion(application.version, command.expectedVersion);
          history(application, 'start', actorId, at);
          application.status = 'draft';
          application.step = 'name';
          application.username = applicantUsername;
          application.expiresAt = new Date(now.getTime() + 7 * 86400000).toISOString();
          delete application.realName;
          delete application.facultyId;
          delete application.primaryRoleId;
          delete application.decision;
          result = applicationResult(application);
        } else {
          requireCommand(command.expectedVersion === undefined || command.expectedVersion === 0, 409, 'Анкета не найдена. Начни регистрацию заново.');
          requireCommand(module.applications.length < FACULTY_STORAGE_LIMITS.applications, 429, 'Достигнут лимит анкет. Обратись к администратору.');
          application = { id: `fa_${crypto.randomUUID()}`, telegramId: actor.telegramId, ...(applicantUsername ? { username: applicantUsername } : {}), status: 'draft', step: 'name', version: 1,
            createdAt: at, updatedAt: at, expiresAt: new Date(now.getTime() + 7 * 86400000).toISOString(), history: [{ action: 'start', actorId, at, version: 1 }] };
          module.applications.push(application);
          result = applicationResult(application);
        }
      } else {
        requireCommand(application, 404, 'Анкета не найдена. Начни регистрацию.');
        requireCommand(command.type !== 'application.decision' && 'expectedVersion' in command, 400, 'Неизвестная команда.');
        expectVersion(application.version, command.expectedVersion);
        requireCommand(application.status === 'draft' || (command.type === 'application.cancel' && application.status === 'pending'), 409, 'Анкета уже отправлена или обработана.');
        if (command.type === 'application.cancel') {
          history(application, 'cancel', actorId, at);
          application.status = 'cancelled';
        } else {
          requireCommand(application.expiresAt > at, 409, 'Срок черновика истёк. Начни регистрацию заново.');
          assertUnboundIdentity(draft, actor.telegramId, application.username);
          if (command.type === 'application.back') {
            const previous = { name: 'name', faculty: 'name', role: 'faculty', confirm: 'role' } as const;
            application.step = previous[application.step];
            history(application, 'edit', actorId, at);
          } else if (command.type === 'application.edit') {
            requireCommand(typeof command.value === 'string', 400, 'Укажи значение поля.');
            if (command.field === 'realName') {
              const name = participantName(command.value);
              application.realName = name;
              delete application.facultyId;
              delete application.primaryRoleId;
              application.step = 'faculty';
            } else if (command.field === 'facultyId') {
              requireCommand(application.realName, 409, 'Сначала укажи ФИО.');
              activeFaculty(draft, command.value);
              application.facultyId = command.value;
              delete application.primaryRoleId;
              application.step = 'role';
            } else {
              requireCommand(command.field === 'primaryRoleId', 400, 'Это поле нельзя менять.');
              activeFaculty(draft, application.facultyId);
              activeRole(module, command.value);
              application.primaryRoleId = command.value;
              application.step = 'confirm';
            }
            history(application, 'edit', actorId, at);
          } else {
            requireCommand(command.type === 'application.submit' && application.step === 'confirm' && application.realName, 409, 'Сначала заполни анкету.');
            activeFaculty(draft, application.facultyId);
            activeRole(module, application.primaryRoleId);
            history(application, 'submit', actorId, at);
            application.status = 'pending';
          }
        }
        result = applicationResult(application);
      }
    } else {
      requireCommand(command.type === 'application.decision', 403, 'Недостаточно прав.');
      const application = module.applications.find((item) => item.id === command.applicationId);
      requireCommand(application, 404, 'Анкета не найдена.');
      expectVersion(application.version, command.expectedVersion);
      requireCommand(application.status === 'pending', 409, 'Анкета уже обработана или отменена.');
      requireCommand(command.decision === 'approve' || command.decision === 'reject', 400, 'Выбери решение по анкете.');
      requireCommand(command.reason === undefined || (typeof command.reason === 'string' && command.reason.trim().length <= 1000), 400, 'Причина должна быть не длиннее 1000 символов.');
      const reason = command.reason?.trim() || undefined;
      if (command.decision === 'reject') {
        requireCommand(reason && command.additionalRoleIds === undefined, 400, 'Укажи причину отказа.');
        history(application, 'reject', actorId, at, reason);
        application.status = 'rejected';
        application.decision = { actorId, at, reason };
        result = applicationResult(application);
      } else {
        activeFaculty(draft, application.facultyId);
        activeRole(module, application.primaryRoleId);
        requireCommand(command.additionalRoleIds === undefined || (Array.isArray(command.additionalRoleIds) && command.additionalRoleIds.every((value) => typeof value === 'string')), 400, 'Проверь выбранные роли.');
        const roleIds = [...new Set([application.primaryRoleId!, ...(command.additionalRoleIds || [])])];
        const roles = roleIds.map((id) => activeRole(module, id));
        assertUnboundIdentity(draft, application.telegramId, application.username);
        requireCommand(Object.keys(module.accessByUser).length < FACULTY_STORAGE_LIMITS.access, 429, 'Достигнут лимит участников.');
        const userId = `u_${crypto.randomUUID()}`;
        draft.users.push({ id: userId, telegramId: application.telegramId, username: application.username || '', realName: application.realName!, avatarSeed: userId,
          role: 'faculty_helper', registered: true, active: true, facultyId: application.facultyId, competencies: roles.map((role) => role.label), primaryCompetency: roles[0].label, joinedAt: at, lastSeenAt: at });
        module.accessByUser[userId] = { userId, facultyId: application.facultyId!, roleIds, primaryRoleId: application.primaryRoleId!, status: 'approved', source: 'admin', version: 1, decidedBy: actorId, decidedAt: at };
        history(application, 'approve', actorId, at, reason);
        application.status = 'approved';
        application.decision = { actorId, at, userId, ...(reason ? { reason } : {}) };
        result = { ...applicationResult(application), userId };
      }
    }
  }
  if (command.type === 'application.decision') {
    const application = draft.settings.facultyModule!.applications.find(item => item.id === command.applicationId)!;
    const deliveries = draft.settings.notificationDeliveries ||= [];
    requireCommand(deliveries.filter(item => item.category === 'faculty_registration_decision').length < FACULTY_DECISION_REPLY_LIMIT, 429, 'Очередь уведомлений о решениях заполнена. Обратись к администратору сервиса.');
    deliveries.push(createNotificationDelivery({
      dedupeKey: `faculty-decision:${application.id}:${application.version}`, category: 'faculty_registration_decision',
      chatId: application.telegramId, recipientId: result.userId,
      text: command.decision === 'approve' ? 'Заявка одобрена. Напиши /start — бот покажет твои задачи.'
        : `Заявка не одобрена.\n${application.decision!.reason}\n\nЧтобы заполнить новую анкету, напиши /start.`,
      replyMarkup: command.decision === 'approve' ? { keyboard: [[{ text: 'Мои задачи' }, { text: 'Помощь' }]], resize_keyboard: true }
        : { remove_keyboard: true },
    }, now));
  }
  validateFacultyModule(draft.settings.facultyModule);
  requireCommand(completeIdempotency(draft, actorId, key, 200, result, now), 409, 'Не удалось подтвердить результат команды.');
  Object.assign(state, draft);
  return { result: structuredClone(result), replayed: false };
}
