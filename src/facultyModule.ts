import type { FacultyModule, SimulationState } from './types.js';

// Do not fall back to an older writer when a complete record uses a newer format.
export class StorageFormatError extends Error {
  constructor(message = 'Invalid or unsupported faculty data format') {
    super(message);
    this.name = 'StorageFormatError';
  }
}

export const FACULTY_STORAGE_LIMITS = { roles: 256, applications: 5000, access: 10000, accessChanges: 5000, taskBatches: 500, history: 100, bytes: 8 * 1024 * 1024 } as const;

function requireValue(condition: unknown): asserts condition {
  if (!condition) throw new StorageFormatError();
}

function record(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  requireValue(value && typeof value === 'object' && !Array.isArray(value));
  const result = value as Record<string, unknown>;
  requireValue(required.every((key) => Object.hasOwn(result, key)));
  requireValue(Object.keys(result).every((key) => required.includes(key) || optional.includes(key)));
  return result;
}

const text = (value: unknown, maximum: number): value is string => (
  typeof value === 'string' && value.length > 0 && value.length <= maximum && value.trim() === value
);
const id = (value: unknown): value is string => text(value, 128)
  && /^[\p{L}\p{N}_.:-]+$/u.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const revision = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const instant = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

// Validation is strict and lossless: invalid/new fields stop writes, never get silently dropped.
// No migration or approval is inferred here; enabling the module is an explicit later command.
export function validateFacultyModule(value: unknown): FacultyModule | undefined {
  if (value === undefined) return undefined;
  const module = record(value, ['version', 'roleCatalog', 'applications', 'accessByUser'], ['accessChanges', 'taskBatches']);
  requireValue(module.version === 1);
  requireValue(Buffer.byteLength(JSON.stringify(value), 'utf8') <= FACULTY_STORAGE_LIMITS.bytes);
  requireValue(Array.isArray(module.roleCatalog) && module.roleCatalog.length <= FACULTY_STORAGE_LIMITS.roles);
  const roleIds = new Set<string>();
  const labels = new Set<string>();
  for (const value of module.roleCatalog) {
    const role = record(value, ['id', 'label', 'active', 'version']);
    requireValue(id(role.id) && !roleIds.has(role.id));
    requireValue(text(role.label, 100) && !labels.has(role.label.toLocaleLowerCase('ru-RU')));
    requireValue(typeof role.active === 'boolean' && revision(role.version));
    roleIds.add(role.id);
    labels.add(role.label.toLocaleLowerCase('ru-RU'));
  }
  requireValue(Array.isArray(module.applications) && module.applications.length <= FACULTY_STORAGE_LIMITS.applications);
  const applicationIds = new Set<string>();
  const telegramIds = new Set<string>();
  for (const value of module.applications) {
    const application = record(value,
      ['id', 'telegramId', 'status', 'step', 'version', 'createdAt', 'updatedAt', 'expiresAt', 'history'],
      ['username', 'realName', 'facultyId', 'primaryRoleId', 'decision']);
    requireValue(id(application.id) && !applicationIds.has(application.id));
    requireValue(typeof application.telegramId === 'string' && /^[1-9]\d*$/.test(application.telegramId)
      && Number.isSafeInteger(Number(application.telegramId)) && !telegramIds.has(application.telegramId));
    applicationIds.add(application.id);
    telegramIds.add(application.telegramId);
    requireValue(['draft', 'pending', 'approved', 'rejected', 'cancelled'].includes(String(application.status)));
    requireValue(['name', 'faculty', 'role', 'confirm'].includes(String(application.step)) && revision(application.version));
    requireValue(instant(application.createdAt) && instant(application.updatedAt) && instant(application.expiresAt));
    requireValue(application.createdAt <= application.updatedAt && application.createdAt < application.expiresAt);
    requireValue(Array.isArray(application.history) && application.history.length > 0 && application.history.length <= FACULTY_STORAGE_LIMITS.history);
    let previousVersion = 0;
    let previousTime = application.createdAt;
    for (const item of application.history) {
      const event = record(item, ['action', 'actorId', 'at', 'version'], ['reason']);
      requireValue(['start', 'edit', 'submit', 'approve', 'reject', 'cancel'].includes(String(event.action)));
      requireValue(id(event.actorId) && instant(event.at) && event.at >= previousTime && event.at <= application.updatedAt);
      requireValue(revision(event.version) && Number(event.version) > previousVersion && Number(event.version) <= Number(application.version));
      if (event.reason !== undefined) requireValue(text(event.reason, 1000));
      previousVersion = Number(event.version);
      previousTime = event.at;
    }
    requireValue(previousVersion === application.version);
    if (application.username !== undefined) requireValue(text(application.username, 64));
    if (application.realName !== undefined) requireValue(text(application.realName, 200));
    if (application.facultyId !== undefined) requireValue(id(application.facultyId) && application.facultyId !== 'all');
    if (application.primaryRoleId !== undefined) requireValue(typeof application.primaryRoleId === 'string' && roleIds.has(application.primaryRoleId));
    if (application.status === 'pending' || application.status === 'approved') {
      requireValue(application.realName && application.facultyId && application.primaryRoleId && application.step === 'confirm');
    }
    if (application.status === 'approved' || application.status === 'rejected') requireValue(application.decision);
    if (application.decision !== undefined) {
      requireValue(application.status === 'approved' || application.status === 'rejected');
      const decision = record(application.decision, ['actorId', 'at'], ['reason', 'userId']);
      requireValue(id(decision.actorId) && instant(decision.at));
      requireValue(decision.at >= application.createdAt && decision.at <= application.updatedAt);
      if (decision.reason !== undefined) requireValue(text(decision.reason, 1000));
      if (decision.userId !== undefined) requireValue(id(decision.userId));
      if (application.status === 'approved') requireValue(decision.userId);
      if (application.status === 'rejected') requireValue(decision.reason);
    }
  }
  requireValue(module.accessByUser && typeof module.accessByUser === 'object' && !Array.isArray(module.accessByUser));
  const accesses = Object.entries(module.accessByUser);
  requireValue(accesses.length <= FACULTY_STORAGE_LIMITS.access);
  for (const [key, value] of accesses) {
    const access = record(value, ['userId', 'facultyId', 'roleIds', 'primaryRoleId', 'status', 'source', 'version', 'decidedBy', 'decidedAt']);
    requireValue(id(key) && access.userId === key && id(access.facultyId) && access.facultyId !== 'all');
    requireValue(Array.isArray(access.roleIds) && access.roleIds.length > 0 && access.roleIds.length <= FACULTY_STORAGE_LIMITS.roles);
    requireValue(access.roleIds.every((roleId) => typeof roleId === 'string' && roleIds.has(roleId))
      && new Set(access.roleIds).size === access.roleIds.length && access.roleIds.includes(access.primaryRoleId));
    requireValue(['approved', 'revoked'].includes(String(access.status)) && ['legacy-audit', 'admin'].includes(String(access.source)));
    requireValue(revision(access.version) && id(access.decidedBy) && instant(access.decidedAt));
  }
  if (module.accessChanges !== undefined) {
    requireValue(Array.isArray(module.accessChanges) && module.accessChanges.length <= FACULTY_STORAGE_LIMITS.accessChanges);
    const requestIds = new Set<string>(), pendingUsers = new Set<string>();
    for (const value of module.accessChanges) {
      const request = record(value, ['id', 'userId', 'facultyId', 'primaryRoleId', 'baseAccessHash', 'status', 'version', 'createdAt', 'updatedAt'], ['decision']);
      requireValue(id(request.id) && !requestIds.has(request.id) && id(request.userId));
      requestIds.add(request.id);
      requireValue(id(request.facultyId) && request.facultyId !== 'all' && typeof request.primaryRoleId === 'string' && roleIds.has(request.primaryRoleId));
      requireValue(typeof request.baseAccessHash === 'string' && /^[a-f0-9]{64}$/.test(request.baseAccessHash));
      requireValue(['pending', 'cancelled', 'approved', 'rejected'].includes(String(request.status)) && revision(request.version));
      requireValue(instant(request.createdAt) && instant(request.updatedAt) && request.createdAt <= request.updatedAt);
      if (request.status === 'pending') {
        requireValue(!pendingUsers.has(request.userId) && request.version === 1 && request.createdAt === request.updatedAt);
        pendingUsers.add(request.userId);
      } else requireValue(request.version === 2);
      if (request.status === 'approved' || request.status === 'rejected') {
        const decision = record(request.decision, ['actorId', 'at'], ['reason', 'roleIds']);
        requireValue(id(decision.actorId) && decision.at === request.updatedAt);
        if (decision.reason !== undefined) requireValue(text(decision.reason, 1000) && !/[\u0000-\u001f\u007f]/.test(String(decision.reason)));
        if (request.status === 'rejected') requireValue(decision.reason);
        if (request.status === 'approved') requireValue(Array.isArray(decision.roleIds) && decision.roleIds.length > 0
          && decision.roleIds.length <= FACULTY_STORAGE_LIMITS.roles && decision.roleIds.includes(request.primaryRoleId)
          && decision.roleIds.every(roleId => typeof roleId === 'string' && roleIds.has(roleId)) && new Set(decision.roleIds).size === decision.roleIds.length);
        else requireValue(decision.roleIds === undefined);
      } else requireValue(request.decision === undefined);
    }
  }
  if (module.taskBatches !== undefined) {
    requireValue(Array.isArray(module.taskBatches) && module.taskBatches.length <= FACULTY_STORAGE_LIMITS.taskBatches);
    const batches = new Set<string>(), tasks = new Set<string>();
    const ids = (value: unknown, maximum: number) => Array.isArray(value) && value.length > 0 && value.length <= maximum && value.every(id) && new Set(value).size === value.length;
    for (const raw of module.taskBatches) {
      const batch = record(raw, ['id', 'createdBy', 'createdAt', 'fingerprint', 'membershipVersions', 'selector', 'targets', 'taskIds']);
      requireValue(id(batch.id) && !batches.has(batch.id) && id(batch.createdBy) && instant(batch.createdAt)); batches.add(batch.id);
      requireValue(typeof batch.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(batch.fingerprint));
      const selector = record(batch.selector, ['faculties', 'audience'], ['roleIds', 'userIds']);
      requireValue(selector.faculties === 'all' || ids(selector.faculties, 100));
      requireValue(['all', 'roles', 'responsible'].includes(String(selector.audience)));
      requireValue(selector.audience === 'roles' ? ids(selector.roleIds, 256) : selector.roleIds === undefined);
      if (selector.userIds !== undefined) requireValue(ids(selector.userIds, 10000));
      requireValue(batch.targets && typeof batch.targets === 'object' && !Array.isArray(batch.targets)
        && batch.taskIds && typeof batch.taskIds === 'object' && !Array.isArray(batch.taskIds));
      const targets = Object.entries(batch.targets as Record<string, unknown>);
      const taskIds = batch.taskIds as Record<string, unknown>;
      requireValue(targets.length > 0 && targets.length <= 100 && Object.keys(taskIds).length === targets.length);
      if (Array.isArray(selector.faculties)) requireValue(selector.faculties.length === targets.length
        && selector.faculties.every(faculty => Object.hasOwn(batch.targets as object, faculty)));
      const users = new Set<string>();
      for (const [faculty, members] of targets) {
        requireValue(id(faculty) && faculty !== 'all' && Array.isArray(members) && members.length <= 10000 && members.every(id) && new Set(members).size === members.length);
        for (const user of members as string[]) { requireValue(!users.has(user)); users.add(user); }
        requireValue(members.length ? id(taskIds[faculty]) && !tasks.has(String(taskIds[faculty])) : taskIds[faculty] === '');
        if (members.length) tasks.add(String(taskIds[faculty]));
      }
      requireValue(users.size > 0 && users.size <= 10000);
      if (Array.isArray(selector.userIds)) requireValue(selector.userIds.length === users.size && selector.userIds.every(user => users.has(user)));
      requireValue(batch.membershipVersions && typeof batch.membershipVersions === 'object' && !Array.isArray(batch.membershipVersions)
        && Object.keys(batch.membershipVersions).length === users.size
        && [...users].every(user => revision((batch.membershipVersions as Record<string, unknown>)[user])));
    }
  }
  return structuredClone(value) as FacultyModule;
}

/** Check immutable batch links after the existing readers assemble the full state. */
export function validateFacultyTaskBatchLinks(state: SimulationState) {
  const batches = new Map((state.settings?.facultyModule?.taskBatches || []).map(batch => [batch.id, batch]));
  const taskList = state.tasks || [];
  requireValue(Array.isArray(taskList));
  const tasks = new Map(taskList.map(task => [task.id, task]));
  for (const task of taskList) {
    const id = task.facultyWorkflow?.batchId;
    if (id === undefined) continue;
    const batch = batches.get(id);
    requireValue(batch && task.facultyId && batch.taskIds[task.facultyId] === task.id && batch.createdBy === task.creatorId && batch.createdAt === task.createdAt
      && JSON.stringify(batch.targets[task.facultyId]) === JSON.stringify(task.assignedTo));
  }
  for (const batch of batches.values()) for (const [facultyId, taskId] of Object.entries(batch.taskIds)) {
    if (!taskId) continue;
    const task = tasks.get(taskId);
    requireValue(task && task.facultyWorkflow?.batchId === batch.id && task.facultyId === facultyId);
  }
}
