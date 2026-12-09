"use client";

/** Lazy accident-register section for one load. The query is disabled until
 * expanded, matching the neighboring Inspections and Claims sections. */
import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { CaretDown } from "@/components/kit/icons";
import { canWriteAccidents } from "@/lib/accidents/permissions";
import {
  dotRecordableDisplay,
  occurredDisplay,
} from "@/lib/accidents/register-view";
import { useAccidents } from "@/lib/hooks/use-accidents";
import { useMe } from "@/lib/hooks/use-me";
import { cn } from "@/lib/utils";

export function LoadDrawerAccidents({ loadId }: { loadId: string }) {
  const [open, setOpen] = React.useState(false);
  const { data: me } = useMe();
  const query = useAccidents({ loadId, includeArchived: false, take: 100 }, { enabled: open });

  return (
    <div className="space-y-3">
      <Button
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-controls="load-drawer-accident-content"
        variant="ghost"
        className="h-auto w-full justify-between px-0 text-xs font-semibold uppercase tracking-wide text-foreground hover:bg-transparent"
      >
        Accidents
        <CaretDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", open && "rotate-180")} weight="bold" />
      </Button>
      {open ? (
        <div id="load-drawer-accident-content">
        {query.isLoading ? <div className="h-14 animate-pulse rounded-md bg-muted/60" />
          : query.error ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5">
              <span className="text-sm text-danger">Couldn&apos;t load accidents.</span>
              <Button onClick={() => void query.refetch()} variant="ghost" className="h-auto shrink-0 px-0 text-xs font-medium text-danger hover:bg-transparent hover:underline">Retry</Button>
            </div>
          ) : (
            <div className="space-y-2" data-testid="load-drawer-accidents">
              {(query.data?.items ?? []).length ? (
                <ul className="space-y-1">
                  {query.data!.items.map((row) => (
                    <li key={row.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                      <div className="min-w-0">
                        <Link href={`/safety/accidents?accident=${encodeURIComponent(row.id)}`} className="font-medium hover:underline">{row.accidentNumber}</Link>
                        <p className="text-xs text-muted-foreground">{occurredDisplay(row)}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={dotRecordableDisplay(row) === "DOT recordable" ? "error" : "neutral"}>{dotRecordableDisplay(row)}</Badge>
                        {row.claimCount ? <Badge variant="info">{row.claimCount} claim{row.claimCount === 1 ? "" : "s"}</Badge> : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">No accidents recorded on this load.</p>}
              {canWriteAccidents(me?.role) ? <Button href={`/safety/accidents?loadId=${encodeURIComponent(loadId)}&new=1`} variant="outline" size="sm">Record accident</Button> : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
