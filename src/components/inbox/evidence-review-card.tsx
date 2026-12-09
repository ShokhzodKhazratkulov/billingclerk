"use client";

import { ArrowRight, ArrowSquareOut, CheckCircle, Envelope, Robot } from "@/components/kit/icons";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { formatUSD } from "@/lib/money";
import type { EvidenceQueueRow, EvidenceQueueStatus } from "@/lib/hooks/use-recon-agent";

export const STATUS_LABEL: Record<EvidenceQueueStatus, string> = {
  matched: "Matched",
  unmatched: "Unmatched",
  held: "On hold",
  consumed: "Applied",
  not_billing: "Not billing",
  source_unavailable: "Source unavailable",
  needs_review: "Needs review",
  expired: "Expired unreviewed",
};

export const STATUS_VARIANT: Record<
  EvidenceQueueStatus,
  "success" | "warning" | "error" | "info"
> = {
  matched: "success",
  consumed: "info",
  not_billing: "info",
  source_unavailable: "info",
  unmatched: "warning",
  held: "warning",
  needs_review: "warning",
  expired: "error",
};

export function EvidenceReviewCard({ row }: { row: EvidenceQueueRow }) {
  const title = row.payerLabel ?? row.subject ?? "Collected email needs extraction";
  const isResolved =
    row.status === "matched" ||
    row.status === "consumed" ||
    row.status === "not_billing" ||
    row.status === "source_unavailable";
  const extractionLabel =
    row.parsedBy === "llm-fallback"
      ? "AI-assisted extraction"
      : row.parsedBy?.startsWith("adapter:")
        ? "Known document format"
        : "No payment line";
  return (
    <Card className="gap-0 overflow-hidden p-0 shadow-sm">
      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_190px] lg:p-6">
        <div className="min-w-0 space-y-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={STATUS_VARIANT[row.status]}>{STATUS_LABEL[row.status]}</Badge>
              <Badge variant="outline">{evidenceMethodLabel(row.method)}</Badge>
              <span className="text-xs text-muted-foreground">
                {new Date(row.receivedAt).toLocaleString()}
              </span>
            </div>
            <h3 className="mt-2 truncate text-lg font-semibold text-foreground" title={title}>
              {title}
            </h3>
            <p className="mt-1 truncate text-sm text-muted-foreground">
              {row.sender ?? "Sender not stored"}
              {row.claimedRef ? ` · ref ${row.claimedRef}` : ""}
            </p>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <Signal
              label="Extraction"
              value={extractionLabel}
              tone={row.parsedBy === "llm-fallback" ? "info" : "neutral"}
            />
            <Signal
              label="Original"
              value={row.hasOriginal ? "Ready to open" : "Unavailable"}
              tone={row.hasOriginal ? "success" : "warning"}
            />
            <Signal
              label="Payment date"
              value={dateSignal(row)}
              tone={row.datePlausibility === "implausible" ? "warning" : "neutral"}
            />
            <Signal
              label="Match"
              value={row.linkedLoadNumber ? `Load ${row.linkedLoadNumber}` : STATUS_LABEL[row.status]}
              tone={isResolved ? "success" : "warning"}
            />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              Quick actions
            </p>
            <div className="flex flex-wrap gap-2">
              {row.billingHref && (
                <Button size="sm" href={row.billingHref}>
                  <ArrowRight aria-hidden="true" />
                  {row.linkedLoadNumber ? `Open load ${row.linkedLoadNumber}` : "Open in Billing"}
                </Button>
              )}
              {row.emailHref && (
                <Button size="sm" href={row.emailHref} variant={row.billingHref ? "outline" : "default"}>
                  <Envelope aria-hidden="true" /> Open source email
                </Button>
              )}
              {row.originalHref && (
                <Button
                  size="sm"
                  href={row.originalHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant={row.billingHref || row.emailHref ? "outline" : "default"}
                >
                  <ArrowSquareOut aria-hidden="true" /> Inspect original
                </Button>
              )}
              {!isResolved && (
                <Button size="sm" href="/decisions?workstream=payment" variant="outline">
                  Review payment decisions
                </Button>
              )}
              {isResolved && !row.linkedLoadNumber && (
                <span className="text-xs text-muted-foreground">No human action is required.</span>
              )}
            </div>
          </div>
        </div>

        <aside className="rounded-xl border bg-muted/20 p-4 lg:self-start">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Extracted amount
          </p>
          {row.amountCents === null ? (
            <p className="mt-2 text-base font-semibold text-foreground">No amount</p>
          ) : (
            <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-foreground">
              {formatUSD(row.amountCents)}
            </p>
          )}
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            {row.amountCents === null
              ? "No amount was found; it is never treated as $0."
              : "Amount read from the stored source."}
          </p>
        </aside>
      </div>

      <div className="border-t bg-muted/20 px-5 py-3 lg:px-6">
        <div className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
          {isResolved ? (
            <CheckCircle className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
          ) : (
            <Robot className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
          )}
          <p>
            <span className="font-medium text-foreground">
              {isResolved ? "Checks completed." : "Keeps itself current."}
            </span>{" "}
            {evidenceAutomationCopy(row.status)}
          </p>
        </div>
      </div>
    </Card>
  );
}

function Signal({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "neutral" | "success" | "warning" | "info";
}) {
  const toneClass =
    tone === "success"
      ? "border-success/20 bg-success-bg"
      : tone === "warning"
        ? "border-warning/25 bg-warning-bg"
        : tone === "info"
          ? "border-primary/20 bg-primary/[0.05]"
          : "bg-muted/30";
  return (
    <div className={`rounded-lg border px-3 py-2 ${toneClass}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 truncate text-xs font-medium text-foreground" title={value}>
        {value}
      </p>
    </div>
  );
}

function dateSignal(row: EvidenceQueueRow): string {
  if (row.datePlausibility === "implausible") return "Suspect—held";
  if (row.evidenceDate === null) return "Not claimed";
  return new Date(row.evidenceDate).toLocaleDateString(undefined, { timeZone: "UTC" });
}

function evidenceAutomationCopy(status: EvidenceQueueStatus): string {
  if (status === "matched") {
    return "Reference, payer, and amount linked this evidence; current Billing facts remain the authority.";
  }
  if (status === "consumed") {
    return "The payment decision was applied and this source is complete.";
  }
  if (status === "not_billing") {
    return "A user classified this evidence as unrelated to Billing. It remains available for audit and is excluded from payment decisions.";
  }
  if (status === "source_unavailable") {
    return "The original source cannot be verified. This legacy record is retained for audit but excluded from the decision queue and exposure.";
  }
  if (status === "expired") {
    return "This was never reviewed before expiry, so it remains visible as an exception.";
  }
  if (status === "needs_review") {
    return "Extraction yielded no payment line, so automation paused instead of inventing one.";
  }
  return "Payment matching rechecks payer, reference, amount, and date; an ambiguous result never books money.";
}

export function evidenceMethodLabel(method: string | null): string {
  switch (method) {
    case "email":
      return "Gmail message";
    case "email-attachment":
      return "Gmail attachment";
    case "manual-paste":
      return "Pasted evidence";
    case "reply-claim":
      return "Broker reply";
    default:
      return method ?? "Source unknown";
  }
}
