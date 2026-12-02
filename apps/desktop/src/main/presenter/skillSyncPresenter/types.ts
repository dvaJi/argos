/**
 * SkillSyncPresenter Internal Types
 *
 * Internal types used by SkillSyncPresenter implementation
 */

/**
 * Skill sync operation context
 */
export interface SyncContext {
  /** Project root for project-level tools */
  projectRoot?: string;
  /** Current working directory */
  cwd?: string;
}
