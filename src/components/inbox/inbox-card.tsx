"use client";

/**
 * ONE CARD RENDERER FOR EVERY KIND.
 *
 * There is deliberately no per-kind component and no renderer registry here.
 * The surface this replaces grew four competing per-agent card families
 * (`recon-cards`, `verify-cards`, `agent-inbox-cards`, `attention-card`), and
 * every one of them was a place a card could render differently — or, when a
 * kind had no renderer, not render at all, which is how work disappeared from a
 * queue that still showed a confident count. This component takes the columns
 * every item has and shows them; an unknown `kind` renders as itself rather than
 * as a gap.
 *
 * R7 — IT NOW DRAWS ACTIONS, AND ONLY THE ONES THE SERVER SENT.
 * `item.allowedActions` is computed by `src/lib/inbox/allowed-actions.ts` from
 * the card's kind and state, the LIVE membership row and a precondition dry-run.
 * This component adds no filtering of its own: a drawn control the server does
 * not enforce is the top recurring defect in this repo (C-2), and the way to not
 * have one is to make the server the only thing that decides.
 *
 * THE SELECTION CHECKBOX IS OFFERED ONLY FOR A PRICED CARD whose allowed set
 * includes a bulk-eligible action. An unpriced card (`exposureCents === null`)
 * has no derivable exposure, so it cannot contribute to a total anyone can type
 * and confirm (C-5) — it is decided one at a time.
 *
 * C-8: imports the zero-server-import contract modules and `@/lib/money`
 * (which imports nothing) — never `@/lib/inbox/read`.
 *
 * R13 — "PRIOR DECISIONS (LEGACY)". There is no detail sheet in this release
 * (see `inbox-surface.tsx`'s own comment on that), so the archive lookup is a
 * disclosure on the card itself rather than a second surface. It fetches
 * nothing until expanded (`useLegacyDecisions`'s `enabled` gate) — a page of 25
 * cards must not fire 25 archive reads nobody asked for.
 */
import { useState } from "react";
import {
  ArrowRight,
  ArrowSquareOut,
  Buildings,
  CaretDown,
  CaretRight,
  CheckCircle,
  Envelope,
  Eye,
  FileText,
  Lightning,
  Sparkle,
} from "@/components/kit/icons";
import { Badge } from "@/components/kit/badge";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Button } from "@/components/kit/button";
import { formatUSD } from "@/lib/money";
import { findInboxAction } from "@/lib/inbox/actions/catalog";
import { UNPRICED_REASON, type InboxListItem } from "@/lib/inbox/list-types";
import {
  inboxAgentLabel,
  inboxAutomationCopy,
  inboxEntityLabel,
  inboxExposureBasisLabel,
  inboxKindPresentation,
} from "@/lib/inbox/presentation";
import { inboxRelativeTime } from "@/lib/inbox/view-model";
import { useLegacyDecisions } from "@/lib/hooks/use-legacy-decisions";
import { InboxCardActions } from "./inbox-card-actions";

function stateVariant(state: string): "neutral" | "warning" | "info" | "success" {
  if (state === "Blocked") return "warning";
  if (state === "Processing") return "info";
  if (state === "Resolved") return "success";
  return "neutral";
}

/** Can this card be a member of a batch? It needs a derivable exposure (so it
 *  can be part of a typed total) AND a server-allowed action the catalog marks
 *  `bulkEligible`. Both halves are read from data, never hardcoded. */
export function isInboxCardBatchable(item: InboxListItem): boolean {
  return (
    item.exposureCents !== null &&
    item.allowedActions.some((id) => findInboxAction(id)?.bulkEligible === true)
  );
}

