"use client";

/**
 * Driver settlement statements UI (P1). Lets the owner pick a driver + period,
 * preview the auto-assembled statement (delivered-load pay − deductions/advances
 * = payable), add manual adjustments, save it, and record the payout. Answers
 * "what do I owe driver X this period" — previously impossible in the product.
 *
 * Talks to /api/settlements (POST preview → POST create → PATCH pay). All money
 * is integer cents from the server; formatUSD renders it.
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUrlState, stringCodec } from "@/lib/hooks/use-url-state";
import { settlementDateCodec, settlementPeriodDefaults } from "@/lib/settlement-date-codec";
import { toast } from "@/components/kit/toast";
import { Card } from "@/components/kit/card";
import { PageHeader } from "@/components/kit/page-header";
import { Input } from "@/components/kit/input";
import { Button } from "@/components/kit/button";
import { DataTable } from "@/components/kit/data-table";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { useConfirm } from "@/components/kit/confirm";
import { formatUSD } from "@/lib/money";
import { useDrivers } from "@/lib/hooks/use-loads";
import { invalidateSettlementCaches } from "@/lib/hooks/settlement-keys";
import { DeductionManager } from "@/components/deduction-manager";
import { Chip, CheckList, Pill, ActivePillRow, ClearAllButton, FilterBarRoot } from "@/components/kit/filter-bar";
import {
  type SettlementStatus,
  SETTLEMENT_STATUS_OPTIONS,
  EMPTY_SETTLEMENT_FILTERS,
  hasActiveSettlementFilters,
  applySettlementFilters,
  settlementStatusesCodec,
} from "@/lib/settlement-filters";
import {
  VoidDialog,
  settlementLoadCount,
  type Line,
  type Statement,
} from "@/components/settlement-preview";
import { useSettlementHistoryColumns } from "@/components/settlement-history-columns";
import { SettlementProposalDialog } from "@/components/settlement-proposal-dialog";
import { CodReconcileDialog, type UnreconciledCodLine } from "@/components/cod-reconcile-dialog";
// Re-exported for back-compat with anything importing Line/Statement from
// "@/components/settlements-section" (the pre-split location of these types).
export type { Line, Statement };

import { SettlementCreateWorkspace, type Adjustment } from "@/components/settlement-create-workspace";

export const SettlementsSection: React.FC = () => {
  // Shared ['drivers'] query — replaces a raw fetch that silently rendered an
  // empty driver picker on any error and never synced with the rest of the app.
  const { data: drivers = [] } = useDrivers();
  // Settlement finalize/void mutate Load.settledOnSettlementId and
  // DeductionPlan.appliedCents server-side (PATCH /api/settlements), but this
  // component talks to that endpoint via raw fetch + loadHistory(), not a
  // TanStack mutation — so those caches never invalidate on their own. transition()
  // invalidates them explicitly below (audit findings #11 + #25).
  const qc = useQueryClient();
  const [history, setHistory] = useState<Statement[]>([]);
  const [creating, setCreating] = useState(false);
  const [driverId, setDriverId] = useState("");
  // Default the period in the operation's New York business calendar. The
  // lazy initializers share one captured instant so a midnight render cannot
  // produce bounds derived from two different days.
  const [defaultPeriod] = useState(() => settlementPeriodDefaults());
  const [periodStart, setPeriodStart] = useState(defaultPeriod.periodStart);
  const [periodEnd, setPeriodEnd] = useState(defaultPeriod.periodEnd);

  // Deep-linkable builder state: ?driver / ?from / ?to mirror into the URL so a
  // settlement period is a shareable, refresh-proof link. driver stays out of
  // the URL when unset; from/to always carry (an explicit shared period). A
  // malformed date param decodes to null and the state keeps its default.
  useUrlState("driver", driverId || null, setDriverId, stringCodec);
  useUrlState("from", periodStart, setPeriodStart, settlementDateCodec);
  useUrlState("to", periodEnd, setPeriodEnd, settlementDateCodec);
  // History-table search + Status facet (P-BILLING.filters). Distinct URL keys
  // from the builder's ?driver/?from/?to above: `?hq=` / `?hstatus=` (the "h"
  // prefix — for "history" — namespaces them so this table's filters can never
  // collide with the builder's driver/period fields, which share this same
  // page). Replaces the DataTable's built-in (non-URL-synced) showSearch with a
  // controlled globalFilter, same pattern customers-section's `?cq=` uses.
  const [historyQuery, setHistoryQuery] = useState("");
  useUrlState("hq", historyQuery, setHistoryQuery, stringCodec);
  const [historyStatuses, setHistoryStatuses] = useState<SettlementStatus[]>([]);
  useUrlState("hstatus", historyStatuses, setHistoryStatuses, settlementStatusesCodec);
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [preview, setPreview] = useState<Statement | null>(null);
  const [loading, setLoading] = useState(false);
  // History-table loading/error, separate from `loading` above (which tracks
  // the preview/create builder actions, not this fetch).
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const confirm = useConfirm();
  // The statement pending a Void — drives the dedicated AlertDialog below
  // (window.prompt has no way to require a non-empty reason or show the money
  // summary, so Void gets its own dialog instead of useConfirm).
  const [voidTarget, setVoidTarget] = useState<Statement | null>(null);
  const [proposalTarget, setProposalTarget] = useState<Statement | null>(null);
  // COD reconcile — populated from the finalize 409, cleared once recorded.
  const [codTarget, setCodTarget] = useState<Statement | null>(null);
  const [codLines, setCodLines] = useState<UnreconciledCodLine[]>([]);
  // Double-submit guard for lifecycle transitions. The ref is the hard gate —
  // the columns useMemo freezes cell closures, so a state check alone would be
  // stale; the ref's identity survives every render. The state twin exists
  // only to repaint the disabled buttons (and is in the columns deps).
  const transitioningRef = useRef<string | null>(null);
  const [transitioningId, setTransitioningId] = useState<string | null>(null);
  // Driver-deductions slide-over. Opens seeded with the builder's current driver
  // so the owner manages the same driver they're about to settle.
  const [deductionsOpen, setDeductionsOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    setHistoryError(null);
    try {
      const res = await fetch("/api/settlements");
      if (!res.ok) {
        setHistoryError((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
        return;
      }
      setHistory(await res.json());
    } catch {
      setHistoryError("Network error. Check your connection and try again.");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // Derived default (not state-sync): the picker shows the first driver until
  // the user explicitly picks one. Deriving avoids a setState-in-effect and
  // means a background drivers refetch can never clobber an explicit pick.
  const effectiveDriverId = driverId || drivers[0]?.id || "";

  const addAdjustment = () => setAdjustments((a) => [...a, { kind: "deduction", label: "", amountCents: 0 }]);
  const updateAdjustment = (i: number, patch: Partial<Adjustment>) =>
    setAdjustments((a) => a.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
  const removeAdjustment = (i: number) => setAdjustments((a) => a.filter((_, idx) => idx !== i));

  async function runPreview() {
    if (!effectiveDriverId) { toast.error("Pick a driver first."); return; }
    // Pin the derived default into real state at the first money action: a
    // background drivers refetch could reorder the list and silently move
    // drivers[0] between Preview and Create — this statement picks WHO GETS
    // PAID, so the id is locked here (event-handler setState, lint-clean).
    if (!driverId) setDriverId(effectiveDriverId);
    setLoading(true);
    try {
      const res = await fetch("/api/settlements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driverId: effectiveDriverId, periodStart, periodEnd, adjustments, preview: true }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Preview failed");
      setPreview(await res.json());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  async function createStatement() {
    setLoading(true);
    try {
      const res = await fetch("/api/settlements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driverId: effectiveDriverId, periodStart, periodEnd, adjustments, preview: false,
          expectedEligibilityBasis: preview?.eligibilityBasis,
          expectedPreviewDigest: preview?.previewDigest,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Create failed");
      toast.success("Draft statement saved.");
      setCreating(false);
      setPreview(null);
      setAdjustments([]);
      await loadHistory();
      await invalidateSettlementCaches(qc);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  /** Drive a lifecycle transition (Finalize / Mark paid / Void). Surfaces the
   *  server's 409 message (illegal transition, already-settled load, etc.). */
  async function transition(id: string, status: "Finalized" | "Paid" | "Voided", voidReason?: string) {
    // Concurrent Finalize/Mark-paid/Void on the same statement is a money
    // operation racing itself — one transition at a time, period.
    if (transitioningRef.current) return;
    transitioningRef.current = id;
    setTransitioningId(id);
    try {
    const res = await fetch("/api/settlements", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, status, ...(voidReason ? { voidReason } : {}) }),
    });
    // COD gate: the server refuses to finalize while any COD line is
    // unreconciled and hands back the per-load cash figures. Open the reconcile
    // dialog instead of toasting — the owner records what came back, then
    // Finalize re-runs automatically.
    if (res.status === 409) {
      const body = await res.json().catch(() => null);
      if (body?.unreconciledCod?.length) {
        // Finalize is only reachable from a rendered history row, so the lookup
        // should always hit. Surface the server message rather than silently
        // no-op'ing if it ever doesn't — a money action that appears to do
        // nothing is the worst possible failure mode here.
        const target = history.find((row) => row.id === id) ?? null;
        if (!target) {
          toast.error(body.error ?? "Record the COD cash you collected before finalizing.");
          return;
        }
        setCodTarget(target);
        setCodLines(body.unreconciledCod);
        return;
      }
      toast.error(body?.error ?? `Failed to ${status.toLowerCase()}.`);
      return;
    }
    if (res.ok) {
      toast.success(
        status === "Finalized" ? "Finalized — loads locked to this statement." :
        status === "Paid" ? "Marked paid." : "Voided — loads released."
      );
      await loadHistory();
      // Finalize/Void both flip Load.settledOnSettlementId and
      // DeductionPlan.appliedCents server-side; Mark-paid touches neither, but
      // this success branch is shared across all three transitions, so
      // invalidate unconditionally (harmless no-op for Paid, cache-correctness
      // fix for Finalize/Void — audit #25 loads, #11 deduction balances).
      await invalidateSettlementCaches(qc);
    } else {
      toast.error((await res.json()).error ?? `Failed to ${status.toLowerCase()}.`);
    }
    } finally {
      transitioningRef.current = null;
      setTransitioningId(null);
    }
  }

  /** Finalize locks the statement's loads — irreversible-feeling enough that it
   *  needs a typed confirm showing exactly what money/loads are being locked,
   *  not a bare click. */
  async function onFinalize(s: Statement) {
    if (!s.id) return;
    const loadCount = s.loadCount ?? settlementLoadCount(s.lines);
    const ok = await confirm({
      title: `Finalize statement for ${s.driver?.name ?? "this driver"}?`,
      body:
        `Locks ${loadCount} load${loadCount === 1 ? "" : "s"} to this statement. ` +
        `Gross pay ${formatUSD(s.grossPayCents)}, withheld ${formatUSD(s.withheldCents)}, payable ${formatUSD(s.payableCents)}.`,
      confirmLabel: "Finalize",
      destructive: false,
    });
    if (ok) void transition(s.id, "Finalized");
  }

  // History search + Status facet applied on top of the fetched history — pure
  // predicate over data already in hand (lib/settlement-filters), no backend.
  // Same C-4 shape as dispatch/billing/customers: a memo over live query state,
  // never a useState snapshot of the filtered result.
  const visibleHistory = useMemo(
    () => applySettlementFilters(history, { query: historyQuery, statuses: historyStatuses }),
    [history, historyQuery, historyStatuses]
  );

  // Shared table columns for statement history. Payable sorts on raw cents; Period on
  // numeric start timestamp. `transition`/`onFinalize`/`setVoidTarget` are read
  // from closure for the actions.
  // Column defs live in settlement-history-columns.tsx (P-BILLING.filters
  // split, keeps this file under the ~600 LOC soft ceiling) — same
  // memoization contract as before (transitioningId is the only dep).
  const columns = useSettlementHistoryColumns({
    statements: history, transitioningId,
    onReviewProposals: (statement) => setProposalTarget(statement),
    onFinalize: (s) => void onFinalize(s),
    onMarkPaid: (id) => void transition(id, "Paid"),
    onVoidRequest: (s) => setVoidTarget(s),
  });

  return (
    <div className="space-y-4">
      <PageHeader
        title="Settlements"
        description="Review driver statements and payouts."
        actions={<Button onClick={() => setCreating(true)}>{preview || adjustments.length ? "Continue settlement" : "Create settlement"}</Button>}
      />

      {/* History — shared DataTable, newest period first.
          Search (?hq=) + Status facet (?hstatus=) are URL-synced and controlled
          — replaces the table's OLD built-in (non-URL-synced) showSearch, same
          controlled-globalFilter pattern customers-section's `?cq=` search
          uses. Distinct "h"-prefixed keys keep this from colliding with the
          builder's ?driver/?from/?to above. */}
      <div className="space-y-3">
        {/* Section landmark (color-depth sprint) — see the Preview heading above
            for the convention note. */}
        <h3 className="rounded-md bg-primary/5 px-2 py-1 text-sm font-semibold text-muted-foreground">Statement history</h3>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative max-w-sm flex-1 min-w-[200px]">
            <Input
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
              placeholder="Search driver, status, or statement…"
              aria-label="Search statement history"
            />
          </div>
          {/* FilterBarRoot even for a single chip: every filter surface exposes
              the same role="group" "Filters" landmark (AT + e2e scoping) — the
              engine's convention, not just multi-chip pages. */}
          <FilterBarRoot>
            <Chip label="Status" count={historyStatuses.length}>
              <CheckList
                options={SETTLEMENT_STATUS_OPTIONS.map((s) => ({ value: s, label: s }))}
                selected={historyStatuses}
                onToggle={(v) =>
                  setHistoryStatuses((cur) =>
                    cur.includes(v as SettlementStatus) ? cur.filter((x) => x !== v) : [...cur, v as SettlementStatus]
                  )
                }
                onClear={historyStatuses.length ? () => setHistoryStatuses([]) : undefined}
                empty="No statuses."
              />
            </Chip>
            {hasActiveSettlementFilters({ query: historyQuery, statuses: historyStatuses }) && (
              <ClearAllButton
                onClear={() => {
                  setHistoryQuery(EMPTY_SETTLEMENT_FILTERS.query);
                  setHistoryStatuses(EMPTY_SETTLEMENT_FILTERS.statuses);
                }}
              />
            )}
          </FilterBarRoot>
        </div>
        {historyStatuses.length > 0 && (
          <ActivePillRow>
            {historyStatuses.map((s) => (
              <Pill key={s} onRemove={() => setHistoryStatuses((cur) => cur.filter((x) => x !== s))}>
                {s}
              </Pill>
            ))}
          </ActivePillRow>
        )}
        {historyLoading ? (
          <Card className="p-0 overflow-hidden">
            <TableSkeleton rows={6} cols={6} />
          </Card>
        ) : historyError ? (
          <QueryError message={historyError} onRetry={() => void loadHistory()} />
        ) : (
        <Card className="p-0 overflow-hidden">
          <DataTable<Statement>
            columns={columns}
            data={visibleHistory}
            getRowId={(statement) =>
              statement.id ??
              `${statement.driverId ?? statement.driver?.name ?? "unknown"}:${statement.periodStart}:${statement.periodEnd}:${statement.statementNumber ?? "draft"}`
            }
            persistKey="settlements"
            initialSort={[{ id: "period", desc: true }]}
            pageSize={25}
            emptyState={
              <span className="text-muted-foreground">
                {hasActiveSettlementFilters({ query: historyQuery, statuses: historyStatuses })
                  ? "No statements match your search/filters."
                  : "No statements yet."}
              </span>
            }
          />
        </Card>
        )}
      </div>

      <SettlementCreateWorkspace open={creating} onClose={() => setCreating(false)}
        drivers={drivers} effectiveDriverId={effectiveDriverId} setDriverId={setDriverId}
        periodStart={periodStart} periodEnd={periodEnd} setPeriodStart={setPeriodStart} setPeriodEnd={setPeriodEnd}
        adjustments={adjustments} addAdjustment={addAdjustment} updateAdjustment={updateAdjustment}
        removeAdjustment={removeAdjustment} loading={loading} runPreview={runPreview}
        createStatement={createStatement} setDeductionsOpen={setDeductionsOpen} preview={preview} />

      {/* Void confirmation — a dedicated dialog (not useConfirm) because Void
          needs a required reason input gating the destructive button, plus the
          same money summary Finalize shows. Reusing kit/alert-dialog primitives
          directly, same as ConfirmProvider does internally. */}
      <VoidDialog
        statement={voidTarget}
        onClose={() => setVoidTarget(null)}
        onConfirm={(reason) => {
          const s = voidTarget;
          setVoidTarget(null);
          if (s?.id) void transition(s.id, "Voided", reason);
        }}
      />

      <SettlementProposalDialog
        statement={proposalTarget}
        onClose={() => setProposalTarget(null)}
        onUpdated={(statement) => {
          setProposalTarget(statement);
          setHistory((rows) => rows.map((row) => row.id === statement.id ? statement : row));
        }}
      />

      {/* COD reconcile — opened by the finalize 409, not by a row action. Once
          the owner records the cash, Finalize re-runs on the same statement. */}
      <CodReconcileDialog
        statement={codTarget}
        lines={codLines}
        onClose={() => { setCodTarget(null); setCodLines([]); }}
        onReconciled={() => {
          const id = codTarget?.id;
          setCodTarget(null);
          setCodLines([]);
          if (id) void transition(id, "Finalized");
        }}
      />

      {/* Driver-deductions slide-over, seeded with the builder's current driver. */}
      <DeductionManager
        open={deductionsOpen}
        onOpenChange={setDeductionsOpen}
        initialDriverId={effectiveDriverId || undefined}
      />
    </div>
  );
};
