/**
 * Whether the workspace switcher shows its "unsent work" caution.
 *
 * The note used to render UNCONDITIONALLY — every driver who opened the
 * company list read "Finish syncing before switching.", including one whose
 * phone had nothing left to send at all. `unsentCount` is the same backlog
 * total `assertWorkspaceSwitchSafe` (`workspace-switch-gate.ts`) refuses the
 * switch on (`workspaceSwitchBacklogCount`), so the note and the refusal can
 * never disagree about whether there is unsent work.
 */
export function shouldShowSyncNotice(unsentCount: number | null): boolean {
  // null = the backlog has not been read yet; the note stays until it has.
  return unsentCount === null || unsentCount > 0;
}
