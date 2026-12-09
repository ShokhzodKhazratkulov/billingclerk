"use client";

/**
 * The client data layer for inbox ACTIONS — the mutation, its idempotency key,
 * and its C-4 invalidation table.
 *
 * C-8: every import here is either a browser-safe library
 * (`@tanstack/react-query`), this repo's fetch helper, or a ZERO-server-import
 * module. `@/lib/inbox/actions/catalog` and `@/lib/inbox/action-result` are both
 * pure by law (their headers say so) — nothing here reaches `db`, `with-org`,
 * `pg`, or a handler, and it must stay that way: those are the imports that turn
 * a `"use client"` tree into a "Can't resolve 'dns'" build failure that `tsc` and
 * `vitest` both pass.
 *
 * ── THE IDEMPOTENCY KEY IS MINTED ONCE PER INTENT, IN THE MUTATION VARIABLES ──
 * `useInboxAction()` does NOT mint a key. The CALLER mints one with
 * `mintInboxIdempotencyKey(itemId, action)` when the operator opens the
 * confirm/decide surface, and passes it in the mutation variables — so the SAME
 * key survives:
 *   · a double-click (both requests carry it; one wins, the other replays),
 *   · a retry after a timeout (the effect may already have committed),
 *   · a page refresh, if the caller persists it,
 * while a genuinely NEW intent — a different action, a bumped action `version`,
 * or a re-decided card at a new `expectedVersion` — gets a NEW key because the
 * scope it is minted from changed.
 *
 * Minting inside `mutationFn` would defeat all three: React Query re-invokes
 * `mutationFn` on every retry, so each retry would mint a fresh key and each
 * would be a NEW command. That is the difference between "idempotent" and
 * "sends a UUID".
 *
 * ── C-4 ─────────────────────────────────────────────────────────────────────
 * The invalidation set is DECLARED, per action, in the catalog (`invalidates`)
 * and resolved here through `INVALIDATION_KEYS`. A test asserts that map is
 * TOTAL over `INBOX_INVALIDATION_TARGETS`, so an action cannot declare an
 * invalidation that silently resolves to nothing. `onSettled`, not `onSuccess`:
 * a refused action can still have committed state (a stale precondition EXPIRES
 * the item in the same transaction), so the caches must be refreshed either way.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { captureError } from "@/lib/observe";
import { arFollowUpsKey } from "@/lib/hooks/ar-query-keys";
import { loadsKey } from "@/lib/hooks/use-loads";
import { reconEvidenceKey } from "@/lib/hooks/use-recon-agent";
import {
  INBOX_INVALIDATION_TARGETS,
  findInboxAction,
  inboxIdempotencyScope,
  type InboxActionDefinition,
  type InboxInvalidationTarget,
} from "@/lib/inbox/actions/catalog";
import type { InboxActionResult } from "@/lib/inbox/action-result";
import { invalidateOperationalAnalytics } from "@/lib/hooks/operational-analytics-keys";

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

/** The root every inbox key hangs off. Invalidating THIS invalidates the whole
 *  surface — list, detail and count in one stroke. */
export const inboxKey = ["inbox"] as const;
export const inboxListKey = [...inboxKey, "list"] as const;
export const inboxCountKey = [...inboxKey, "count"] as const;
export const inboxDetailKey = (itemId: string) => [...inboxKey, "detail", itemId] as const;

/**
 * The ONE mapping from a catalog invalidation target to a real TanStack key.
 * Totality over `INBOX_INVALIDATION_TARGETS` is asserted by
 * `use-inbox-actions.test.ts` — a declared target with no key here would be a
 * cache-coherence bug that looks like a correct declaration.
 */
const INVALIDATION_KEYS: Record<InboxInvalidationTarget, readonly unknown[]> = {
  inbox: inboxKey,
  "inbox:count": inboxCountKey,
  // The detail key is item-scoped; the ROOT is used here because the mutation
  // knows the item at call time and invalidating the root also covers a detail
  // panel open on a sibling item that this effect moved.
  "inbox:detail": [...inboxKey, "detail"],
  "ar-follow-ups": arFollowUpsKey,
  loads: loadsKey,
  "recon-evidence": reconEvidenceKey,
};

