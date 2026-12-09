"use client";

/**
 * Billing / AR view. The "Billing" tab (renamed from "Weekly Billing") now renders ONE DataTable over
 * every visible load (was: one stacked DataTable per week — ~28+ tables for the
 * prod set of 1,234 loads, which was both the "split by weeks" the owner hated
 * AND the primary slowness, since each per-week table mounted its own header,
 * controls bar, and full row set). Week is now a filter over that one table,
 * not a column or table boundary. Owns its own data
 * (useLoads) + a page-local load Search; New Load and the account menu live once
 * in the shared AppShell top bar. The Customers/AR tab was removed from this
 * nav (WS-2, 2026-07-20) — CustomersSection and its data stay intact for the
 * AR agent, just no longer reachable from here. See billing-tab-pref.ts.
 *
 * Money is integer CENTS (AGENTS.md): grossRate sums + totals are raw cents,
 * only formatted at the edge via formatUSD.
 */
import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { Segmented } from "antd";
import {
  ArrowClockwise,
  MagnifyingGlass as Search,
  CurrencyDollar as DollarSign,
} from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import {
  useLoads,
  useUpdateLoad,
  useDrivers,
  useCustomers,
} from "@/lib/hooks/use-loads";
import { useGenerateInvoice } from "@/lib/hooks/use-generate-invoice";
import { toast } from "@/components/kit/toast";
import { DataTable } from "@/components/kit/data-table";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { MetricStrip } from "@/components/kit/metric-strip";
import { PageHeader } from "@/components/kit/page-header";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { EmptyState } from "@/components/empty-state";
import { useUrlState, stringCodec, nullableStringCodec, enumCodec } from "@/lib/hooks/use-url-state";
import { BILLING_TABS, getStoredBillingTab, setStoredBillingTab, type BillingTab } from "@/lib/billing-tab-pref";
import type { Load } from "@/lib/hooks/use-loads";
import { LoadDrawer } from "@/components/load-drawer";
import { BillingFilterBar } from "@/components/billing-filter-bar";
import { DueDateEditor } from "@/components/billing/due-date-editor";
import { useBillingColumns } from "@/components/billing-columns";
import { PaymentPostDialog } from "@/components/billing/payment-post-dialog";
import { RemittanceBatchView } from "@/components/billing/remittance-batch-view";
import { BillingBulkActions } from "@/components/billing-bulk-actions";
import { arExportCsv } from "@/lib/ar-worklist";
import { BillingSummaryPopover } from "@/components/billing/summary-popover";
import { downloadCsv } from "@/lib/table-export";
import { PaymentsBoard } from "@/components/payments-board";
import { useMe } from "@/lib/hooks/use-me";
import {
  type BillingFilters,
  EMPTY_BILLING_FILTERS,
  hasActiveBillingFilters,
  applyBillingFilters,
  parseBillingFilters,
} from "@/lib/billing-filters";
// PURE WEEK/SEARCH/TOTAL HELPERS — live in lib/billing-view-helpers.ts (a
// zero-React module so billing-columns.tsx can import weekStartDayNumber/
// weekLabel without a billing-view.tsx ⇄ billing-columns.tsx cycle).
// Re-exported here unchanged so lib/billing-view.test.ts (imports from
// "@/components/billing-view") keeps passing without modification.
export {
  weekStartDayNumber,
  weekLabel,
  filterLoads,
  unpaidTotalCents,
  excludeCod,
} from "@/lib/billing-view-helpers";
import { filterLoads, unpaidTotalCents, excludeCod } from "@/lib/billing-view-helpers";

// ─── BILLING VIEW ───

export function openBillingHistory(
  loadId: string,
  setHistoryLoadId: (loadId: string) => void,
  setDrawerLoadId: (loadId: string) => void
): void {
  setHistoryLoadId(loadId);
  setDrawerLoadId(loadId);
}

