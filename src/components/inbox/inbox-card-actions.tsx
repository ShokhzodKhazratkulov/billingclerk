"use client";

/**
 * THE ACTION BUTTONS on one inbox card.
 *
 * ── IT RENDERS EXACTLY WHAT THE SERVER SENT (DEFECT_LOG C-2) ───────────────
 * The only source of "which buttons exist" is `item.allowedActions`, computed
 * server-side by `src/lib/inbox/allowed-actions.ts` from the card's kind and
 * state, the LIVE membership row and a precondition dry-run. This component does
 * NOT filter by role, does NOT check `fromStates`, and does NOT decide whether a
 * booking is still possible — every one of those would be a second opinion that
 * can disagree with the server's, and the disagreement the operator notices is
 * the one where the button was drawn and the click was refused.
 *
 * It looks the catalog entry up ONLY for presentation (`label`, `description`,
 * `reasonField`, `defaultArgs`, `mutatesMoney`). An id with no catalog entry —
 * impossible today, since both halves come from the same module — renders
 * nothing rather than an unlabelled button.
 *
 * ── THE IDEMPOTENCY KEY IS MINTED WHEN THE INTENT FORMS ────────────────────
 * For a one-click action that is the click; for a reason-bearing action it is
 * when the dialog OPENS. Either way it is minted ONCE and reused by every retry
 * of that same intent, which is what makes a double-click a replay instead of a
 * second effect.
 *
 * ── C-8 ────────────────────────────────────────────────────────────────────
 * `@/lib/inbox/actions/catalog` and `@/lib/inbox/list-types` are zero-server by
 * law; `@/lib/money` imports nothing. Nothing here reaches a handler.
 */
import { useState } from "react";
import { Sparkle } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { formatUSD } from "@/lib/money";
import { findInboxAction, type InboxActionDefinition } from "@/lib/inbox/actions/catalog";
import { mintInboxIdempotencyKey, useInboxAction } from "@/lib/hooks/use-inbox-actions";
import type { InboxActionResult } from "@/lib/inbox/action-result";
import type { InboxListItem } from "@/lib/inbox/list-types";

/** The one place a receipt becomes a sentence. Every refusal gets its own copy —
 *  "the card moved under you" and "your role changed" are different problems
 *  with different fixes, and one generic toast hides both. */
function receiptMessage(action: InboxActionDefinition, receipt: InboxActionResult): string {
  switch (receipt.resultCode) {
    case "ok":
      return `${action.label}: done and confirmed.`;
    case "ok_unverified":
      // NOT an error. The effect committed; the read-back could not corroborate
      // it, and the card stays visible on purpose.
      return `${action.label}: the change was applied but could not be confirmed — the card stays open.`;
    case "stale_content":
      return "This card moved while you were looking at it. Refresh and decide again.";
    case "already_decided":
      return "Someone already decided this card.";
    case "role_denied":
      return "Your permissions changed — this action is no longer available to you.";
    case "subject_gone":
      return "The invoice or evidence this card is about no longer exists.";
    case "processing":
      return `${action.label}: in flight. The queue will settle it.`;
    case "outcome_unknown":
      return `${action.label}: the outcome could not be established. It will NOT be retried automatically.`;
    default:
      return `${action.label}: ${receipt.resultCode}.`;
  }
}

interface PendingAction {
  readonly action: InboxActionDefinition;
  /** Minted when this dialog opened — reused by every retry of THIS intent. */
  readonly idempotencyKey: string;
}

