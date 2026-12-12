import crypto from 'node:crypto';
import type { SimulationState, Task } from './types.js';
import { findUserByTelegramIdentity } from './telegramIdentity.js';
import { StorageFormatError } from './facultyModule.js';
import { findIdempotencyRecord } from './idempotency.js';
import { applyFacultyTaskCommand, facultyTaskWorkflowView, validateFacultyTaskWorkflow, FacultyTaskCommandError, type FacultyTaskCommand } from './facultyTaskWorkflow.js';

export const FACULTY_TASK_BOT_CONTEXT_MS = 15 * 60_000;
export interface FacultyTaskBotContext {
  nonce: string; actorId: string; telegramId: string; actorRevision: number; accessVersion: number; taskId: string; expectedVersion: number;
  action: FacultyTaskCommand['type']; expectedSubmissionVersion?: number; expiresAt: string;
}
const deny = () => { throw new FacultyTaskCommandError(409, 'Кнопка устарела. Открой задачу заново.'); };

// Context belongs to the existing server-side chat session. Only the opaque
// nonce goes into callback_data; it is not a signed claim supplied by a client.
export function createFacultyTaskBotContext(state: SimulationState, telegramId: string | number, chatId: string | number,
  taskId: string, action: FacultyTaskCommand['type'], now = new Date()): FacultyTaskBotContext {
  const actor = findUserByTelegramIdentity(state, telegramId);
  if (!actor || String(chatId) !== String(telegramId) || !Number.isFinite(now.getTime())
    || !['start', 'submit', 'accept', 'return'].includes(action)) return deny();
  const review = action === 'accept' || action === 'return';
  const view = facultyTaskWorkflowView(state, actor.id, taskId, {}, review);
  const task = state.tasks.find(item => item.id === taskId)!;
  if (view.mode !== 'review' || ['completed', 'cancelled'].includes(task.status)
    || view.phase !== (review ? 'review' : action === 'start' ? 'new' : 'in_progress')) return deny();
  return { nonce: crypto.randomBytes(16).toString('hex'), actorId: actor.id, telegramId: String(telegramId), taskId,
    actorRevision: actor.telegramInviteVersion || 0, accessVersion: state.settings.facultyModule?.accessByUser[actor.id]?.version || 0,
    action, expectedVersion: view.taskVersion,
    ...(review ? { expectedSubmissionVersion: view.submission!.version } : {}),
    expiresAt: new Date(now.getTime() + FACULTY_TASK_BOT_CONTEXT_MS).toISOString() };
}

export function applyFacultyTaskBotContext(state: SimulationState, context: FacultyTaskBotContext | undefined,
  telegramId: string | number, chatId: string | number, nonce: string, payload: Record<string, unknown> = {}, now = new Date()) {
  assertFacultyTaskBotContext(state, context, telegramId, chatId, nonce, now);
  const fields = context.action === 'submit' ? ['text', 'link'] : context.action === 'return' ? ['reason'] : [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key => !fields.includes(key))) return deny();
  const command = { type: context.action, taskId: context.taskId, expectedVersion: context.expectedVersion,
    ...(context.expectedSubmissionVersion !== undefined ? { expectedSubmissionVersion: context.expectedSubmissionVersion } : {}), ...payload } as FacultyTaskCommand;
  return applyFacultyTaskCommand(state, context.actorId, `mfbot:${context.nonce}`, command, now);
}

export function assertFacultyTaskBotContext(state: SimulationState, context: FacultyTaskBotContext | undefined,
  telegramId: string | number, chatId: string | number, nonce: string, now = new Date()): asserts context is FacultyTaskBotContext {
  const actor = findUserByTelegramIdentity(state, telegramId);
  if (!context || !actor || actor.id !== context.actorId || String(telegramId) !== context.telegramId
    || (actor.telegramInviteVersion || 0) !== context.actorRevision
    || (state.settings.facultyModule?.accessByUser[actor.id]?.version || 0) !== context.accessVersion
    || String(chatId) !== context.telegramId || !/^[a-f0-9]{32}$/.test(nonce) || nonce !== context.nonce
    || !Number.isFinite(now.getTime()) || !Number.isFinite(Date.parse(context.expiresAt))
    || Date.parse(context.expiresAt) <= now.getTime()
    || Date.parse(context.expiresAt) > now.getTime() + FACULTY_TASK_BOT_CONTEXT_MS) return deny();
}

export function ownFacultyTaskBotDraft(state: SimulationState, telegramId: string | number, chatId: string | number, taskId: string) {
  const actor = findUserByTelegramIdentity(state, telegramId);
  if (!actor || String(chatId) !== String(telegramId)) return deny();
  const task = state.tasks.find(item => item.id === taskId);
  const draft = task?.facultyWorkflow?.drafts?.[actor.id];
  facultyTaskWorkflowView(state, actor.id, taskId, {}, draft?.context.action === 'return');
  return draft ? structuredClone(draft) : undefined;
}

