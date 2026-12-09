/**
 * Which lifecycle event of a mutation in `app-mutations.ts` is allowed to
 * invalidate the cache it feeds, and why.
 *
 * ZERO SERVER IMPORTS (C-8) and zero React import: this is a plain decision
 * table plus one wiring function. `apps/mobile` runs vitest with
 * `environment: 'node'` and collects only `*.test.ts`, so the six
 * `useMutation({...})` literals in `app-mutations.ts` cannot be exercised
 * directly — there is no renderer to mount the provider. Routing every
 * policed mutation's invalidation through `invalidationLifecycleHook` means
 * this table is not a decorative summary beside the real wiring; it IS the
 * wiring, so a test against the table is a test against production
 * behavior, and reverting an entry here changes what the app actually does.
 *
 * THE QUESTION EACH MUTATION HAS TO ANSWER: can an error response here still
 * mean the write committed server-side (lost response, not a rejection)? If
 * yes, the cache must refetch on error too — `onSuccess` alone leaves the
 * client on stale data with no path back to the truth except an unrelated,
 * out-of-band refetch.
 *
 * ONSETTLED (success AND error) — an error does not prove no-commit:
 * - `workflowMutation` (F7). A workflow command is a state-machine
 *   transition gated by a server-side precondition on the load's CURRENT
 *   state (`invalid_state`, `assignment_changed`, ...;
 *   `src/app/api/mobile/v1/loads/[id]/workflow/route.ts`). If the response
 *   is lost after the server commits, the client's own next retry sends a
 *   FRESH `requestId` (`device-identity.ts` mints a new one every call)
 *   against a precondition that has already moved past — a PERMANENT 409,
 *   not a transient one, because the mismatch was caused by the client's own
 *   prior, silently-successful command. Only a refetch of `['mobile-loads']`
 *   breaks that loop; retrying the same command cannot.
 * - `delayMutation` (`PATCH /api/tma/delay`). Same shape: the route 409s
 *   ("Only active loads can be delayed") once `load.status` has moved past
 *   `Pending`/`InTransit`, and a lost-response retry cannot tell that apart
 *   from its own earlier success. The web sibling on the same endpoint
 *   (`src/lib/hooks/use-load-delay.ts`) already invalidates `onSettled`;
 *   mobile was the one surface still on `onSuccess`-only.
 *
 * ONSUCCESS only — an error here is either self-healing on retry or provably
 * no-commit, so refetching on error buys nothing an eventual success won't:
 * - `assignmentMutation` (`PUT /api/loads`, aliased `PATCH`). Sets an
 *   explicit target `driverId`; retrying the SAME value is a no-op success
 *   (`driverIdChanges` is false), not a precondition mismatch. Its web
 *   sibling `useUpdateLoad` (`src/lib/hooks/use-loads.ts`) is also
 *   `onSuccess`-only.
 * - `vehicleExceptionMutation` (`POST /api/mobile/v1/operations/exceptions`).
 *   The server documents this exact case
 *   (`src/lib/mobile/operations-state.ts:217-220`): a fresh-`requestId` retry
 *   after a lost response REPLAYS the already-open exception (`ok:true`)
 *   rather than rejecting, so the eventual successful re-tap is what
 *   invalidates the cache. No permanent client-side dead loop.
 * - `driverStatusMutation` (`PUT /api/drivers`). An Active/Inactive toggle
 *   with no state precondition; retrying the same value always succeeds. Its
 *   web sibling (`src/lib/hooks/use-drivers.ts`) is also `onSuccess`-only.
 *
 * OUT OF SCOPE, not in this table — `checkinMutation` invalidates nothing
 * today, on either outcome. It writes a `LoadCheckin` row read back only by
 * the dispatcher-facing `GET /api/loads/checkins` list, which this mobile
 * app never queries — there is no cache entry its success OR failure could
 * leave stale. Not the same class as F7; left untouched.
 */

export type MutationInvalidationTiming = 'onSettled' | 'onSuccess';

export const MUTATION_INVALIDATION_TIMING = {
  workflowMutation: 'onSettled',
  delayMutation: 'onSettled',
  assignmentMutation: 'onSuccess',
  vehicleExceptionMutation: 'onSuccess',
  driverStatusMutation: 'onSuccess',
} as const satisfies Record<string, MutationInvalidationTiming>;

export type PolicedMutationName = keyof typeof MUTATION_INVALIDATION_TIMING;

/**
 * Builds the single-key fragment a `useMutation({...})` literal spreads in:
 * `{ onSettled }` for a mutation whose error can still mean "committed",
 * `{ onSuccess }` otherwise. Keeping this as one function — rather than each
 * call site writing its own `onSuccess`/`onSettled` key — means the table
 * above is the only place that can decide, and the six mutations in
 * `app-mutations.ts` cannot drift from it silently.
 */
export function invalidationLifecycleHook(
  name: PolicedMutationName,
  invalidate: () => unknown
): { onSuccess: () => unknown } | { onSettled: () => unknown } {
  return MUTATION_INVALIDATION_TIMING[name] === 'onSettled'
    ? { onSettled: invalidate }
    : { onSuccess: invalidate };
}
