"use client";

/**
 * The client data layer for the BULK decision.
 *
 * C-8: every import is browser-safe. `@/lib/inbox/actions/catalog` and
 * `@/lib/money` are pure by law; nothing here reaches `db`, `with-org`, `pg` or
 * a handler. `@/lib/inbox/bulk` is SERVER-ONLY and is deliberately NOT imported
 * — the wire shape is re-declared below rather than shared, because importing
 * the module that declares it would drag `with-org` into the browser bundle and
 * break `npm run build` with "Can't resolve 'dns'" while tsc and vitest stay
 * green.
 *
 * ── THE BATCH KEY IS MINTED ONCE PER INTENT ────────────────────────────────
 * Exactly like `use-inbox-actions.ts`'s per-item key, and for the same reason:
 * React Query re-invokes `mutationFn` on every retry, so minting inside it would
 * make each retry a NEW batch and each member a second booking. The caller mints
 * one when the confirm dialog OPENS and passes it in the variables.
 *
 * ── C-4 ────────────────────────────────────────────────────────────────────
 * A batch settles many cards at once, so its invalidation is the UNION of the
 * action's declared `invalidates`, resolved through the same table the per-item
 * hook uses. `onSettled`, not `onSuccess`: a refused batch can still have
 * committed state (a skipped member's stale precondition EXPIRES its item in the
 * same transaction), so the caches must be refreshed either way.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { captureError } from "@/lib/observe";
import { findInboxAction, type InboxActionDefinition } from "@/lib/inbox/actions/catalog";
import { inboxDetailKey, inboxInvalidationKeys, inboxKey, inboxCountKey } from "./use-inbox-actions";
import { invalidateOperationalAnalytics } from "./operational-analytics-keys";

/** Mint ONE batch key per confirm-dialog opening. Same `crypto.randomUUID` +
 *  fallback rationale as the per-item key: uniqueness, not unguessability. */
export function mintInboxBatchKey(action: InboxActionDefinition): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `bulk:${action.id}:v${action.version}:${random}`.slice(0, 120);
}

/** One member's outcome, as the wire carries it. Mirrors `InboxBulkMember`. */
export interface InboxBulkMemberResult {
  itemId: string;
  outcome: string;
  resultCode: string;
  commandId: string | null;
  exposureCents: number;
}

export type InboxBulkResponse =
  | {
      ok: false;
      code: string;
      reason: string;
      /** The server's OWN sum, so a mismatching client can show the truth
       *  instead of insisting on the number it computed. */
      serverTotalCents: number | null;
    }
  | {
      ok: true;
      batchId: string;
      actionId: string;
      requested: number;
      succeeded: number;
      skipped: number;
      failed: number;
      confirmedTotalCents: number;
      exposureBasis: string;
      capCents: number;
      members: InboxBulkMemberResult[];
    };

export interface InboxBulkVariables {
  actionId: string;
  itemIds: string[];
  /** THE NUMBER THE OPERATOR TYPED, in integer cents. The server re-computes its
   *  own sum and refuses unless the two match exactly — this value gates
   *  nothing on its own. */
  typedConfirmationCents: number;
  /** MINTED ONCE by the caller for this intent. */
  batchKey: string;
  args?: unknown;
}

export interface InboxBulkSettled {
  status: number;
  body: InboxBulkResponse;
}

export function useInboxBulkAction() {
  const qc = useQueryClient();
  return useMutation<InboxBulkSettled, Error, InboxBulkVariables>({
    mutationFn: async (variables) => {
      let res: Response;
      try {
        res = await fetch("/api/inbox/actions/bulk", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": variables.batchKey,
          },
          body: JSON.stringify({
            actionId: variables.actionId,
            itemIds: variables.itemIds,
            typedConfirmationCents: variables.typedConfirmationCents,
            args: variables.args ?? {},
          }),
        });
      } catch (err) {
        captureError(err, { scope: "hooks.use-inbox-bulk" });
        throw new Error("The batch could not be sent — check your connection and try again.");
      }
      const body: unknown = await res.json().catch(() => null);
      if (isBulkResponse(body)) return { status: res.status, body };
      const message =
        body !== null && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
          ? (body as { error: string }).error
          : `The batch failed (${res.status}).`;
      throw new Error(message);
    },
    onSettled: (_data, _error, variables) => {
      const action = findInboxAction(variables.actionId);
      const keys = action ? inboxInvalidationKeys(action) : [inboxKey, inboxCountKey];
      for (const queryKey of keys) qc.invalidateQueries({ queryKey });
      if (action?.invalidates.includes("loads")) {
        void invalidateOperationalAnalytics(qc);
      }
      // Every member's detail panel, not just one — a batch moved all of them.
      for (const itemId of variables.itemIds) {
        qc.invalidateQueries({ queryKey: inboxDetailKey(itemId) });
      }
    },
  });
}

function isBulkResponse(body: unknown): body is InboxBulkResponse {
  return body !== null && typeof body === "object" && typeof (body as { ok?: unknown }).ok === "boolean";
}