export function InboxCard({
  item,
  now,
  selected = false,
  onSelectedChange,
}: {
  item: InboxListItem;
  now: Date;
  selected?: boolean;
  onSelectedChange?: (next: boolean) => void;
}) {
  const priced = item.exposureCents !== null;
  const batchable = onSelectedChange !== undefined && isInboxCardBatchable(item);
  const presentation = inboxKindPresentation(item.kind, item.entityId);
  const intelligence = item.intelligence;
  return (
    <Card className="gap-0 overflow-hidden border-border/70 bg-card p-0 shadow-sm transition-shadow hover:shadow-md">
      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_220px] lg:p-6">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-start gap-3">
          {batchable && (
            <Checkbox
              checked={selected}
              onCheckedChange={(next) => onSelectedChange?.(next === true)}
                aria-label={`Select ${presentation.title} for a batch`}
                className="mt-1"
            />
          )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  {presentation.eyebrow}
                </p>
                <Badge variant="outline">{inboxAgentLabel(item.sourceAgent)}</Badge>
                {item.priorityTier !== "Review" && (
                  <Badge variant={item.priorityTier === "Pipeline" ? "warning" : "neutral"}>
                    {item.priorityTier === "Pipeline" ? "System alert" : item.priorityTier}
                  </Badge>
                )}
                <Badge variant={stateVariant(item.state)}>{item.state}</Badge>
              </div>
              <h2 className="mt-2 text-lg font-semibold leading-tight tracking-tight text-foreground sm:text-xl">
                {presentation.title}
              </h2>
            </div>
          </div>

          <div className="rounded-xl border border-border/80 bg-muted/15 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-foreground">
                Do next
              </p>
              {intelligence?.recommendedActionId !== null && intelligence !== null && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                  <Sparkle aria-hidden="true" /> Recommended action highlighted
                </span>
              )}
            </div>
            <div className="mt-2.5">
              <InboxCardActions
                item={item}
                recommendedActionId={intelligence?.recommendedActionId ?? null}
              />
              {item.allowedActions.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  No decision is currently available from this state.
                </p>
              )}
            </div>
            {item.sourceLinks.length > 0 && (
              <div className="mt-3 border-t pt-3">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Source records
                </p>
                <div className="flex flex-wrap gap-2">
                  {item.sourceLinks.map((link) => (
                    <Button
                      key={`${link.kind}:${link.href}`}
                      size="sm"
                      variant="outline"
                      href={link.href}
                      target={link.kind === "document" ? "_blank" : undefined}
                      rel={link.kind === "document" ? "noopener noreferrer" : undefined}
                      title={link.label}
                    >
                      <SourceLinkIcon kind={link.kind} />
                      <span className="max-w-64 truncate">{link.label}</span>
                      {link.kind === "document" ? (
                        <ArrowSquareOut aria-hidden="true" />
                      ) : (
                        <ArrowRight aria-hidden="true" />
                      )}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {intelligence !== null ? (
            <div className="rounded-xl border border-primary/20 bg-primary/[0.045] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
                  <Sparkle aria-hidden="true" /> AI triage
                </span>
                <Badge variant={intelligence.attention === "act_now" ? "warning" : "info"}>
                  {attentionLabel(intelligence.attention)}
                </Badge>
                <span className="text-[11px] text-muted-foreground">
                  {intelligence.confidence} confidence
                </span>
              </div>
              <p className="mt-2 text-sm font-medium leading-6 text-foreground">
                {intelligence.summary}
              </p>
              <div className="mt-2 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                <Lightning className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                <p><span className="font-medium text-foreground">Suggested next step:</span> {intelligence.whyNow}</p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border bg-muted/30 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                <Eye aria-hidden="true" /> Detected from current records
              </div>
              <p className="mt-2 text-sm leading-6 text-foreground">{item.reasonCode}</p>
            </div>
          )}

          {intelligence !== null && (
            <div>
              <p className="text-xs font-medium text-muted-foreground">Detection details</p>
              <p className="mt-1 text-sm text-foreground">{item.reasonCode}</p>
            </div>
          )}

          {item.blockedReason !== null && (
            <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
              Blocked: {item.blockedReason}
            </p>
          )}

        </div>

        <aside className="rounded-xl border bg-muted/20 p-4 lg:self-start">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Decision exposure
          </p>
          {priced ? (
            <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-foreground">
              {formatUSD(item.exposureCents)}
            </p>
          ) : (
            <p className="mt-2 text-base font-semibold text-foreground">Needs facts</p>
          )}
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {priced
              ? `${inboxExposureBasisLabel(item.exposureBasis)} basis`
              : UNPRICED_REASON[item.exposureBasis]}
          </p>
          <div className="mt-4 space-y-2 border-t pt-3 text-xs text-muted-foreground">
            <p>Seen {inboxRelativeTime(item.firstSeenAt, now)}</p>
            {item.reopenedCount > 0 && <p>Reopened {item.reopenedCount}× after re-check</p>}
            <p className="truncate" title={`Internal record: ${item.entityType} · ${item.entityId}`}>
              {inboxEntityLabel(item.entityType, item.entityId)}
            </p>
          </div>
        </aside>
      </div>

      <div className="border-t bg-muted/20 px-5 py-3 lg:px-6">
        <div className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
          <CheckCircle className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
          <p>
            <span className="font-medium text-foreground">Keeps itself current.</span>{" "}
            {inboxAutomationCopy(item.sourceAgent)}
          </p>
        </div>
        <LegacyDecisionsDisclosure entityType={item.entityType} entityId={item.entityId} />
      </div>
    </Card>
  );
}

function attentionLabel(attention: "act_now" | "review" | "watch"): string {
  if (attention === "act_now") return "Act now";
  if (attention === "watch") return "Monitoring";
  return "Review";
}

function SourceLinkIcon({ kind }: { kind: "billing" | "email" | "document" }) {
  if (kind === "billing") return <Buildings aria-hidden="true" />;
  if (kind === "email") return <Envelope aria-hidden="true" />;
  return <FileText aria-hidden="true" />;
}

/**
 * The R13 "prior decisions (legacy)" disclosure. Collapsed by default; the
 * toggle itself is always drawable (a card cannot know whether the archive
 * holds anything for it without asking), but the CONTENT below it renders only
 * once a fetch has actually returned rows — an expand with nothing behind it
 * shows a one-line "no prior decisions" answer rather than a hollow panel.
 */
function LegacyDecisionsDisclosure({
  entityType,
  entityId,
}: {
  entityType: string;
  entityId: string;
}) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, error } = useLegacyDecisions(entityType, entityId, open);

  return (
    <div className="pt-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-6 px-1 text-xs text-muted-foreground"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
      >
        {open ? <CaretDown /> : <CaretRight />}
        Prior decisions (legacy)
      </Button>
      {open && (
        <div className="mt-1 space-y-1.5 border-l pl-3">
          {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
          {error !== null && error !== undefined && (
            <p className="text-xs text-warning">Could not load legacy decisions.</p>
          )}
          {data !== undefined && data.decisions.length === 0 && (
            <p className="text-xs text-muted-foreground">No prior decisions in the archive.</p>
          )}
          {data?.decisions.map((decision) => (
            <div key={decision.id} className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{decision.actionType}</span>
              {" — "}
              <Badge variant="outline">{decision.status}</Badge>
              {decision.decidedBy !== null && <span> · by {decision.decidedBy}</span>}
              {decision.decidedAt !== null && (
                <span> · {new Date(decision.decidedAt).toLocaleString()}</span>
              )}
              {decision.outcome !== null && <span> · outcome: {decision.outcome}</span>}
              {decision.payloadHighlight !== null && (
                <p className="truncate text-muted-foreground/80">{decision.payloadHighlight}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