export function beginFacultyTaskBotDraft(state: SimulationState, telegramId: string | number, chatId: string | number,
  taskId: string, action: 'submit' | 'return', now = new Date()) {
  const context = createFacultyTaskBotContext(state, telegramId, chatId, taskId, action, now);
  const task = state.tasks.find(item => item.id === taskId)!;
  const updated = structuredClone(task);
  const drafts = updated.facultyWorkflow!.drafts ||= {};
  const old = drafts[context.actorId];
  if (!old && Object.keys(drafts).length >= 50) throw new FacultyTaskCommandError(429, 'Достигнут лимит черновиков задачи.');
  if (old && old.version >= Number.MAX_SAFE_INTEGER) return deny();
  const draft: NonNullable<NonNullable<Task['facultyWorkflow']>['drafts']>[string] = { version: (old?.version || 0) + 1, context, updatedAt: now.toISOString(),
    ...(old?.context.action === action ? Object.fromEntries(['text', 'link', 'reason'].filter(key => old[key as 'text'] !== undefined).map(key => [key, old[key as 'text']])) : {}) };
  drafts[context.actorId] = draft;
  validateFacultyTaskWorkflow(updated);
  Object.assign(task, updated);
  return structuredClone(draft);
}

export function saveFacultyTaskBotDraft(state: SimulationState, context: FacultyTaskBotContext, telegramId: string | number,
  chatId: string | number, expectedDraftVersion: number, payload: Record<string, unknown>, now = new Date()) {
  assertFacultyTaskBotContext(state, context, telegramId, chatId, context.nonce, now);
  const fresh = createFacultyTaskBotContext(state, telegramId, chatId, context.taskId, context.action, now);
  if (fresh.expectedVersion !== context.expectedVersion || fresh.expectedSubmissionVersion !== context.expectedSubmissionVersion) return deny();
  const task = state.tasks.find(item => item.id === context.taskId)!;
  const updated = structuredClone(task);
  const draft = updated.facultyWorkflow!.drafts?.[context.actorId];
  const fields = context.action === 'submit' ? ['text', 'link'] : context.action === 'return' ? ['reason'] : [];
  if (!draft || draft.context.nonce !== context.nonce || draft.version !== expectedDraftVersion || draft.version >= Number.MAX_SAFE_INTEGER
    || !payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key => !fields.includes(key))) return deny();
  for (const key of fields) if (Object.hasOwn(payload, key)) {
    if (key !== 'link' && (typeof payload[key] !== 'string' || !(payload[key] as string).trim())) throw new FacultyTaskCommandError(400, 'Напиши непустой текст черновика.');
    if (payload[key] === undefined || payload[key] === '') delete draft[key as 'text'];
    else draft[key as 'text'] = typeof payload[key] === 'string' ? (payload[key] as string).trim() : payload[key] as string;
  }
  draft.version++; draft.updatedAt = now.toISOString();
  try { validateFacultyTaskWorkflow(updated); }
  catch (error) { if (error instanceof StorageFormatError) throw new FacultyTaskCommandError(400, 'Проверь текст и ссылку черновика.'); throw error; }
  Object.assign(task, updated);
  return structuredClone(draft);
}

export function cancelFacultyTaskBotDraft(state: SimulationState, telegramId: string | number, chatId: string | number,
  taskId: string, nonce: string, expectedDraftVersion: number) {
  const draft = ownFacultyTaskBotDraft(state, telegramId, chatId, taskId);
  if (!draft || draft.context.nonce !== nonce || draft.version !== expectedDraftVersion) return deny();
  delete state.tasks.find(item => item.id === taskId)!.facultyWorkflow!.drafts![draft.context.actorId];
}

export function commitFacultyTaskBotDraft(state: SimulationState, context: FacultyTaskBotContext, telegramId: string | number,
  chatId: string | number, expectedDraftVersion: number, now = new Date()) {
  assertFacultyTaskBotContext(state, context, telegramId, chatId, context.nonce, now);
  if (context.action !== 'submit' && context.action !== 'return') return deny();
  facultyTaskWorkflowView(state, context.actorId, context.taskId, {}, context.action === 'return');
  const draft = state.tasks.find(task => task.id === context.taskId)!.facultyWorkflow?.drafts?.[context.actorId];
  if (!draft) {
    const receipt = findIdempotencyRecord(state, context.actorId, `mfbot:${context.nonce}`);
    const result = receipt?.responseBody as { taskId?: string; version?: number; phase?: 'review' | 'in_progress'; notificationQueued?: boolean } | undefined;
    if (receipt?.status !== 'completed' || receipt.operation !== `mf:task:${context.action}` || result?.taskId !== context.taskId
      || result.version !== context.expectedVersion + 1 || result.phase !== (context.action === 'submit' ? 'review' : 'in_progress')) return deny();
    return { result: { taskId: result.taskId, version: result.version, phase: result.phase, notificationQueued: result.notificationQueued }, replayed: true };
  }
  if (!draft || draft.context.nonce !== context.nonce || draft.version !== expectedDraftVersion) return deny();
  const payload = context.action === 'submit' ? { text: draft.text, ...(draft.link ? { link: draft.link } : {}) } : { reason: draft.reason };
  return applyFacultyTaskBotContext(state, context, telegramId, chatId, context.nonce, payload, now);
}