function suppressionWindow(action: InboxActionDefinition): string | null {
  if (action.id === "item.snooze" && typeof action.defaultArgs.hours === "number") {
    const hours = action.defaultArgs.hours;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  if (action.id === "item.dismiss" && typeof action.defaultArgs.days === "number") {
    const days = action.defaultArgs.days;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  return null;
}

export function InboxCardActions({
  item,
  recommendedActionId = null,
}: {
  item: InboxListItem;
  recommendedActionId?: string | null;
}) {
  const mutation = useInboxAction();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState("");

  const actions = item.allowedActions
    .map((id) => findInboxAction(id))
    .filter((def): def is InboxActionDefinition => def !== null);
  if (actions.length === 0) return null;
  const validatedRecommendation = actions.some((action) => action.id === recommendedActionId)
    ? recommendedActionId
    : null;
  const orderedActions = [...actions].sort((left, right) => {
    if (left.id === validatedRecommendation) return -1;
    if (right.id === validatedRecommendation) return 1;
    return 0;
  });
  const primaryActionId =
    validatedRecommendation ?? orderedActions.find((action) => action.mutatesMoney)?.id ?? null;

  const run = (action: InboxActionDefinition, idempotencyKey: string, args: unknown) => {
    mutation.mutate(
      {
        itemId: item.id,
        actionId: action.id,
        idempotencyKey,
        // The CAS pair, lifted from the row the operator is LOOKING AT. A card
        // that changed since this render is a 409, not a silent overwrite.
        expectedVersion: item.version,
        expectedFingerprint: item.sourceFingerprint,
        args,
      },
      {
        onSuccess: ({ receipt }) => {
          const message = receiptMessage(action, receipt);
          if (receipt.outcome === "succeeded" && receipt.resultCode === "ok") toast.success(message);
          else if (receipt.outcome === "succeeded") toast.warning(message);
          else toast.error(message);
        },
        onError: (error) => toast.error(error.message),
        onSettled: () => {
          setPending(null);
          setReason("");
        },
      }
    );
  };

  const onClick = (action: InboxActionDefinition) => {
    const idempotencyKey = mintInboxIdempotencyKey(item.id, action);
    if (action.reasonField !== null) {
      setReason("");
      setPending({ action, idempotencyKey });
      return;
    }
    run(action, idempotencyKey, { ...action.defaultArgs });
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {orderedActions.map((action) => (
          <Button
            key={action.id}
            size="sm"
            // A money action is drawn as the primary affordance and everything
            // else as an outline: the button that moves a dollar should not look
            // identical to the button that hides a card.
            variant={action.id === primaryActionId ? "default" : "outline"}
            disabled={mutation.isPending}
            onClick={() => onClick(action)}
            title={`${action.id === validatedRecommendation ? "AI recommended. " : ""}${action.description}`}
          >
            {action.id === validatedRecommendation && <Sparkle aria-hidden="true" />}
            {action.label}
          </Button>
        ))}
      </div>

      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPending(null);
            setReason("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pending?.action.label}</DialogTitle>
            <DialogDescription>
              {pending?.action.description}
              {pending !== null && suppressionWindow(pending.action) !== null && (
                <> It stays hidden for at least {suppressionWindow(pending.action)} and returns at the next scheduled check.</>
              )}
            </DialogDescription>
          </DialogHeader>
          {pending?.action.mutatesMoney === true && item.exposureCents !== null && (
            <p className="text-sm text-foreground">
              This card carries{" "}
              <span className="font-semibold tabular-nums">{formatUSD(item.exposureCents)}</span> of
              exposure.
            </p>
          )}
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={pending?.action.reasonPrompt ?? "Add a note for this decision."}
            rows={3}
            aria-label="Reason"
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setPending(null);
                setReason("");
              }}
            >
              Cancel
            </Button>
            <Button
              // The LENGTH FLOOR IS THE SCHEMA'S, on the server. This disable is
              // a courtesy that saves a round-trip, never the rule: the zod
              // schema inside the executor is what refuses a blank reason.
              disabled={
                mutation.isPending ||
                reason.trim().length < (pending?.action.reasonMinLength ?? 1)
              }
              onClick={() => {
                if (pending === null) return;
                run(pending.action, pending.idempotencyKey, {
                  ...pending.action.defaultArgs,
                  [pending.action.reasonField as string]: reason.trim(),
                });
              }}
            >
              {mutation.isPending ? "Working…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