/** Every key one action's declaration resolves to. Exported so a test can prove
 *  the resolution rather than re-describe it. */
export function inboxInvalidationKeys(action: InboxActionDefinition): readonly (readonly unknown[])[] {
  return action.invalidates.map((target) => INVALIDATION_KEYS[target]);
}

export const INBOX_INVALIDATION_TARGET_LIST = INBOX_INVALIDATION_TARGETS;

// ---------------------------------------------------------------------------
// Idempotency key
// ---------------------------------------------------------------------------

/**
 * Mint ONE key per (item, action, version) intent.
 *
 * The random suffix is what makes a re-decision of the SAME card possible: the
 * scope alone would be reused forever, so an operator who snoozed a card,
 * un-snoozed it, and snoozed it again would replay the first receipt. The scope
 * is carried anyway because a key that says what it is worth is debuggable, and
 * because `InboxCommand.requestId` is bounded at 200 characters.
 *
 * `crypto.randomUUID()` with a `Math.random` fallback: the API needs a secure
 * context, and an insecure-context browser must still be able to act — the key's
 * job is UNIQUENESS, not unguessability (it is scoped to the tenant by the
 * `@@unique([orgId, requestId])` index and can only ever address the operator's
 * own request).
 */
export function mintInboxIdempotencyKey(itemId: string, action: InboxActionDefinition): string {
  const scope = inboxIdempotencyScope(itemId, action);
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${scope}:${random}`.slice(0, 200);
}

// ---------------------------------------------------------------------------
// The mutation
// ---------------------------------------------------------------------------

export interface InboxActionVariables {
  itemId: string;
  actionId: string;
  /** MINTED ONCE by the caller for this intent — see this module's header. */
  idempotencyKey: string;
  expectedVersion: number;
  expectedFingerprint: string;
  args?: unknown;
}

/** What the mutation resolves with: the HTTP status AND the receipt, so the UI
 *  can map every refusal to its own honest copy instead of one generic toast. It
 *  REJECTS only on a network failure or a non-receipt reply (auth redirect,
 *  500) — a 409/422 receipt is a RESOLVED value here. */
export interface InboxActionSettled {
  status: number;
  receipt: InboxActionResult;
}

export function useInboxAction() {
  const qc = useQueryClient();
  return useMutation<InboxActionSettled, Error, InboxActionVariables>({
    mutationFn: async (variables) => {
      let res: Response;
      try {
        res = await fetch(`/api/inbox/items/${encodeURIComponent(variables.itemId)}/actions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": variables.idempotencyKey,
          },
          body: JSON.stringify({
            actionId: variables.actionId,
            expectedVersion: variables.expectedVersion,
            expectedFingerprint: variables.expectedFingerprint,
            args: variables.args ?? {},
          }),
        });
      } catch (err) {
        captureError(err, { scope: "hooks.use-inbox-actions" });
        throw new Error("The action could not be sent — check your connection and try again.");
      }
      const body: unknown = await res.json().catch(() => null);
      if (isReceipt(body)) return { status: res.status, receipt: body };
      const message =
        body !== null && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
          ? (body as { error: string }).error
          : `The action failed (${res.status}).`;
      throw new Error(message);
    },
    onSettled: (_data, _error, variables) => {
      const action = findInboxAction(variables.actionId);
      // An unknown action id still refreshes the surface: the request may have
      // been refused for a reason that changed state, and a stale list is the
      // one outcome that is never acceptable.
      const keys = action ? inboxInvalidationKeys(action) : [inboxKey, inboxCountKey];
      for (const queryKey of keys) qc.invalidateQueries({ queryKey });
      if (action?.invalidates.includes("loads")) {
        void invalidateOperationalAnalytics(qc);
      }
      qc.invalidateQueries({ queryKey: inboxDetailKey(variables.itemId) });
    },
  });
}

function isReceipt(body: unknown): body is InboxActionResult {
  return (
    body !== null &&
    typeof body === "object" &&
    typeof (body as { outcome?: unknown }).outcome === "string" &&
    typeof (body as { resultCode?: unknown }).resultCode === "string"
  );
}
