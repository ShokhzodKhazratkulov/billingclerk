import { describe, expect, it } from 'vitest';
import {
  hasUsableWorkspace,
  isCoreWorkspaceReady,
  isWorkspaceRenderable,
  resolveWorkspaceAvailability,
} from './workspace-availability';

const ok = { hasData: true, error: null };
const empty = { hasData: false, error: null };
const failed = (message = 'fetch failed') => ({
  hasData: false,
  error: new Error(message),
});
/** The offline shape: React Query keeps the last good data AND sets an error
 *  when a background refetch fails. */
const staleButUsable = (message = 'fetch failed') => ({
  hasData: true,
  error: new Error(message),
});

describe('resolveWorkspaceAvailability', () => {
  it('THE REGRESSION: keeps the workspace usable when a signed-in driver loses signal', () => {
    // Reported from the Phase 6 failure-recovery gate: app open, loads on
    // screen, Airplane Mode ON → "Couldn't load your workspace / fetch failed"
    // replaced a workspace that was still fully cached.
    const result = resolveWorkspaceAvailability({
      authenticationError: new Error('fetch failed'),
      bootstrap: staleButUsable(),
      loads: staleButUsable(),
      drivers: null,
    });

    expect(result.fatalError).toBeNull();
    expect(result.degraded).toBe(true);
  });

  it('still fails closed when a session error arrives with NO cached workspace', () => {
    const authenticationError = new Error('Authentication check failed.');
    const result = resolveWorkspaceAvailability({
      authenticationError,
      bootstrap: empty,
      loads: empty,
      drivers: null,
    });

    expect(result.fatalError).toBe(authenticationError);
    expect(result.degraded).toBe(false);
  });

  it('does not mask a revocation: a 401 reaches the provider with no data', () => {
    const revoked = new Error('Unauthorized');
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: { hasData: false, error: revoked },
      loads: ok,
      drivers: null,
    });

    expect(result.fatalError).toBe(revoked);
  });

  it('REGRESSION: a 401 on a WARM session is fatal even though data survived', () => {
    // Found by adversarial review of the first fix. On a warm session React
    // Query keeps the last good `data` beside the new error whatever its type,
    // so a revoked session arrives as data-PLUS-401 — which the original rule
    // would have labelled "offline" indefinitely, leaving a de-authorized user
    // looking at a working workspace. Revocation must outrank cached data.
    const revoked = Object.assign(new Error('Unauthorized'), { status: 401 });
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: { hasData: true, error: revoked },
      loads: ok,
      drivers: null,
    });

    expect(result.fatalError).toBe(revoked);
    expect(result.degraded).toBe(false);
  });

  it('treats a warm-session 403 as fatal too', () => {
    const forbidden = Object.assign(new Error('Forbidden'), { status: 403 });
    const result = resolveWorkspaceAvailability({
      authenticationError: forbidden,
      bootstrap: staleButUsable(),
      loads: staleButUsable(),
      drivers: null,
    });

    expect(result.fatalError).toBe(forbidden);
  });

  it('does NOT treat a 500 as revocation — server trouble keeps the workspace', () => {
    // Only de-authorization justifies blanking a usable workspace; a failing
    // server is exactly the case the offline path exists for.
    const serverError = Object.assign(new Error('Server error'), { status: 500 });
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: { hasData: true, error: serverError },
      loads: ok,
      drivers: null,
    });

    expect(result.fatalError).toBeNull();
    expect(result.degraded).toBe(true);
  });

  it('reports no error and no degradation when everything is fresh', () => {
    expect(
      resolveWorkspaceAvailability({
        authenticationError: null,
        bootstrap: ok,
        loads: ok,
        drivers: ok,
      })
    ).toEqual({ fatalError: null, degraded: false });
  });

  it('is fatal when bootstrap has never loaded, even if loads are cached', () => {
    const bootstrapError = failed('bootstrap unreachable');
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: bootstrapError,
      loads: staleButUsable(),
      drivers: null,
    });

    expect(result.fatalError).toBe(bootstrapError.error);
    expect(result.degraded).toBe(false);
  });

  it('is fatal when loads have never loaded, even if bootstrap is cached', () => {
    const loadsError = failed('loads unreachable');
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: staleButUsable(),
      loads: loadsError,
      drivers: null,
    });

    expect(result.fatalError).toBe(loadsError.error);
  });

  it('never lets an office-only driver-query failure blank the workspace', () => {
    // The drivers query is role-gated. A dispatcher losing it must not lose the
    // loads they are actively working.
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: ok,
      loads: ok,
      drivers: staleButUsable('drivers unreachable'),
    });

    expect(result.fatalError).toBeNull();
  });

  it('NEVER surfaces a drivers failure as fatal, even with no data at all', () => {
    // This test previously asserted the OPPOSITE and was the defect written
    // down: a supplementary, snapshot-less query was allowed to blank a
    // workspace that had already rendered from disk.
    const driversError = failed('drivers unreachable');
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: ok,
      loads: ok,
      drivers: driversError,
    });

    expect(result.fatalError).toBeNull();
  });

  it('never reports fatal and degraded at the same time', () => {
    // The two states are contradictory: a fatal error replaces the screen, so
    // claiming the workspace is merely stale would be a lie.
    const cases = [
      { authenticationError: new Error('x'), bootstrap: empty, loads: empty, drivers: null },
      { authenticationError: null, bootstrap: staleButUsable(), loads: staleButUsable(), drivers: null },
      { authenticationError: null, bootstrap: ok, loads: ok, drivers: null },
      { authenticationError: null, bootstrap: failed(), loads: ok, drivers: null },
    ];
    for (const input of cases) {
      const result = resolveWorkspaceAvailability(input);
      expect(result.fatalError !== null && result.degraded).toBe(false);
    }
  });

  it('recovers cleanly once the network returns', () => {
    // Airplane Mode OFF: the refetch succeeds, errors clear, banner goes away.
    expect(
      resolveWorkspaceAvailability({
        authenticationError: null,
        bootstrap: ok,
        loads: ok,
        drivers: null,
      })
    ).toEqual({ fatalError: null, degraded: false });
  });
});

