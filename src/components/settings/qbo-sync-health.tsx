"use client";

import { ArrowClockwise, Warning } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { Badge } from "@/components/kit/badge";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { useConfirm } from "@/components/kit/confirm";
import { toast } from "@/components/kit/toast";
import {
  useQboSyncHealth,
  useQboRetry,
  useQboResetRefs,
  type QboSyncHealthInvoiceRow,
  type QboSyncHealthBillRow,
} from "@/lib/hooks/use-qbo-health";

const QBO_MAX_ATTEMPTS = 5;

/** Truncate a long QBO error string for the row; full text lives in the title
 *  attr so nothing is actually lost, just visually collapsed. */
function truncateError(message: string, max = 80): string {
  return message.length > max ? `${message.slice(0, max - 1)}…` : message;
}

/** One triage row shared by the invoice and bill sections — same layout, just
 *  a different human identifier + retry entity. Not a DataTable: this is a
 *  ≤100-row triage list (per sync-health.ts's SYNC_HEALTH_TAKE cap), not a
 *  sortable/paginated grid. */
function SyncHealthRow({
  label,
  qboLastError,
  qboAttempts,
  deadLettered,
  onRetry,
  retrying,
}: {
  label: string;
  qboLastError: string | null;
  qboAttempts: number;
  deadLettered: boolean;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 border-b last:border-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-foreground truncate">{label}</span>
          <Badge variant={deadLettered ? "error" : "warning"}>
            {deadLettered ? "needs retry" : `${qboAttempts}/${QBO_MAX_ATTEMPTS}`}
          </Badge>
        </div>
        {qboLastError && (
          <p
            className="text-xs text-muted-foreground truncate mt-0.5"
            title={qboLastError}
          >
            {truncateError(qboLastError)}
          </p>
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={onRetry}
        isLoading={retrying}
        disabled={retrying}
        aria-label={`Retry ${label}`}
        className="shrink-0"
      >
        <ArrowClockwise weight="bold" />
        Retry
      </Button>
    </div>
  );
}

/**
 * QBO sync health card (P2-4). Sits directly below QboSection on the
 * Settings → API & Integrations tab (same owner/admin gate, inherited from
 * the tab). Surfaces invoices/statements whose last push to QuickBooks
 * failed, split by entity, each with attempts/dead-letter state and a manual
 * retry, plus an org-wide "reset refs" recovery action.
 *
 * ZERO-NOISE RENDER RULE: a healthy or dormant org sees NO card at all — we
 * render null when QBO isn't configured for this deployment, or when there
 * is nothing to triage (both lists empty and deadLettered === 0). This is a
 * triage surface, not a status dashboard: showing an empty "Sync health: all
 * good!" card on every org, every day, would just be noise on a tab that's
 * already dense (API vault + QboSection + this).
 */
export function QboSyncHealthSection() {
  const { data, isLoading, error, refetch } = useQboSyncHealth();
  const confirm = useConfirm();
  const retryMutation = useQboRetry();
  const resetRefsMutation = useQboResetRefs({
    onSuccess: (result) => {
      toast.success(`Cleared ${result.cleared} cached refs.`);
    },
  });

  if (isLoading) {
    return <BlockSkeleton className="h-40" />;
  }

  if (error) {
    return <QueryError message={error.message} onRetry={() => refetch()} />;
  }

  if (!data) return null;

  // Dormant/healthy org: no card at all (see doc comment above).
  const { configured, invoices, bills, counts } = data;
  if (!configured) return null;
  if (invoices.length === 0 && bills.length === 0 && counts.deadLettered === 0) {
    return null;
  }

  const handleRetry = (entity: "invoice" | "bill", id: string) => {
    retryMutation.mutate({ entity, id });
  };

  const handleResetRefs = async () => {
    const ok = await confirm({
      title: "Reset QBO references?",
      body: "Clears cached QuickBooks item/account/class pointers, forcing re-resolution on the next push. Use this after renaming or deleting those objects in QuickBooks.",
      confirmLabel: "Reset refs",
    });
    if (!ok) return;
    resetRefsMutation.mutate();
  };

  const invoiceLabel = (row: QboSyncHealthInvoiceRow) =>
    row.loadNumber ?? row.customerName;
  const billLabel = (row: QboSyncHealthBillRow) =>
    row.statementNumber != null
      ? `Statement #${row.statementNumber} · ${row.driverName}`
      : row.driverName;

  return (
    <div className="space-y-3 p-6 bg-muted/50 rounded-xl border text-left">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-foreground">Sync health</h4>
          <p className="text-xs text-muted-foreground mt-1">
            {counts.invoiceErrors} invoice errors · {counts.billErrors} bill errors ·{" "}
            {counts.deadLettered} dead-lettered
          </p>
        </div>
        <Warning className="w-5 h-5 text-warning shrink-0" weight="fill" />
      </div>

      {invoices.length > 0 && (
        <div>
          <h5 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground mb-1">
            Invoices
          </h5>
          <div>
            {invoices.map((row) => (
              <SyncHealthRow
                key={row.id}
                label={invoiceLabel(row)}
                qboLastError={row.qboLastError}
                qboAttempts={row.qboAttempts}
                deadLettered={row.deadLettered}
                onRetry={() => handleRetry("invoice", row.id)}
                retrying={
                  retryMutation.isPending &&
                  retryMutation.variables?.entity === "invoice" &&
                  retryMutation.variables?.id === row.id
                }
              />
            ))}
          </div>
        </div>
      )}

      {bills.length > 0 && (
        <div>
          <h5 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground mb-1">
            Statements
          </h5>
          <div>
            {bills.map((row) => (
              <SyncHealthRow
                key={row.id}
                label={billLabel(row)}
                qboLastError={row.qboLastError}
                qboAttempts={row.qboAttempts}
                deadLettered={row.deadLettered}
                onRetry={() => handleRetry("bill", row.id)}
                retrying={
                  retryMutation.isPending &&
                  retryMutation.variables?.entity === "bill" &&
                  retryMutation.variables?.id === row.id
                }
              />
            ))}
          </div>
        </div>
      )}

      <div className="pt-1">
        <Button
          variant="outline"
          size="sm"
          onClick={handleResetRefs}
          isLoading={resetRefsMutation.isPending}
          disabled={resetRefsMutation.isPending}
        >
          Reset QBO references
        </Button>
      </div>
    </div>
  );
}
