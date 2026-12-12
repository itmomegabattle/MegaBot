import type { SimulationState } from './types.js';
import { validateFacultyTaskWorkflows } from './facultyTaskWorkflow.js';
import { validateFacultyModule, validateFacultyTaskBatchLinks } from './facultyModule.js';

/** Offline restore preparation only. Caller must stop all writers and persist both results before restart. */
export function prepareIdentityRestore(input: SimulationState) {
  validateFacultyTaskWorkflows(input.tasks);
  validateFacultyModule(input.settings?.facultyModule);
  validateFacultyTaskBatchLinks(input);
  const state = structuredClone(input);
  let revokedInvites = 0;
  for (const user of state.users) {
    if (!user.telegramInviteHash && !user.telegramInviteExpiresAt) continue;
    const version = user.telegramInviteVersion ?? 0;
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Restore invitation revision cannot be advanced safely');
    }
    delete user.telegramInviteHash;
    delete user.telegramInviteExpiresAt;
    user.telegramInviteVersion = version + 1;
    revokedInvites++;
  }
  return { state, sessions: { version: 1, sessions: [] }, revokedInvites };
}