describe('hasUsableWorkspace', () => {
  it('requires BOTH bootstrap and loads', () => {
    expect(hasUsableWorkspace({ bootstrap: ok, loads: ok })).toBe(true);
    expect(hasUsableWorkspace({ bootstrap: ok, loads: empty })).toBe(false);
    expect(hasUsableWorkspace({ bootstrap: empty, loads: ok })).toBe(false);
  });

  it('counts stale-but-present data as usable', () => {
    expect(
      hasUsableWorkspace({ bootstrap: staleButUsable(), loads: staleButUsable() })
    ).toBe(true);
  });
});

describe('a supplementary query must never blank a usable workspace', () => {
  it('THE REGRESSION: an office drivers failure does not kill the rendered workspace', () => {
    // The exact cold-offline sequence the owner saw as "kind of rendering, but
    // stops rendering again":
    //   1. bootstrap + loads resolve FROM THE SNAPSHOT -> workspace renders
    //   2. bootstrap.data.role = admin -> canReadDrivers flips true
    //   3. driverQuery enables. It uses plain apiRequest with NO snapshot
    //      backing, so offline it errors with no data.
    //   4. that error was fatal -> the rendered workspace was replaced.
    // Before `networkMode: 'always'` this query PAUSED silently and never
    // errored, which is why fixing the pause exposed this second defect.
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: staleButUsable(),
      loads: staleButUsable(),
      drivers: failed('drivers unreachable'),
    });

    expect(result.fatalError).toBeNull();
    expect(result.degraded).toBe(true);
  });

  it('is not fatal even when drivers is the ONLY thing failing', () => {
    const result = resolveWorkspaceAvailability({
      authenticationError: null,
      bootstrap: ok,
      loads: ok,
      drivers: failed('drivers unreachable'),
    });

    expect(result.fatalError).toBeNull();
  });
});

