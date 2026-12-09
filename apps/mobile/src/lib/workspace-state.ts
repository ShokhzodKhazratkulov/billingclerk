export class WorkspaceStateUnconfirmedError extends Error {
  readonly code = 'workspace_state_unconfirmed';

  constructor(readonly storageStillCurrent?: () => boolean) {
    super('Your workspace could not be confirmed. Try again to reload it safely.');
    this.name = 'WorkspaceStateUnconfirmedError';
  }
}

export function isWorkspaceStateUnconfirmed(error: unknown): error is WorkspaceStateUnconfirmedError {
  return error instanceof WorkspaceStateUnconfirmedError;
}

export class WorkspaceSessionChangedError extends Error {
  readonly code = 'workspace_session_changed';
  constructor() {
    super('Your account changed. Reload workspaces before continuing.');
    this.name = 'WorkspaceSessionChangedError';
  }
}
