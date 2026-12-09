"use client";

/**
 * R12 — the unparsed-format adapter backlog panel (/decisions/evidence). Zero-yield
 * `recon_needs_review` cards grouped by sender domain — this IS the adapter backlog: a
 * repeated domain here is a real payer whose remittance format has no adapter yet. See
 * evidence-backlog.ts for the data source and why it isn't GmailReconIngestion.
 *
 * ADVERSARIAL-REVIEW FIX (finding 1, HIGH): still-open and auto-expired-unreviewed cards
 * are shown as SEPARATE counts per domain (never summed into one number that could read
 * as "handled") — a live measurement found 167 auto-expired cards whose domains were the
 * exact payers the $23,700 audit finding named, and they were previously invisible here.
 */
import { Card } from "@/components/kit/card";
import { Badge } from "@/components/kit/badge";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { useEvidenceBacklog } from "@/lib/hooks/use-recon-evidence-queue";

function oldestAgeLabel(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "1 day";
  return `${days} days`;
}

export function EvidenceBacklogPanel() {
  const { data, isLoading, error, refetch } = useEvidenceBacklog();
  const groups = data?.groups ?? [];

  return (
    <Card className="p-4 space-y-3">
      <div>
        <h2 className="text-sm font-semibold text-foreground">Unparsed-format backlog</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Payment emails that could not be read confidently, grouped by sender domain.
          The largest groups show which formats are most valuable to teach next.
        </p>
      </div>
      {isLoading ? (
        <TableSkeleton rows={4} cols={3} />
      ) : error ? (
        <QueryError message={error.message} onRetry={() => void refetch()} />
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted-foreground py-6 text-center">
          No unread payment-email formats need attention.
        </p>
      ) : (
        <ul className="divide-y">
          {groups.map((g) => (
            <li key={g.domain} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground truncate">{g.domain}</div>
                {g.sampleSubject && (
                  <div className="text-xs text-muted-foreground truncate" title={g.sampleSubject}>
                    {g.sampleSubject}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  oldest {oldestAgeLabel(g.oldestReceivedAt)}
                </span>
                {g.openCount > 0 && (
                  <Badge variant="warning" title="Still open">
                    {g.openCount} open
                  </Badge>
                )}
                {g.expiredCount > 0 && (
                  <Badge variant="error" title="Aged out — no human ever reviewed these">
                    {g.expiredCount} expired
                  </Badge>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
