import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const facultyRoles = new Set(['faculty_responsible', 'faculty_helper']);
const systemRoles = new Set(['admin', 'organizer', ...facultyRoles]);
const knownStatuses = new Set(['open', 'assigned', 'waiting', 'in_progress', 'completed', 'cancelled']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.length > 0) : [];
const validId = value => typeof value === 'string' && value.length <= 200 && value.trim().length > 0 && !/[\s\u0000-\u001f\u007f]/u.test(value);
const hasBinding = value => value !== undefined && value !== null && value !== '';
const validBinding = value => (typeof value === 'string' || typeof value === 'number')
  && /^[1-9][0-9]{0,15}$/.test(String(value)) && Number.isSafeInteger(Number(value));
const duplicates = values => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.values()].filter(count => count > 1).length;
};

/** Aggregate only: no names, Telegram IDs, task IDs, descriptions or comment contents leave this function. */
export function auditFacultySnapshot(state) {
  if (!object(state) || !['users', 'tasks', 'faculties'].every(key => Array.isArray(state[key]))) throw new Error('invalid_snapshot_shape');
  const users = state.users.filter(object);const tasks = state.tasks.filter(object);const faculties = state.faculties.filter(object);
  const userIds = users.map(user => user.id).filter(validId);
  const byUser = new Map();for (const user of users) {if (validId(user.id) && !byUser.has(user.id)) byUser.set(user.id, user);}
  const facultyIds = new Set(faculties.map(faculty => faculty.id).filter(validId));
  const faculty = users.filter(user => facultyRoles.has(user.role));
  const catalog = strings(state.facultyCompetencies);
  const module = object(state.settings?.facultyModule) ? state.settings.facultyModule : undefined;
  const stableRoles = Array.isArray(module?.roleCatalog) ? module.roleCatalog.filter(object) : [];
  const membershipLabels = new Set([...catalog, ...stableRoles.map(role => role.label).filter(value => typeof value === 'string')]);
  const accesses = object(module?.accessByUser) ? Object.entries(module.accessByUser) : [];
  const managedAccess = { total: accesses.length, malformedRecords: 0, missingUsers: 0, unknownRoleIds: 0,
    approvedWithInactiveOrNonFacultyUser: 0, facultyMismatch: 0, roleProjectionMismatch: 0, primaryProjectionMismatch: 0 };
  for (const [userId, access] of accesses) {
    if (!object(access) || !Array.isArray(access.roleIds) || access.roleIds.some(id => typeof id !== 'string')) {
      managedAccess.malformedRecords++; continue;
    }
    const user = byUser.get(userId);
    if (!user) { managedAccess.missingUsers++; continue; }
    if (access.status === 'approved' && (!facultyRoles.has(user.role) || user.active === false || user.deactivatedAt || user.registered !== true)) managedAccess.approvedWithInactiveOrNonFacultyUser++;
    if (access.facultyId !== user.facultyId) managedAccess.facultyMismatch++;
    const roles = access.roleIds.map(id => stableRoles.find(role => role.id === id));
    if (roles.some(role => !role)) managedAccess.unknownRoleIds++;
    const labels = roles.map(role => role?.label);
    const actual = strings(user.competencies).sort();
    if (labels.some(label => typeof label !== 'string') || labels.length !== actual.length
      || [...labels].sort().some((label, index) => label !== actual[index])) managedAccess.roleProjectionMismatch++;
    if (stableRoles.find(role => role.id === access.primaryRoleId)?.label !== user.primaryCompetency) managedAccess.primaryProjectionMismatch++;
  }
  const all = tasks.filter(task => task.facultyId === 'all');
  const rawDeliveries = object(state.settings) ? state.settings.notificationDeliveries : undefined;
  const deliveries = Array.isArray(rawDeliveries) ? rawDeliveries : [];
  const deliveryStatuses = ['planned', 'sending', 'retry', 'sent', 'failed', 'unknown', 'cancelled', 'expired'];
  const registrationOutbox = {
    malformedContainer: (state.settings !== undefined && !object(state.settings))
      || (rawDeliveries !== undefined && !Array.isArray(rawDeliveries)),
    malformedRecords: deliveries.filter(item => !object(item)).length,
    total: deliveries.length,
    categories: Object.fromEntries(['faculty_registration', 'faculty_registration_decision', 'other'].map(category => {
      const rows = deliveries.filter(item => object(item) && (category === 'other'
        ? !['faculty_registration', 'faculty_registration_decision'].includes(item.category) : item.category === category));
      return [category, { total: rows.length,
        byStatus: Object.fromEntries([...deliveryStatuses, 'invalid'].map(status => [status, rows.filter(item => status === 'invalid'
          ? !deliveryStatuses.includes(item.status) : item.status === status).length])) }];
    })),
  };
  const counts = {
    users: users.length, faculties: faculties.length, tasks: tasks.length, facultyUsers: faculty.length,
    usersWithUnknownSystemRole: users.filter(user => !systemRoles.has(user.role)).length,
    malformedRecords: state.users.length + state.tasks.length + state.faculties.length - users.length - tasks.length - faculties.length,
    usersWithInvalidOrMissingId: users.filter(user => !validId(user.id)).length,
    tasksWithInvalidOrMissingId: tasks.filter(task => !validId(task.id)).length,
    facultiesWithInvalidOrMissingId: faculties.filter(faculty => !validId(faculty.id)).length,
    duplicateUserIdGroups: duplicates(userIds),
    duplicateTaskIdGroups: duplicates(tasks.map(task => task.id).filter(validId)),
    duplicateFacultyIdGroups: duplicates(faculties.map(item => item.id).filter(validId)),
    usersWithInvalidTelegramBinding: users.filter(user => hasBinding(user.telegramId) && !validBinding(user.telegramId)).length,
    duplicateTelegramIdGroups: duplicates(users.filter(user => validBinding(user.telegramId)).map(user => String(user.telegramId))),
    facultyUsersWithoutFaculty: faculty.filter(user => !user.facultyId).length,
    facultyUsersWithUnknownFaculty: faculty.filter(user => user.facultyId && !facultyIds.has(user.facultyId)).length,
    facultyUsersWithoutTelegram: faculty.filter(user => !user.telegramId).length,
    facultyUsersActiveRegisteredWithValidBinding: faculty.filter(user => user.active !== false && !user.deactivatedAt && user.registered === true && validBinding(user.telegramId)).length,
    roleCatalogEntries: catalog.length, duplicateRoleNameGroups: duplicates(catalog.map(name => name.trim().toLocaleLowerCase('ru'))),
    facultyUsersWithUnknownRoles: faculty.filter(user => strings(user.competencies).some(name => !membershipLabels.has(name))).length,
    facultyUsersWithMultipleRoles: faculty.filter(user => new Set(strings(user.competencies)).size > 1).length,
    facultyUsersWithPrimaryOutsideRoles: faculty.filter(user => user.primaryCompetency && !strings(user.competencies).includes(user.primaryCompetency)).length,
    facultyAllTasks: all.length,
    facultySpecificTasks: tasks.filter(task => task.facultyId && task.facultyId !== 'all' && facultyIds.has(task.facultyId)).length,
    nonFacultyTasks: tasks.filter(task => !task.facultyId).length,
    activeFacultyAllTasks: all.filter(task => !['completed', 'cancelled'].includes(task.status)).length,
    completedFacultyAllTasks: all.filter(task => task.status === 'completed').length,
    cancelledFacultyAllTasks: all.filter(task => task.status === 'cancelled').length,
    facultyTasksWithUnknownFaculty: tasks.filter(task => task.facultyId && task.facultyId !== 'all' && !facultyIds.has(task.facultyId)).length,
    facultyTasksWithMixedFacultyAssignees: 0, mixedFacultyTasksWithDiscussion: 0,
    facultyTasksWithCoreAssignees: 0, facultyAssignmentLinksOutsideScope: 0, missingAssigneeLinks: 0, missingFacultyAssigneeLinks: 0,
    malformedAssignmentContainers: 0, malformedAssignmentItems: 0,
  };
  for (const task of tasks) {
    if (task.assignedTo !== undefined && task.assignedTo !== null && !Array.isArray(task.assignedTo)) counts.malformedAssignmentContainers++;
    if (Array.isArray(task.assignedTo)) counts.malformedAssignmentItems += task.assignedTo.filter(id => !validId(id)).length;
    const ids = [...new Set(Array.isArray(task.assignedTo) ? task.assignedTo.filter(validId) : [])];
    counts.missingAssigneeLinks += ids.filter(id => !byUser.has(id)).length;
    if (!task.facultyId) continue;
    counts.missingFacultyAssigneeLinks += ids.filter(id => !byUser.has(id)).length;
    const assigned = ids.map(id => byUser.get(id)).filter(Boolean);
    if (assigned.some(user => !facultyRoles.has(user.role))) counts.facultyTasksWithCoreAssignees++;
    counts.facultyAssignmentLinksOutsideScope += assigned.filter(user => !facultyRoles.has(user.role)
      || !user.facultyId || !facultyIds.has(user.facultyId) || task.facultyId !== 'all' && user.facultyId !== task.facultyId).length;
    const scopes = new Set(assigned.filter(user => facultyRoles.has(user.role) && user.facultyId).map(user => user.facultyId));
    if (scopes.size > 1) {
      counts.facultyTasksWithMixedFacultyAssignees++;
      const notes = object(task.assigneeNotes) ? Object.values(task.assigneeNotes) : [];
      const completion = object(task.completionComments) ? Object.values(task.completionComments) : [];
      if (notes.some(note => object(note) && (note.executor || note.coordinator || Array.isArray(note.history) && note.history.length))
        || completion.some(comment => typeof comment === 'string' && comment.trim())) counts.mixedFacultyTasksWithDiscussion++;
    }
  }
  return { format: 'faculty-snapshot-audit-v1', scope: 'aggregate source inventory; not authorization or migration approval', counts, registrationOutbox, managedAccess,
    taskStatuses: Object.fromEntries([...knownStatuses, 'unknown'].map(status => [status,
      tasks.filter(task => status === 'unknown' ? !knownStatuses.has(task.status) : task.status === status).length])),
    limitations: ['No source repair or normalization', 'Duplicate identities require manual review', 'Mixed discussion count is a risk indicator, not proof of disclosure', 'Telegram binding check is structural only: positive canonical decimal within current runtime safe-integer range; not identity verification', 'registered is not evidence of new registration approval'] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('input_required');
    const input = path.resolve(process.argv[2]);const before = statSync(input);
    if (!before.isFile() || before.size > 64 * 1024 * 1024) throw new Error('invalid_input_size');
    const raw = readFileSync(input);const report = auditFacultySnapshot(JSON.parse(raw.toString('utf8')));
    const digest = value => createHash('sha256').update(value).digest('hex');
    const after = statSync(input);
    if (digest(raw) !== digest(readFileSync(input)) || before.mtimeMs !== after.mtimeMs) throw new Error('input_changed');
    console.log(JSON.stringify({ ...report, source: { kind: 'local-file', bytes: raw.length, modifiedAt: before.mtime.toISOString(), sha256: digest(raw), unchanged: true } }, null, 2));
  } catch {
    console.error('Faculty snapshot audit failed: pass one valid, unchanged local JSON snapshot (maximum64MiB). Raw data is not printed.');
    process.exitCode = 1;
  }
}