describe('isCoreWorkspaceReady', () => {
  const base = {
    sessionIsPending: false,
    hasAuthenticatedSession: true,
    bootstrap: ok,
    loads: ok,
    queriesSettled: true,
  };

  it('THE SECOND REGRESSION: ready offline without the drivers query', () => {
    // Readiness used to require `driverQuery.data`. That query has no offline
    // snapshot, so for an office role it could never be satisfied — and the
    // refresh fired right after first paint drove every other branch false at
    // once, flipping isReady back to false and UNMOUNTING the workspace.
    // Drivers is not an input here at all; that is the fix.
    expect(
      isCoreWorkspaceReady({
        ...base,
        bootstrap: staleButUsable(),
        loads: staleButUsable(),
        queriesSettled: false,
      })
    ).toBe(true);
  });

  it('waits while the session is still pending', () => {
    expect(isCoreWorkspaceReady({ ...base, sessionIsPending: true })).toBe(false);
  });

  it('is ready immediately when there is no session to wait for', () => {
    expect(
      isCoreWorkspaceReady({
        ...base,
        hasAuthenticatedSession: false,
        bootstrap: empty,
        loads: empty,
        queriesSettled: false,
      })
    ).toBe(true);
  });

  it('is ready when a core query errored — an error is renderable state', () => {
    expect(
      isCoreWorkspaceReady({
        ...base,
        bootstrap: failed(),
        loads: empty,
        queriesSettled: false,
      })
    ).toBe(true);
  });

  it('is NOT ready while the core queries are still genuinely in flight', () => {
    expect(
      isCoreWorkspaceReady({
        ...base,
        bootstrap: empty,
        loads: empty,
        queriesSettled: false,
      })
    ).toBe(false);
  });

  it('treats a settled-but-empty pair as ready rather than hanging forever', () => {
    expect(
      isCoreWorkspaceReady({
        ...base,
        bootstrap: empty,
        loads: empty,
        queriesSettled: true,
      })
    ).toBe(true);
  });
});

describe('isWorkspaceRenderable — the readiness latch', () => {
  const base = {
    demoEnabled: false,
    coreReady: true,
    authenticatedUserId: 'user-1',
    bootstrap: ok,
    loads: ok,
  };

  it('THE LATCH: stays renderable when a background refetch drops coreReady', () => {
    // `isCoreWorkspaceReady` goes false while a refetch is in flight, because
    // `queriesSettled` does. Without the latch, the refresh that
    // `offline-sync-provider` fires right after first paint sent an
    // already-rendered workspace back to the spinner.
    expect(
      isWorkspaceRenderable({
        ...base,
        coreReady: false,
        bootstrap: staleButUsable(),
        loads: staleButUsable(),
      })
    ).toBe(true);
  });

  it('RESETS for a different actor, because the cache is keyed by user', () => {
    // A new actor reads a different React Query entry, which is empty until it
    // loads. That is the whole reset rule — no component-lifetime memory, and
    // no ref written during render.
    expect(
      isWorkspaceRenderable({
        ...base,
        coreReady: false,
        authenticatedUserId: 'user-2',
        bootstrap: empty,
        loads: empty,
      })
    ).toBe(false);
  });

  it('never latches a signed-out actor into a rendered workspace', () => {
    expect(
      isWorkspaceRenderable({ ...base, coreReady: false, authenticatedUserId: null })
    ).toBe(false);
  });

  it('renders as soon as the core rule says ready, before any data is retained', () => {
    expect(
      isWorkspaceRenderable({
        ...base,
        coreReady: true,
        bootstrap: empty,
        loads: empty,
      })
    ).toBe(true);
  });

  it('needs BOTH core surfaces to latch, not just one', () => {
    expect(
      isWorkspaceRenderable({ ...base, coreReady: false, loads: empty })
    ).toBe(false);
    expect(
      isWorkspaceRenderable({ ...base, coreReady: false, bootstrap: empty })
    ).toBe(false);
  });

  it('demo mode renders regardless of session or data', () => {
    expect(
      isWorkspaceRenderable({
        ...base,
        demoEnabled: true,
        coreReady: false,
        authenticatedUserId: null,
        bootstrap: empty,
        loads: empty,
      })
    ).toBe(true);
  });
});
