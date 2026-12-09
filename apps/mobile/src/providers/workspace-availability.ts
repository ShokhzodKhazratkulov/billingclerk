/**
 * Whether a failing workspace query should take over the screen, or be shown
 * as a staleness banner over data the driver can still use.
 *
 * Extracted as a pure function because the rule is a correctness boundary, not
 * presentation: it decides whether a driver who loses signal mid-shift keeps a
 * working (if stale) workspace or gets a dead end. The mobile test environment
 * has no React renderer, so a rule left inline in the provider's `useMemo`
 * could not be regression-tested at all — which is why the original defect
 * survived three happy-path convergence runs.
 *
 * THE INVARIANT: an error is fatal only when there is nothing usable to show.
 *
 * REVOCATION IS ALWAYS FATAL, checked explicitly rather than assumed. An
 * earlier version of this module reasoned that `cachedApiRequest` refuses to
 * serve a snapshot for a 401/403, so a revocation must arrive with no data.
 * That holds only on a COLD start: on a warm session React Query retains the
 * last successful `data` beside the new error whatever its type, so a revoked
 * session arrives as data-plus-error and would have been mislabelled
 * indefinitely as "offline" — showing a de-authorized user a working
 * workspace. A 401/403 now outranks every other consideration.
 */

export interface WorkspaceQueryState {
  /** Whatever the query currently holds — fresh or from the offline snapshot.
   *  React Query keeps the last successful value alongside a new error when a
   *  BACKGROUND refetch fails, which is exactly the offline case. */
  hasData: boolean;
  error: Error | null;
}

export interface WorkspaceAvailabilityInput {
  authenticationError: Error | null;
  bootstrap: WorkspaceQueryState;
  loads: WorkspaceQueryState;
  drivers: WorkspaceQueryState | null;
}

export interface WorkspaceAvailability {
  /** The error to render full-screen, or null to keep the workspace usable. */
  fatalError: Error | null;
  /** Whether the workspace is usable but possibly stale. */
  degraded: boolean;
}

/** The workspace is usable once the two surfaces every role depends on hold
 *  data. Drivers are deliberately excluded: that query is role-gated, and an
 *  office-only failure must not blank a driver's loads. */
export function hasUsableWorkspace(input: {
  bootstrap: WorkspaceQueryState;
  loads: WorkspaceQueryState;
}): boolean {
  return input.bootstrap.hasData && input.loads.hasData;
}

/** A 401/403 from the API. Fatal regardless of cached data: the actor is no
 *  longer authorized, so continuing to render their workspace is wrong even
 *  though the bytes are still in memory. Matched structurally so this module
 *  imports no error class and stays pure. */
function isRevocation(error: Error | null): boolean {
  if (!error) return false;
  const status = (error as { status?: unknown }).status;
  return status === 401 || status === 403;
}

export function resolveWorkspaceAvailability(
  input: WorkspaceAvailabilityInput
): WorkspaceAvailability {
  const usable = hasUsableWorkspace(input);

  // Revocation outranks everything, including retained data. Checked FIRST so
  // no amount of cached workspace can keep a de-authorized session on screen.
  const revoked =
    [input.authenticationError, input.bootstrap.error, input.loads.error].find(
      isRevocation
    ) ?? null;

  // ONLY the core workspace can be fatal. The drivers query is SUPPLEMENTARY —
  // role-gated, and backed by no offline snapshot, so on a cold offline launch
  // it always errors with no data. It used to appear in this chain, which meant
  // an office user whose bootstrap and loads had already rendered from the
  // snapshot watched the workspace get replaced a moment later, the instant
  // `canReadDrivers` flipped true and that query failed. That is the
  // "kind of rendering, but stops rendering again" the owner reported.
  //
  // The failure was latent until `networkMode: 'always'` landed: before it, the
  // drivers query PAUSED offline and never produced an error, so it never
  // reached this chain. Fixing the pause exposed it.
  //
  // A supplementary surface degrades on its own screen. It never blanks the
  // app.
  const fatalError =
    revoked ??
    (input.authenticationError && !usable
      ? input.authenticationError
      : input.bootstrap.error && !input.bootstrap.hasData
        ? input.bootstrap.error
        : input.loads.error && !input.loads.hasData
          ? input.loads.error
          : null);

  const anyError = Boolean(
    input.authenticationError ||
      input.bootstrap.error ||
      input.loads.error ||
      input.drivers?.error
  );

  return {
    fatalError,
    // Degraded only matters while the workspace still renders; a fatal error
    // replaces the screen anyway, and claiming both would be contradictory.
    degraded: fatalError === null && usable && anyError,
  };
}

export interface WorkspaceReadinessInput {
  sessionIsPending: boolean;
  hasAuthenticatedSession: boolean;
  bootstrap: WorkspaceQueryState;
  loads: WorkspaceQueryState;
  /** True when neither core query is actively fetching. A PAUSED query is
   *  settled: it will never produce more on its own. */
  queriesSettled: boolean;
}

/**
 * Whether the gate may render the workspace.
 *
 * Depends ONLY on the core surfaces every role needs. It deliberately does NOT
 * consider the drivers query: that one is role-gated and has no offline
 * snapshot, so requiring it made readiness impossible offline for office roles
 * — and, combined with the refresh fired right after first paint, flipped
 * `isReady` back to false and UNMOUNTED an already-rendered workspace.
 *
 * Pure and exported so this rule is regression-testable; the mobile test
 * environment has no React renderer, and both offline defects that reached a
 * real device had hidden in untestable inline provider logic.
 */
export function isCoreWorkspaceReady(input: WorkspaceReadinessInput): boolean {
  if (input.sessionIsPending) return false;
  if (!input.hasAuthenticatedSession) return true;
  if (input.bootstrap.hasData && input.loads.hasData) return true;
  if (input.bootstrap.error || input.loads.error) return true;
  return input.queriesSettled;
}

export interface RenderableWorkspaceInput {
  demoEnabled: boolean;
  coreReady: boolean;
  /** Null when signed out. */
  authenticatedUserId: string | null;
  bootstrap: WorkspaceQueryState;
  loads: WorkspaceQueryState;
}

/**
 * Whether the gate may render the workspace, INCLUDING the latch that keeps it
 * on screen across a background refetch.
 *
 * `isCoreWorkspaceReady` goes false while a refetch is in flight, because
 * `queriesSettled` does. On its own that would send an already-rendered
 * workspace back to the spinner every time `offline-sync-provider` refreshes —
 * the unmount defect. So readiness LATCHES: once the core surfaces hold data
 * for the signed-in actor, they keep the workspace renderable.
 *
 * The latch needs no component-lifetime memory. React Query keys both core
 * queries by `authenticatedUserId`, so retained `data` is ALREADY per-actor: a
 * different actor reads a different cache entry, which is empty until it loads.
 * That is the whole reset rule, for free and structurally.
 *
 * This previously lived in the provider as a ref written during render, which
 * is impure — a discarded render still mutates the ref — and untestable without
 * a renderer. Both offline defects that reached a real device hid in exactly
 * that kind of inline provider logic.
 */
export function isWorkspaceRenderable(input: RenderableWorkspaceInput): boolean {
  if (input.demoEnabled) return true;
  if (input.coreReady) return true;
  if (input.authenticatedUserId === null) return false;
  return hasUsableWorkspace(input);
}
