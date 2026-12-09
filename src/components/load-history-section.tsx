"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { CaretDown } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { relativeTime, summarizeAuditChanges } from "@/lib/audit-summary";
import { cn } from "@/lib/utils";

export { relativeTime, summarizeAuditChanges } from "@/lib/audit-summary";

export type AuditEntry = {
  id: string;
  action: string;
  userEmail: string | null;
  role: string | null;
  changes: string | null;
  createdAt: string;
};

function auditUrl(entityType: "Load" | "Financials", entityId: string): string {
  return `/api/audit?entityType=${entityType}&entityId=${encodeURIComponent(entityId)}`;
}

export async function readLoadHistory(loadId: string, financialsId?: string | null): Promise<AuditEntry[]> {
  // Telegram legacy writers used loadId for entityType=Financials; web writers
  // use Financials.id. Read both during compatibility and dedupe by AuditLog.id.
  const targets = [auditUrl("Load", loadId), auditUrl("Financials", loadId)];
  if (financialsId && financialsId !== loadId) targets.push(auditUrl("Financials", financialsId));
  const groups = await Promise.all(targets.map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Failed to load history");
    return response.json() as Promise<AuditEntry[]>;
  }));
  const unique = new Map<string, AuditEntry>();
  for (const entry of groups.flat()) unique.set(entry.id, entry);
  return [...unique.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function focusHistoryTarget(
  section: Pick<HTMLElement, "scrollIntoView"> | null,
  trigger: Pick<HTMLButtonElement, "focus"> | null
): void {
  section?.scrollIntoView({ block: "start", behavior: "smooth" });
  trigger?.focus({ preventScroll: true });
}

export function LoadHistorySection({
  loadId,
  financialsId,
  autoOpen = false,
}: {
  loadId: string;
  financialsId?: string | null;
  autoOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(autoOpen);
  const sectionRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (!autoOpen) return;
    const frame = requestAnimationFrame(() => focusHistoryTarget(sectionRef.current, triggerRef.current));
    return () => cancelAnimationFrame(frame);
  }, [autoOpen]);
  const { data, isLoading, isError, refetch } = useQuery<AuditEntry[]>({
    queryKey: ["audit", "load", loadId, financialsId ?? null],
    queryFn: () => readLoadHistory(loadId, financialsId),
    enabled: open,
  });

  return (
    <div ref={sectionRef} className="scroll-mt-4 space-y-3">
      <Button
        ref={triggerRef}
        onClick={() => setOpen((current) => !current)}
        variant="ghost"
        className="h-auto w-full justify-between px-0 text-xs font-semibold uppercase tracking-wide text-foreground hover:bg-transparent"
        aria-expanded={open}
      >
        History
        <CaretDown className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-180")} weight="bold" />
      </Button>
      {open && (isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((index) => <div key={index} className="h-9 animate-pulse rounded-md bg-muted/60" />)}
        </div>
      ) : isError ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5">
          <span className="text-sm text-danger">Couldn&apos;t load history.</span>
          <Button onClick={() => void refetch()} variant="ghost" className="h-auto px-0 text-xs text-danger hover:bg-transparent hover:underline">
            Retry
          </Button>
        </div>
      ) : !data?.length ? (
        <p className="text-sm text-muted-foreground">No recorded changes.</p>
      ) : (
        <div className="divide-y rounded-md border">
          {data.map((entry) => {
            const summary = summarizeAuditChanges(entry.changes);
            return (
              <div key={entry.id} className="space-y-0.5 px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{entry.action}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(entry.createdAt)}</span>
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {entry.userEmail ?? "system"}{entry.role ? ` · ${entry.role}` : ""}
                </div>
                {summary ? <div className="truncate text-xs text-muted-foreground">{summary}</div> : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
