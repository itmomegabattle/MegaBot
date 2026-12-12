import type { SimulationState, Task, User, UserRole } from './types.js';

export function isKnownUserRole(role: unknown): role is UserRole {
  return role === 'admin' || role === 'organizer' || role === 'faculty_responsible' || role === 'faculty_helper';
}

export function userScope(user: User): 'core' | 'faculty' | undefined {
  if (!isKnownUserRole(user.role) || !user.registered || user.active === false || user.deactivatedAt) return undefined;
  return user.role === 'admin' || user.role === 'organizer' ? 'core' : 'faculty';
}

export function canReadFacultyTasks(state: SimulationState, user: User): boolean {
  const access = state.settings?.facultyModule?.accessByUser[user.id];
  return userScope(user) === 'faculty' && Boolean(user.facultyId && user.facultyId !== 'all'
    && state.faculties?.some((faculty) => faculty.id === user.facultyId))
    && (!access || access.status === 'approved' && access.userId === user.id && access.facultyId === user.facultyId);
}

export function canReadFacultyTask(state: SimulationState, user: User, task: Task): boolean {
  return canReadFacultyTasks(state, user) && Array.isArray(task.assignedTo) && task.assignedTo.includes(user.id)
    && (task.facultyId === user.facultyId || task.facultyId === 'all');
}

export function canReadCoreFacultyTask(state: SimulationState, user: User, task: Task): boolean {
  return userScope(user) === 'core' && Boolean(task.facultyId && (task.facultyId === 'all'
    || state.faculties?.some(faculty => faculty.id === task.facultyId)));
}
