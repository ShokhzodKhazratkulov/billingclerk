"use client";

/**
 * Load drawer — "Claims" section (SAF-4a, spec §4.1). Reads the read-time
 * aggregate `GET /api/claims?loadId=` (`loadSummary`, D-1 — never a derived
 * Load.claimCents) plus the per-claim rows. Lazy like the Inspections
 * section: the fetch fires only once expanded. `approvedCents: null` renders
 * the words "Not adjudicated" (C-5), never $0.00.
 */
import * as React from "react";
import Link from "next/link";
import { CaretDown } from "@/components/kit/icons";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { NOT_ADJUDICATED_LABEL, adjudicationDisplay, claimStatusLabel, claimStatusTone, claimTypeLabel } from "@/lib/claims/claim-view";
import { canWriteClaims } from "@/lib/claims/claim-permissions";
import { useClaims } from "@/lib/hooks/use-claims";
import { useMe } from "@/lib/hooks/use-me";

export function LoadDrawerClaims({ loadId }: { loadId: string }) {
  const [open, setOpen] = React.useState(false);
  const { data: me } = useMe();
  const { data, isLoading, isError, refetch } = useClaims({ loadId }, { enabled: open });
  const summary = data?.loadSummary;

  return (
    <div className="space-y-3">
      <Button
        onClick={() => setOpen((o) => !o)}
        variant="ghost"
        className="w-full h-auto justify-between px-0 text-xs font-semibold text-foreground uppercase tracking-wide hover:bg-transparent"
      >
        Claims
        <CaretDown className={cn("w-3.5 h-3.5 text-muted-foreground transition-transform", open && "rotate-180")} weight="bold" />
      </Button>
      {open &&
        (isLoading ? (
          <div className="h-14 rounded-md bg-muted/60 animate-pulse" />
        ) : isError ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5">
            <span className="text-sm text-danger">Couldn&apos;t load claims.</span>
            <Button onClick={() => void refetch()} variant="ghost" className="h-auto shrink-0 px-0 text-xs font-medium text-danger hover:bg-transparent hover:underline">
              Retry
            </Button>
          </div>
        ) : (
          <div className="space-y-2" data-testid="load-drawer-claims">
            {summary ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant={summary.liveCount > 0 ? "info" : "neutral"}>
                  {summary.liveCount} live claim{summary.liveCount === 1 ? "" : "s"}
                </Badge>
                <span>Claimed {formatUSD(summary.claimedCents)}</span>
                <span>
                  · Adjudicated{" "}
                  {summary.approvedCents === null ? NOT_ADJUDICATED_LABEL : formatUSD(summary.approvedCents)}
                </span>
              </div>
            ) : null}
            {(data?.items ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No claims filed on this load.</p>
            ) : (
              <ul className="space-y-1">
                {data!.items.map((row) => {
                  const adjudication = adjudicationDisplay(row.approvedAmountCents);
                  return (
                    <li key={row.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                      <div className="min-w-0">
                        <Link href={`/claims/${encodeURIComponent(row.id)}`} className="font-medium hover:underline">
                          {row.claimNumber}
                        </Link>
                        <span className="ml-2 text-xs text-muted-foreground">{claimTypeLabel(row.claimType)}</span>
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="tabular-nums">{formatUSD(row.claimedAmountCents)}</span>
                        <span className="text-muted-foreground">
                          {adjudication.kind === "amount" ? adjudication.label : NOT_ADJUDICATED_LABEL}
                        </span>
                        <Badge variant={claimStatusTone(row.status)}>{claimStatusLabel(row.status)}</Badge>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {canWriteClaims(me?.role) ? (
              <Button href={`/claims?loadId=${encodeURIComponent(loadId)}&new=1`} variant="outline" size="sm">
                New claim
              </Button>
            ) : null}
          </div>
        ))}
    </div>
  );
}