export function BillingView() {
  const [searchQuery, setSearchQuery] = useState("");
  // Billing ⇄ Payments tabs. "billing" = the all-loads table.
  // "customers" (the AR-by-customer command center) was removed as a NAV tab
  // (WS-2) — CustomersSection/its data/route stay fully intact for the AR
  // agent, just not reachable from this tab rail. See billing-tab-pref.ts.
  // (The pure Contact Book — names/emails/phones — is the separate
  // /customers route, unaffected.)
  // Tab default precedence: ?tab= URL param > last-used (localStorage,
  // billing-tab-pref.ts) > "billing" — same recipe as dispatch-board's mode,
  // so a billing user who lives in Payments returns to Payments.
  //
  // HYDRATION SAFETY: BillingView is statically imported by billing/page.tsx,
  // so it server-renders; initial state must be identical on server and client
  // (a lazy localStorage initializer would mismatch on the hydration render).
  // Render the hard default first, apply the stored pref in a mount effect —
  // one-frame flash for returning users, zero hydration error.
  const [tab, setTab] = useState<BillingTab>("billing");
  // "What tab this page view opened in with no ?tab= param" — frozen at mount
  // resolve time so a later tab change (which updates localStorage) can't
  // retroactively redefine "the default" mid-session and strip the ?tab= param
  // off a link the user is about to copy (see dispatch-board.tsx for the full
  // rationale on freezing vs recomputing).
  const [initialDefaultTab, setInitialDefaultTab] = useState<BillingTab>("billing");
  // Persist effect stays quiet until the stored pref has been READ, so the
  // mount render's "billing" can never clobber a returning user's preference.
  const tabPrefResolved = useRef(false);
  useEffect(() => {
    const resolved = getStoredBillingTab() ?? "billing";
    // Intentional one-shot mount sync from an external system (localStorage) —
    // same sanctioned shape as dispatch-board's: runs once, reads outside-React
    // state, seeds state, never cascades. Disable covers both setState calls.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInitialDefaultTab(resolved);
    // Stored pref applies only when the URL doesn't dictate the tab — ?tab=
    // always wins (deep links, Back). useUrlState's own mount decode (below,
    // runs after) also enforces URL-wins; checking here too avoids a
    // billing→stored→url double flash on deep-linked visits.
    const urlTab = new URLSearchParams(window.location.search).get("tab");
    if (!urlTab) setTab(resolved);
    tabPrefResolved.current = true;
  }, []);
  // Persist every tab change as "last used" (last-write-wins; single-tab
  // preference, not shared state). Gated on tabPrefResolved — see above.
  useEffect(() => {
    if (!tabPrefResolved.current) return;
    setStoredBillingTab(tab);
  }, [tab]);

  // Deep-linkable screen state (P-TIER1.1): tab + search mirror into the query
  // string (?tab=customers&q=acme) so a filtered view is shareable and survives
  // refresh. Only non-default state appears in the URL.
  useUrlState("q", searchQuery, setSearchQuery, stringCodec);
  // PUSH mode: switching billing views is a view-scale change, so Back steps
  // between them (defaultValue reverts a Back that removes the param). `null`
  // (clean URL) is encoded ONLY when `tab` equals the frozen per-visitor
  // default — every other tab is written explicitly, so deep links and Back
  // history stay honest for returning users whose default isn't "billing".
  useUrlState("tab", tab === initialDefaultTab ? null : tab, setTab, enumCodec<BillingTab>(BILLING_TABS), {
    mode: "push",
    defaultValue: initialDefaultTab,
  });

  // Row-click opens the SAME LoadDrawer /dispatch uses; its id mirrors into
  // `?load=<id>` (PUSH mode so Back closes the drawer, defaultValue:null reverts).
  // The load is resolved from `loads` by id at render so it always shows fresh
  // data after an inline/drawer edit invalidates the query.
  const [drawerLoadId, setDrawerLoadId] = useState<string | null>(null);
  const [historyLoadId, setHistoryLoadId] = useState<string | null>(null);
  const [drawerReturnFocusTarget, setDrawerReturnFocusTarget] =
    useState<HTMLElement | null>(null);
  useUrlState<string | null>("load", drawerLoadId, setDrawerLoadId, nullableStringCodec, {
    mode: "push",
    defaultValue: null,
  });
  const openLoadDrawer = useCallback((loadId: string) => {
    setDrawerReturnFocusTarget(
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    );
    setHistoryLoadId(null);
    setDrawerLoadId(loadId);
  }, []);
  const openLoadHistory = useCallback((loadId: string) => {
    openLoadDrawer(loadId);
    setHistoryLoadId(loadId);
  }, [openLoadDrawer]);
  const closeLoadDrawer = useCallback(() => {
    setDrawerLoadId(null);
    setHistoryLoadId(null);
  }, []);

  // Field filters (Status / Due date / Broker / Driver) — compose WITH the
  // search box, same two-stage composition dispatch uses for its triage tab +
  // field filters. Pure predicate over the loads array (lib/billing-filters),
  // no backend. `?f=` JSON, same URL format/codec shape as dispatch's ?f=.
  const [filters, setFilters] = useState<BillingFilters>(EMPTY_BILLING_FILTERS);
  useUrlState("f", hasActiveBillingFilters(filters) ? filters : null, setFilters, {
    encode: (f) => JSON.stringify(f),
    decode: parseBillingFilters,
  });

  const {
    data: loads = [],
    isLoading: loadsLoading,
    isFetching: loadsRefreshing,
    error: loadsError,
    refetch: refetchLoads,
  } = useLoads();
  const { data: drivers = [] } = useDrivers();
  // Broker directory → the filter's broker picker lists every known broker, not
  // just those with current loads. Names only (the filter matches on name).
  const { data: customers = [] } = useCustomers();
  const customerNames = useMemo(() => customers.map((c) => c.name), [customers]);

  const updateLoad = useUpdateLoad({ onError: (e) => toast.error(e.message) });

  // Track which load is mid-generation so its button shows "Generating…" and
  // disables (prevents a double-submit racing two invoice allocations, though
  // createInvoice is idempotent and would dedupe anyway).
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const generateInvoice = useGenerateInvoice({
    onSuccess: (res) => {
      setGeneratingId(null);
      // Tell the truth: created===false means the load was already invoiced (a
      // stale-cache click, or the bot/another tab beat us) — don't claim we just
      // generated it.
      const num = res.invoiceNumber ? `Invoice ${res.invoiceNumber}` : "Invoice";
      toast.success(res.created === false ? `${num} already exists.` : `${num} generated.`);
    },
    onError: (e) => {
      setGeneratingId(null);
      toast.error(e.message);
    },
  });

  // Update handlers are useCallback'd so the columns array (which closes over
  // them) keeps a stable identity across renders — a keystroke in the search box
  // must NOT churn the column definitions and force TanStack to rebuild every
  // cell. `updateLoad` / `generateInvoice` mutation objects are stable refs, so
  // these callbacks only need [updateLoad] / [generateInvoice] as deps.
  const handleGenerateInvoice = useCallback((id: string) => {
    setGeneratingId(id);
    generateInvoice.mutate(id);
  }, [generateInvoice]);

  // AR-agent substrate: flipping an invoice to "Paid" requires the amount received
  // (the server 400s a Paid transition with no paidAmountCents — C-2). So a "Paid"
  // pick does NOT mutate directly: it opens the ledger posting dialog prefilled
  // with this row's current open balance.
  // Every OTHER status change mutates immediately as before. `markPaidFor` holds
  // the load whose Paid-capture dialog is open (null = closed).
  const [markPaidFor, setMarkPaidFor] = useState<Load | null>(null);
  // Whether the open dialog was triggered by a Payments-board DRAG (vs a row
  // Status pick). A drag onto Recently Paid LOOKS like it should mark paid on
  // drop; the dialog then asks for the amount. If the user cancels, the card
  // snaps back with no feedback, which reads as "the drag did nothing" (the
  // owner's report). We toast on that cancel — but ONLY for the drag origin, so
  // cancelling a deliberate row-status pick stays quiet. A ref (not state)
  // records a successful confirm so the cancel path can tell dismiss from done.
  const [markPaidFromDrag, setMarkPaidFromDrag] = useState(false);
  const markPaidConfirmed = useRef(false);
  const requestMarkPaidFromDrag = useCallback((load: Load) => {
    markPaidConfirmed.current = false;
    setMarkPaidFromDrag(true);
    setMarkPaidFor(load);
  }, []);
  const handleStatusUpdate = useCallback((id: string, invStatus: string) => {
    const load = loads.find((candidate) => candidate.id === id) ?? null;
    if (invStatus === "Paid") {
      markPaidConfirmed.current = false;
      setMarkPaidFromDrag(false);
      setMarkPaidFor(load);
      return;
    }
    if (load?.financials?.invoiceStatus === "Paid") {
      openBillingHistory(id, setHistoryLoadId, setDrawerLoadId);
      toast.info("Reverse the active payment in Payment history before reopening this invoice.");
      return;
    }
    updateLoad.mutate({ id, financials: { invoiceStatus: invStatus } });
  }, [updateLoad, loads]);

  const handlePaymentPosted = useCallback((result: { becamePaid: boolean; deduplicated: boolean }) => {
    markPaidConfirmed.current = true;
    toast.success(
      result.deduplicated
        ? "That payment was already recorded."
        : result.becamePaid
          ? "Payment posted — invoice is paid."
          : "Payment posted — the remaining balance stays open.",
    );
  }, []);

  // Dialog closed. If it was opened by a drag and closed WITHOUT a confirm, the
  // drag effectively did nothing — say so, so the snap-back isn't silent.
  const handleMarkPaidOpenChange = useCallback((next: boolean) => {
    if (next) return;
    if (markPaidFromDrag && !markPaidConfirmed.current) {
      toast.info("Not marked paid — enter the amount received to record the payment.");
    }
    setMarkPaidFor(null);
    setMarkPaidFromDrag(false);
  }, [markPaidFromDrag]);

  // dueDate is string | null: null = EXPLICIT CLEAR (DatePicker deselect). The
  // route's tri-state contract (audit #5) drops the key entirely only when the
  // caller doesn't touch it — sending "" here used to read as falsy server-side
  // and silently no-op the clear.
  const [dueDateEdit, setDueDateEdit] = useState<{ loadId: string; reference: string; dueDate: string | null | undefined; returnFocusTarget: HTMLElement } | null>(null);
  const openDueDateEditor = useCallback((load: Load, trigger: HTMLElement) => {
    setDueDateEdit({ loadId: load.id, reference: load.loadNumber || load.id, dueDate: load.financials?.dueDate, returnFocusTarget: trigger });
  }, []);
  const handleDueDateUpdate = useCallback((id: string, dueDate: string | null) => {
    return updateLoad.mutateAsync({ id, financials: { dueDate } });
  }, [updateLoad]);

  const handleNotesUpdate = useCallback((id: string, notes: string) => {
    updateLoad.mutate({ id, additionalNotes: notes });
  }, [updateLoad]);

  // Search filters the whole set by customerName / loadNumber so the box is not
  // dead chrome; the field filters (Status/Due date/Broker/Driver) narrow
  // further — same two-stage composition dispatch uses (triage tab + field
  // filters). Recomputes only when loads/query/filters change (a keystroke
  // recomputes THIS array, which is fine — the column ARRAY identity below is
  // independent of it, so cells don't rebuild per keystroke).
  // excludeCod is the single COD-exclusion authority (billing-view-helpers.ts):
  // a COD load is cash-at-delivery, off the AR book, and never shown in the
  // Billing table — so it also never counts toward the Unsettled Balance or
  // Loads tiles, which both read visibleLoads. Dispatch keeps COD untouched.
  const visibleLoads = useMemo(
    () => applyBillingFilters(filterLoads(excludeCod(loads), searchQuery), filters),
    [loads, searchQuery, filters]
  );
  const paymentLoads = useMemo(
    () => filterLoads(loads, searchQuery),
    [loads, searchQuery]
  );

  const unpaidTotal = useMemo(() => unpaidTotalCents(visibleLoads), [visibleLoads]);

  // The Unsettled Balance + Loads tiles sum over visibleLoads (post search +
  // field filters), NOT the full set — intentional, but unlabeled reads as an
  // all-loads total. When a search or any field filter is active, surface a muted
  // "reflects current filters" caption so the number's scope is honest.
  const isFilteredView = searchQuery.trim().length > 0 || hasActiveBillingFilters(filters);

  // R11 REMOVED the per-row agent chip and the `useAgentActions` fetch that fed
  // it — see `billing-columns.tsx` for why it was not repointed at the inbox
  // executor. The role gate stays, because generating an invoice still needs it;
  // it is simply no longer also the chip's gate.
  const { data: me } = useMe();
  const canGenerateInvoices = me?.role === "owner" || me?.role === "admin" || me?.role === "accountant";
  const canReviewIssues = canGenerateInvoices || me?.role === "dispatcher";

  // Column defs live in billing-columns.tsx (P-BILLING.filters split, keeps this
  // file under the ~600 LOC soft ceiling) — same memoization contract as before:
  // identity only changes when a handler or generatingId changes, never per
  // search/filter keystroke.
  const columns = useBillingColumns({
    generatingId,
    onOpenLoad: openLoadDrawer,
    handleStatusUpdate,
    onEditDueDate: openDueDateEditor,
    handleNotesUpdate,
    handleGenerateInvoice,
  });

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="haulspan-workspace-heading">
        <PageHeader
          title="Billing & receivables"
          className="mb-0"
        />
      </div>
      {/* New Load + account menu live in the shared AppShell top bar now. The
          page keeps only its own page-specific control (load search). */}
      <nav className="haulspan-workspace-toolbar sticky top-[var(--shell-topbar-height)] z-[40]">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {/* This switches layouts rather than navigating tabpanels, so Ant's
              radio-like Segmented control is the accurate semantic contract. */}
          <Segmented<BillingTab>
            aria-label="Billing view"
            value={tab}
            onChange={setTab}
            size="small"
            options={[["billing", "Billing"], ["payments", "Payments"]].map(
              ([value, label]) => ({ value: value as BillingTab, label })
            )}
          />
          {/* The shared load search applies to both remaining tabs (Weekly Billing, Payments). */}
          <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
            <div className="relative min-w-0 flex-1 sm:flex-none">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search loads..."
                aria-label="Search loads"
                uiSize="sm"
                className="pl-10 sm:w-64"
              />
            </div>
            {/* Inspection signing happens in a separate public browser, so no
                in-process query invalidation can reach this Billing session.
                This explicit refresh is the immediate C-4 path after a driver
                finishes the BOL; window-focus refetch remains the passive path. */}
            {tab === "billing" && <BillingSummaryPopover loads={visibleLoads} filtered={isFilteredView} disabled={loadsLoading || !!loadsError} />}
            {/* Wave D AR export: the whole filtered ledger with aging, balance and
                factor columns (ar-worklist.ts) — the same authorities the aging bar
                sums; nothing is recomputed on the page. */}
            <KitButton
              size="sm"
              variant="outline"
              onClick={() => { downloadCsv(arExportCsv(visibleLoads), "ar-ledger"); toast.success(`Exported ${visibleLoads.length} loads`); }}
              disabled={visibleLoads.length === 0}
            >
              Export AR
            </KitButton>
            <KitButton
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh invoice readiness"
              title="Refresh invoice readiness"
              disabled={loadsRefreshing}
              onClick={() => void refetchLoads()}
            >
              <ArrowClockwise
                className={loadsRefreshing ? "animate-spin motion-reduce:animate-none" : undefined}
                aria-hidden="true"
              />
            </KitButton>
          </div>
        </div>
      </nav>

      <div className="haulspan-page-frame haulspan-register-frame">
        <section className="min-w-0">
          {tab === "payments" ? (
            <>
              {canGenerateInvoices ? <RemittanceBatchView loads={paymentLoads} /> : null}
              <PaymentsBoard
                loads={paymentLoads}
                isLoading={loadsLoading}
                error={loadsError}
                onRetry={() => refetchLoads()}
                onOpenLoad={openLoadDrawer}
                onOpenHistory={openLoadHistory}
                onRequestMarkPaid={requestMarkPaidFromDrag}
                canResend={canGenerateInvoices}
                canReviewIssues={canReviewIssues}
              />
            </>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <BillingFilterBar
                  filters={filters}
                  onChange={setFilters}
                  loads={loads}
                  drivers={drivers}
                  customerNames={customerNames}
                />
                <div id="billing-table-tools" />
              </div>
              {loadsLoading ? (
            <TableSkeleton rows={10} cols={8} />
          ) : loadsError ? (
            <QueryError message={loadsError.message} onRetry={() => refetchLoads()} />
          ) : visibleLoads.length === 0 ? (
            // Search/filter-aware: "nothing in the fleet" reads very differently
            // from "nothing matches your search/filters" (loads exist, hidden).
            <EmptyState
              variant="card"
              icon={DollarSign}
              title={
                searchQuery.trim() || hasActiveBillingFilters(filters)
                  ? "No loads match your search/filters"
                  : "No Billing Records Found"
              }
              description={
                searchQuery.trim() || hasActiveBillingFilters(filters)
                  ? "Try clearing the search box or the active filters."
                  : "Active loads will appear here once delivered"
              }
            />
          ) : (
            <div className="space-y-3">
              {/* ONE unpaid-total strip above the ONE table (replaces the per-week
                  subtotal cards). Total unpaid + the count of unpaid loads. Both
                  sum over visibleLoads (post search+filters); when either is
                  active, the caption below says so — the number is scoped, not the
                  whole book. */}
              <MetricStrip label={isFilteredView ? "Current search and filters · receivable balance" : "All listed loads · receivable balance"} items={[
                { label: "Outstanding", value: formatUSD(unpaidTotal) },
                { label: "Loads", value: visibleLoads.length.toLocaleString() },
              ]} />

              <div className="rounded-lg border bg-card overflow-hidden">
                {/*
                 * ONE table over ALL visible loads. Default sort: pickup DESC
                 * (newest first — same as dispatch "all"). 50/page.
                 *
                 * persistKey is "billing-all-v3" — a DELIBERATELY NEW namespace.
                 * The old stacked design shared persistKey="billing-week" across
                 * every week's table, so DataTable's column-visibility persistence
                 * wrote ONE `bc.table.billing-week` entry; if a user ever hid the
                 * Notes column (Columns dropdown) it persisted {notes:false} and
                 * re-hid Notes on every week, every visit — the owner's "Notes is
                 * not visible at all". A fresh key means no stale persisted
                 * visibility can silently kill the new layout's columns.
                 */}
                <DataTable<Load>
                  columns={columns}
                  data={visibleLoads}
                  toolbarTargetId="billing-table-tools"
                  persistKey="billing-all-v3"
                  initialSort={[{ id: "pickup", desc: true }]}
                  initialColumnVisibility={{ notes: false, driver: false }}
                  enablePan
                  pageSize={50}
                  enableRowSelection
                  getRowId={(l) => l.id}
                  onRowClick={(l) => openLoadDrawer(l.id)}
                  rowClassName={(l) => cn(drawerLoadId === l.id && "bg-muted")}
                  bulkActions={(selected, clear) => (
                    <BillingBulkActions selected={selected} clear={clear} canGenerate={canGenerateInvoices} />
                  )}
                  emptyState={<span className="text-muted-foreground">No loads match your search.</span>}
                />
              </div>
            </div>
              )}
            </>
          )}
        </section>
      </div>

      {dueDateEdit && <DueDateEditor {...dueDateEdit} onSave={handleDueDateUpdate} onClose={() => setDueDateEdit(null)} />}

      {/* Detail DRAWER — same primitive /dispatch uses. Load resolved from `loads`
          by id so it reflects the latest data after an inline/drawer edit
          invalidates the query. A `?load=` id absent from the set stays closed. */}
      <LoadDrawer
        load={drawerLoadId ? (loads.find((l) => l.id === drawerLoadId) ?? null) : null}
        focusSection={drawerLoadId === historyLoadId ? "history" : undefined}
        onClose={closeLoadDrawer}
        returnFocusTarget={drawerReturnFocusTarget}
      />

      {/* The structured ledger capture step. A receipt may be partial; only the
          server-side recompute marks the invoice Paid once reductions cover gross. */}
      <PaymentPostDialog
        open={markPaidFor !== null}
        onOpenChange={handleMarkPaidOpenChange}
        financialsId={markPaidFor?.financials?.id}
        grossCents={markPaidFor?.financials?.grossRate}
        invoiceAccessorialCents={markPaidFor?.financials?.invoiceAccessorialCents}
        paidAmountCents={markPaidFor?.financials?.paidAmountCents}
        writeOffCents={markPaidFor?.financials?.writeOffCents}
        loadLabel={markPaidFor?.loadNumber ?? markPaidFor?.id}
        onPosted={handlePaymentPosted}
      />
    </div>
  );
}
