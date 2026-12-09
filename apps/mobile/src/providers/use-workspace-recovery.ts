import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { bindActorScope } from '@/lib/actor-scope';
import { suspendMobileDeviceRegistration } from '@/lib/mobile-device-client';
import { isWorkspaceStateUnconfirmed, WorkspaceStateUnconfirmedError } from '@/lib/workspace-state';
import { recoverMobileOrganizationWithDeviceFence } from '@/lib/mobile-workspace-notifications';
import { beginWorkspaceIntent, captureWorkspaceSession, type WorkspaceContinuation, type WorkspaceIntent } from '@/lib/workspace-session';
export { bindWorkspaceSession, beginWorkspaceIntent, captureWorkspaceContinuation } from '@/lib/workspace-session';

interface RecoveryError {
  cause: WorkspaceStateUnconfirmedError;
  isCurrent: () => boolean;
}

function currentFailure(cause: WorkspaceStateUnconfirmedError, continuation: WorkspaceContinuation): RecoveryError {
  return { cause, isCurrent: () => continuation.isCurrent() ||
    (continuation.isSessionCurrent() && cause.storageStillCurrent?.() === true) };
}

export function visibleWorkspaceRecoveryError(organizationError: Error | null, local: RecoveryError | null) {
  return local?.isCurrent() ? local.cause :
    isWorkspaceStateUnconfirmed(organizationError) ? organizationError : null;
}

/** An uncertain workspace stays unready; the error gate owns explicit recovery. */
export function useWorkspaceRecovery(
  userId: string | null, organizationError: Error | null, reloadSession: () => Promise<unknown>
) {
  const queryClient = useQueryClient();
  const [localError, setLocalError] = useState<RecoveryError | null>(null);
  const pending = useRef<{ isCurrent: () => boolean } | null>(null);
  const error = visibleWorkspaceRecoveryError(organizationError, localError);
  useEffect(() => {
    if (!error || !userId) return;
    try { if (!captureWorkspaceSession(userId).isCurrent()) return; } catch { return; }
    bindActorScope(null);
    void suspendMobileDeviceRegistration();
  }, [error, userId]);
  const capture = useCallback((cause: unknown, continuation: WorkspaceContinuation) => {
    if (!isWorkspaceStateUnconfirmed(cause)) return;
    const failure = currentFailure(cause, continuation);
    if (failure.isCurrent()) setLocalError(failure);
  }, []);
  const clear = useCallback((continuation: WorkspaceContinuation) => {
    if (continuation.isCurrent()) setLocalError(null);
  }, []);
  const recover = useCallback(async () => {
    if (!error) return false;
    if (!userId || pending.current?.isCurrent()) return true;
    let continuation: WorkspaceIntent;
    try { continuation = beginWorkspaceIntent(userId); }
    catch (cause) {
      if (!isWorkspaceStateUnconfirmed(cause)) return true;
      let session: ReturnType<typeof captureWorkspaceSession>;
      try { session = captureWorkspaceSession(userId); } catch { return true; }
      pending.current = session;
      // Intent capture retired the previous error's generation. Keep the
      // workspace unavailable while session authority repairs the auth jar.
      setLocalError({ cause: error, isCurrent: session.isCurrent });
      try { await reloadSession(); }
      catch {
        if (session.isCurrent()) setLocalError({ cause: new WorkspaceStateUnconfirmedError(), isCurrent: session.isCurrent });
      } finally { if (pending.current === session) pending.current = null; }
      return true;
    }
    pending.current = continuation;
    // Carry the visible failure onto this intent before cancellation can yield;
    // retrying must not temporarily expose the old cached workspace.
    setLocalError(currentFailure(error, continuation));
    try {
      await queryClient.cancelQueries();
      continuation.assertCurrent();
      const listed = await recoverMobileOrganizationWithDeviceFence(userId, continuation);
      continuation.assertCurrent();
      queryClient.removeQueries();
      queryClient.getMutationCache().clear();
      queryClient.setQueryData(['mobile-organizations', userId], listed);
      setLocalError(null);
    } catch (cause) {
      // Keep the visible Try again action usable when connectivity or storage
      // recovers; failure never resumes registration or exposes workspace data.
      const failure = currentFailure(isWorkspaceStateUnconfirmed(cause) ? cause : new WorkspaceStateUnconfirmedError(), continuation);
      if (failure.isCurrent()) setLocalError(failure);
    } finally {
      continuation.release();
      if (pending.current === continuation) pending.current = null;
    }
    return true;
  }, [error, queryClient, reloadSession, userId]);
  return { error, capture, clear, recover };
}
