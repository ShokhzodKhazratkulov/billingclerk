import { storageAdapter } from '@better-auth/expo/client';
import * as SecureStore from 'expo-secure-store';
import { WorkspaceSessionChangedError, WorkspaceStateUnconfirmedError } from './workspace-state';

let current: { userId: string; sessionId: string } | null = null;
let generation = 0;
let workspaceGeneration = 0;
let activeIntent: number | null = null;
const cookies = storageAdapter(SecureStore);

/** Bound before workspace queries are created, including signed-out renders. */
export function bindWorkspaceSession(userId: string | null, sessionId: string | null): void {
  const next = userId && sessionId ? { userId, sessionId } : null;
  if (current?.userId !== next?.userId || current?.sessionId !== next?.sessionId) {
    generation += 1;
    workspaceGeneration += 1;
    activeIntent = null;
  }
  current = next;
}

function authIdentity(): string {
  let jar: unknown;
  try { jar = JSON.parse(cookies.getItem('billingclerk_cookie') || ''); }
  catch { throw new WorkspaceStateUnconfirmedError(); }
  if (!jar || typeof jar !== 'object' || Array.isArray(jar)) throw new WorkspaceStateUnconfirmedError();
  if (!Object.entries(jar).some(([name, entry]) => name.endsWith('.session_token') &&
    entry && typeof entry === 'object' && 'value' in entry && typeof entry.value === 'string' && entry.value.length > 0)) {
    throw new WorkspaceStateUnconfirmedError();
  }
  // Workspace selection may change within this session; authentication may not.
  return JSON.stringify(Object.entries(jar).filter(([name]) => name !== 'bc_active_org').sort(([a], [b]) => a.localeCompare(b)));
}

export interface WorkspaceContinuation {
  readonly userId: string;
  readonly sessionId: string;
  readonly generation: number;
  isCurrent(): boolean;
  assertCurrent(): void;
  /** Error visibility/session refresh only; this does not authorize storage writes. */
  isSessionCurrent(): boolean;
}

export interface WorkspaceIntent extends WorkspaceContinuation {
  /** Only its owner releases admission after storage, actor and cache agree. */
  release(): void;
}

/** Session-only lease for error visibility/session refresh. It cannot authorize
 * cookie persistence, which also requires the complete auth-jar fingerprint. */
export function captureWorkspaceSession(userId: string) {
  if (!current || current.userId !== userId) throw new WorkspaceSessionChangedError();
  const captured = { ...current, generation };
  const isCurrent = () => current?.userId === captured.userId &&
    current.sessionId === captured.sessionId && generation === captured.generation;
  return { ...captured, isCurrent };
}

function continuationForCurrentIntent(userId: string): WorkspaceContinuation {
  const captured = captureWorkspaceSession(userId);
  const intentGeneration = workspaceGeneration;
  const identity = authIdentity();
  const isSessionCurrent = captured.isCurrent;
  const isCurrent = () => {
    try { return isSessionCurrent() && workspaceGeneration === intentGeneration && authIdentity() === identity; } catch { return false; }
  };
  return {
    ...captured,
    isSessionCurrent,
    isCurrent,
    assertCurrent: () => { if (!isCurrent()) throw new WorkspaceSessionChangedError(); },
  };
}

/** Read leases cannot be admitted while a switch/recovery owns workspace state. */
export function captureWorkspaceContinuation(userId: string): WorkspaceContinuation {
  if (activeIntent !== null) throw new WorkspaceSessionChangedError();
  return continuationForCurrentIntent(userId);
}

/** Claim BEFORE cancellation or any other await: query cancellation cannot stop
 * a response already persisting through the native storage adapter. */
export function beginWorkspaceIntent(userId: string): WorkspaceIntent {
  captureWorkspaceSession(userId);
  if (activeIntent !== null) throw new WorkspaceSessionChangedError();
  const intent = ++workspaceGeneration;
  activeIntent = intent;
  const release = () => { if (activeIntent === intent) activeIntent = null; };
  try { return { ...continuationForCurrentIntent(userId), release }; }
  catch (error) { release(); throw error; }
}
