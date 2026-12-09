"use client";

/**
 * Customers / Brokers + AR-by-customer (P2). One row per broker with their open
 * AR, owed, oldest-past-due age (the who-to-call-first signal), and payment
 * terms — the "who owes me / who to call Monday" screen a bare customerName
 * string made impossible. Rows are server-sorted most-overdue-first. Inline edit
 * exposes every Customer field (contact, AP email, phone, MC#, terms, block +
 * reason). The full 0-30/31-60/61-90/90+ aging matrix + DSO lives on the
 * dedicated AR-aging page (P4), not here.
 */
import React, { useEffect, useState, useCallback, useMemo } from "react";
import { toast } from "@/components/kit/toast";
import { CaretRight, MagnifyingGlass as Search, Users } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { EmptyState } from "@/components/empty-state";
import { Input } from "@/components/kit/input";
import { useUrlState, stringCodec } from "@/lib/hooks/use-url-state";
import { Button } from "@/components/kit/button";
import { Chip, CheckList, Pill, ActivePillRow, ClearAllButton } from "@/components/kit/filter-bar";
import {
  type AgingBucket,
  AGING_BUCKET_OPTIONS,
  EMPTY_CUSTOMER_FILTERS,
  hasActiveCustomerFilters,
  applyCustomerFilters,
  agingBucketsCodec,
} from "@/lib/customer-filters";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/kit/tooltip";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { formatUSD, toCSVDecimal } from "@/lib/money";
import { cn } from "@/lib/utils";
import { BrokerLoadsTable } from "@/components/broker-loads-table";
import { agingSegments } from "@/lib/aging-colors";
import { CustomerArSummary } from "@/components/customer-ar-summary";
import type { CustomerAR } from "@/components/customer-ar-types";

export const CustomersSection: React.FC = () => {
  const [rows, setRows] = useState<CustomerAR[]>([]);
  // R11 REMOVED the per-broker card-count chip with its route
  // (`/api/agent-actions/customer-counts`). Not rebuilt on `InboxItem`: it
  // counted CARDS, while the number that decides whether a broker needs
  // attention is the DOLLARS owed — already in this table's `owedCents` column.
  // Avoid flashing the empty state while this tab's first request is in flight.
  const [loading, setLoading] = useState(true);
  // Load-region error; per-row save failures toast separately.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // Broker search — its own URL param `?cq=` (NOT `q`: the Billing tab in
  // the SAME /billing route already owns `?q=`, so a shared key would leak one
  // tab's search into the other). Fed to the DataTable as a CONTROLLED
  // globalFilter, which hides the table's built-in search box and lets this
  // URL-backed input drive the filter — so a filtered AR view survives refresh.
  const [search, setSearch] = useState("");
  useUrlState("cq", search, setSearch, stringCodec);
  // Aging-bucket facet chip (P-BILLING.filters) — which broker AR aging bucket
  // (Current/31-60/31-60/61-90/90+) to narrow to. Own URL param `?caging=`, a
  // bare comma list (see lib/customer-filters.ts agingBucketsCodec for why: this
  // component already manages its OWN url keys as simple strings, e.g. `?cq=`
  // above, not a JSON blob like dispatch's ?f= — one facet, one enum type, a
  // comma list is the simplest-correct fit). Composes WITH `search` below,
  // exactly like billing's field filters compose with its search box.
  const [agingBuckets, setAgingBuckets] = useState<AgingBucket[]>([]);
  useUrlState("caging", agingBuckets, setAgingBuckets, agingBucketsCodec);
  // View-loads drill-down expand state, INDEPENDENT of edit: a broker can be
  // edited and have its loads open at the same time (renderSubRow handles both).
  const [expandedLoads, setExpandedLoads] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<CustomerAR>>({});
  // In-flight guard for the inline-edit Save button. It's rendered from
  // renderSubRow (a fresh closure every render, NOT inside the memoized
  // `columns` array below), so a plain state check is a valid hard gate —
  // no stale-closure risk from a frozen useMemo.
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetch("/api/customers?ar=1");
      if (res.ok) setRows(await res.json());
      else setLoadError((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
    } catch {
      setLoadError("Network error. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => { await load(); })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startEdit(c: CustomerAR) {
    setEditing(c.id);
    setDraft({
      contactName: c.contactName, email: c.email, phone: c.phone, mcNumber: c.mcNumber,
      paymentTerms: c.paymentTerms, status: c.status, blocklistNote: c.blocklistNote,
    });
  }

  async function save(id: string) {
    if (savingId) return; // in-flight guard: no double-PATCH on a rapid double-click
    setSavingId(id);
    try {
      const res = await fetch("/api/customers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...draft }),
      });
      if (res.ok) {
        toast.success("Customer updated.");
        setEditing(null);
        await load();
      } else {
        toast.error((await res.json()).error ?? "Update failed.");
      }
    } finally {
      setSavingId(null);
    }
  }

  const totalOwed = rows.reduce((s, r) => s + r.owedCents, 0);
  const totalPastDue = rows.reduce((s, r) => s + r.pastDueCents, 0);
  // AR with no delivery path: brokers who owe money but have no AP email on file,
  // so the cron can't send them an invoice/reminder. The dollar figure is the
  // collectible balance that's stuck because of a missing email.
  const noEmailRows = rows.filter((r) => !r.email?.trim() && r.owedCents > 0);
  const noEmailCents = noEmailRows.reduce((s, r) => s + r.owedCents, 0);

  // Aging-bucket facet applied on top of ALL rows — the headline tiles above
  // stay org-wide totals (a filter narrowing the table must not change what the
  // KPI tiles report), only the TABLE narrows. Pure predicate over data already
  // in hand (lib/customer-filters), no backend — same C-4 shape as dispatch's
  // field filters (a memo over live query data, never a useState snapshot).
  const visibleRows = useMemo(
    () => applyCustomerFilters(rows, { agingBuckets }),
    [rows, agingBuckets]
  );

  // Shared table columns. Money/age columns sort on the RAW numeric value (cents /
  // days), never the formatted string. Default sort is most-overdue-first (see
  // initialSort below). `startEdit`/`editing` are read from closure for the Edit
  // toggle — stable enough that re-deriving columns per render is cheap.
  const columns = useMemo<ColumnDef<CustomerAR, unknown>[]>(() => [
    {
      id: "broker",
      accessorFn: (c) => c.name,
      header: "Broker",
      meta: { mobilePriority: 1 },
      cell: ({ row }) => {
        const c = row.original;
        // Missing AP email is only a RISK when this broker actually owes you money:
        // the AR cron can't deliver an invoice/reminder to them, so that balance has
        // no automated path to collection. A zero-balance broker with no email is not
        // worth flagging. (Surfaces the silent gap the per-broker AR cron hits when
        // customer.email is null — see api/cron/billing.)
        const missingEmailRisk = !c.email?.trim() && c.owedCents > 0;
        return (
          <div>
            <div className="font-medium flex items-center gap-2">
              {c.name}
              {c.status === "Blocked" && (
                <span title={c.blocklistNote ?? "Blocked"} className="text-3xs uppercase text-destructive border border-destructive/40 rounded px-1">
                  Blocked
                </span>
              )}
              {missingEmailRisk && (
                <span
                  title={`No AP email on file — ${formatUSD(c.owedCents)} owed can't be invoiced/reminded automatically. Add an email below.`}
                  className="text-3xs uppercase text-warning border border-warning/40 rounded px-1"
                >
                  No email
                </span>
              )}
            </div>
            <div className="text-xs text-muted-foreground">
              {/* Join only the parts that exist with " · " — no "no email" filler
                  (the "No email" badge above already carries that signal), and no
                  orphan separator when a part is absent. */}
              {[c.contactName, c.email, c.mcNumber ? `MC ${c.mcNumber}` : null].filter(Boolean).join(" · ") || "—"}
            </div>
          </div>
        );
      },
    },
    {
      id: "terms",
      accessorFn: (c) => c.paymentTerms ?? "",
      header: "Terms",
      cell: ({ row }) => <span className="text-sm text-muted-foreground">{row.original.paymentTerms ?? "—"}</span>,
    },
    {
      id: "open",
      accessorFn: (c) => c.openCount,
      header: "Open",
      sortDescFirst: false,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ row }) => row.original.openCount,
    },
    {
      id: "owed",
      accessorFn: (c) => c.owedCents, // raw cents
      header: "Owed",
      sortDescFirst: true,
      // export: dollars as a plain decimal string — CSV cents would read as "4200"
      // for $42.00 (AGENTS.md: money is stored as integer cents).
      meta: { className: "text-right", cellClassName: "text-right tabular-nums", export: (c: CustomerAR) => toCSVDecimal(c.owedCents), mobilePriority: 2 },
      cell: ({ row }) => formatUSD(row.original.owedCents),
    },
    {
      id: "pastdue",
      accessorFn: (c) => c.pastDueCents, // raw cents
      header: "Past due",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums", export: (c: CustomerAR) => toCSVDecimal(c.pastDueCents), mobilePriority: 3 },
      cell: ({ row }) => {
        const c = row.original;
        return (
          <span className={c.pastDueCents > 0 ? "text-destructive font-medium" : "text-muted-foreground"}>
            {formatUSD(c.pastDueCents)}{c.pastDueCount > 0 ? ` (${c.pastDueCount})` : ""}
          </span>
        );
      },
    },
    {
      id: "oldest",
      accessorFn: (c) => c.oldestPastDueDays, // raw days
      header: "Oldest",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ row }) => {
        const c = row.original;
        return c.oldestPastDueDays > 0
          ? <span className="text-destructive font-medium">{c.oldestPastDueDays}d</span>
          : <span className="text-muted-foreground">—</span>;
      },
    },
    {
      // The forward-looking urgency signal: when the NEXT open invoice comes due.
      // Sorts soonest-first (nulls last). Amber when ≤3 days / due today, muted
      // otherwise, "—" when nothing is upcoming (all open invoices already past due
      // → the Oldest column carries the urgency instead). Same day authority as the
      // cron, so "due today" here and "past due" there can never disagree by a day.
      id: "nextdue",
      accessorFn: (c) => (c.nextDueDays ?? Number.POSITIVE_INFINITY), // raw days; nulls sort last
      header: "Due in",
      sortDescFirst: false,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ row }) => {
        const n = row.original.nextDueDays;
        if (n === null) return <span className="text-muted-foreground">—</span>;
        const soon = n <= 3;
        const label = n === 0 ? "today" : `${n}d`;
        return <span className={soon ? "text-warning font-medium" : "text-muted-foreground"}>{label}</span>;
      },
    },
    {
      // Per-broker AR aging on OPEN invoices, ALWAYS visible (no hover/tooltip —
      // owner feedback: hover-only detail is unreachable on iPad/phone and has no
      // visible affordance). A proportional mini-bar (lib/aging-colors, the SAME
      // palette as the dashboard ArAgingBar) over the non-zero bucket amounts as
      // text. The 90+ portion is destructive (the bad bucket).
      id: "aging",
      // Sort most-distressed first: 90+ dominates, then 61-90 as the tiebreaker.
      // A real tuple comparator (not float-packing d90plus*1e9+d61_90, which loses
      // the tiebreaker once 90+ exceeds ~$90k — past Number.MAX_SAFE_INTEGER).
      accessorFn: (c) => c.aging.d90plus, // primary magnitude (for any default use)
      sortingFn: (a, b) =>
        (a.original.aging.d90plus - b.original.aging.d90plus) ||
        (a.original.aging.d61_90 - b.original.aging.d61_90),
      header: "Aging",
      sortDescFirst: true,
      // export: the 90+ bucket in dollars — the single figure the "Aging" column
      // exists to surface as a sortable magnitude (the cell itself now shows all
      // 4 buckets at once, so export stays on the one number that matters most).
      // Two-line cell (bar over text) needs a bit more width than a single money
      // column — min-w keeps the 4-bucket text from wrapping awkwardly.
      // mobilePriority 4: right after Owed/Past due in the stacked card — aging
      // detail is exactly the "who to call" signal this page exists for, and the
      // card fork has no hover to fall back on, so it must be a first-class row.
      meta: { width: 208, className: "text-right", cellClassName: "text-right tabular-nums", export: (c: CustomerAR) => toCSVDecimal(c.aging.d90plus), mobilePriority: 4 },
      cell: ({ row }) => {
        const a = row.original.aging;
        const { visible, total } = agingSegments(a);
        if (total === 0) return <span className="text-muted-foreground">—</span>;
        const ariaLabel = `Aging: ${visible.map((s) => `${s.label} ${formatUSD(s.cents)}`).join(", ")}`;
        return (
          <div className="inline-flex flex-col items-end gap-1">
            {/* Proportional stacked mini-bar — cheap divs, no recharts (this is a
                dense table cell, not a dashboard chart). Segments in aging order;
                widths sum to 100% of this broker's open AR. */}
            <div
              role="img"
              aria-label={ariaLabel}
              className="flex h-1.5 w-24 overflow-hidden rounded-full bg-muted"
            >
              {visible.map((s) => (
                <div key={s.key} style={{ width: `${s.widthPct}%`, backgroundColor: s.color }} />
              ))}
            </div>
            {/* Amounts as real text — never color-only (WCAG 1.4.1). Compact
                `label $amt` pairs, only non-zero buckets, aging order. */}
            <div className="flex flex-wrap justify-end gap-x-1.5 text-2xs leading-tight whitespace-nowrap">
              {visible.map((s) => (
                <span
                  key={s.key}
                  className={s.key === "d90plus" ? "font-medium text-destructive" : "text-muted-foreground"}
                >
                  {s.label} {formatUSD(s.cents)}
                </span>
              ))}
            </div>
          </div>
        );
      },
    },
    {
      // How fast this broker pays: mean (paidDate − dueDate) over paid invoices.
      // >0 = pays late (destructive), ≤0 = early/on-time (muted), null = no paid
      // history yet. Sorts worst-first; nulls sort last.
      id: "avgpay",
      accessorFn: (c) => (c.avgDaysToPay ?? Number.NEGATIVE_INFINITY), // nulls last on desc
      header: "Avg pay",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ row }) => {
        const d = row.original.avgDaysToPay;
        if (d === null) return <span className="text-muted-foreground">—</span>;
        if (d > 0) return <span className="text-destructive font-medium">{d}d late</span>;
        if (d === 0) return <span className="text-success">on time</span>;
        return <span className="text-muted-foreground">{Math.abs(d)}d early</span>;
      },
    },
    {
      // Share of paid invoices settled on/before their due date. ≥80 success,
      // 50-79 warning, <50 destructive; null = no paid-with-due history.
      id: "ontime",
      accessorFn: (c) => (c.onTimePct ?? -1), // nulls sort below 0%
      header: "On-time",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ row }) => {
        const p = row.original.onTimePct;
        if (p === null) return <span className="text-muted-foreground">—</span>;
        const cls = p >= 80 ? "text-success" : p >= 50 ? "text-warning" : "text-destructive";
        return <span className={cn("font-medium", cls)}>{p}%</span>;
      },
    },
    {
      // Lifetime relationship size: total loads ever × total gross billed (cents).
      // Sorts on raw revenue. Muted — it's context, not an action signal.
      id: "lifetime",
      accessorFn: (c) => c.lifetimeRevenueCents, // raw cents
      header: "Lifetime",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums", export: (c: CustomerAR) => toCSVDecimal(c.lifetimeRevenueCents) },
      cell: ({ row }) => {
        const c = row.original;
        return (
          <span className="text-xs text-muted-foreground whitespace-nowrap">
            {c.lifetimeLoads} load{c.lifetimeLoads === 1 ? "" : "s"} · {formatUSD(c.lifetimeRevenueCents)}
          </span>
        );
      },
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      enableHiding: false, // never hideable — it carries Edit / View-loads; and an
      // empty header would show as a blank "actions" entry in the Columns menu.
      meta: { className: "text-right", cellClassName: "text-right" },
      cell: ({ row }) => {
        const c = row.original;
        return (
          <div className="flex items-center justify-end gap-3">
            {/* View-loads toggle — the drill-down to this broker's loads (the
                bridge to Billing). Independent of Edit; disabled when no loads. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(e) => { e.stopPropagation(); setExpandedLoads((id) => (id === c.id ? null : c.id)); }}
                  disabled={c.loads.length === 0}
                  className="text-muted-foreground hover:text-foreground hover:bg-transparent"
                >
                  <CaretRight
                    aria-hidden="true"
                    weight="bold"
                    className={cn("transition-transform", expandedLoads === c.id && "rotate-90")}
                  />
                  Loads
                </Button>
              </TooltipTrigger>
              <TooltipContent>{c.loads.length === 0 ? "No loads" : "View this broker's loads"}</TooltipContent>
            </Tooltip>
            <Button
              variant="link"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                if (editing === c.id) setEditing(null);
                else startEdit(c);
              }}
              className="h-auto p-0"
            >
              {editing === c.id ? "Close" : "Edit"}
            </Button>
          </div>
        );
      },
    },
  ], [editing, expandedLoads]);

  return (
    <TooltipProvider>
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Customers & AR</h2>
        <p className="text-sm text-muted-foreground mt-1">
          One row per broker, most-overdue first: who owes you, how much, and how late.
        </p>
      </div>

      <CustomerArSummary
        totalOwed={totalOwed}
        totalPastDue={totalPastDue}
        noEmailCents={noEmailCents}
        noEmailCount={noEmailRows.length}
      />

      {/* Broker search — URL-backed (?cq=), drives the table via controlled
          globalFilter. Own input because a controlled globalFilter hides the
          DataTable's built-in search box. Aging-bucket chip (?caging=) narrows
          the SAME table further — shared chrome from kit/filter-bar.tsx. */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-sm flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search broker…"
            aria-label="Search broker"
            className="pl-9"
          />
        </div>
        <Chip label="Aging" count={agingBuckets.length}>
          <CheckList
            options={AGING_BUCKET_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            selected={agingBuckets}
            onToggle={(v) =>
              setAgingBuckets((cur) =>
                cur.includes(v as AgingBucket) ? cur.filter((x) => x !== v) : [...cur, v as AgingBucket]
              )
            }
            onClear={agingBuckets.length ? () => setAgingBuckets([]) : undefined}
            empty="No buckets."
          />
        </Chip>
        {hasActiveCustomerFilters({ agingBuckets }) && (
          <ClearAllButton onClear={() => setAgingBuckets(EMPTY_CUSTOMER_FILTERS.agingBuckets)} />
        )}
      </div>
      {hasActiveCustomerFilters({ agingBuckets }) && (
        <ActivePillRow>
          {agingBuckets.map((b) => (
            <Pill key={b} onRemove={() => setAgingBuckets((cur) => cur.filter((x) => x !== b))}>
              {AGING_BUCKET_OPTIONS.find((o) => o.value === b)?.label ?? b}
            </Pill>
          ))}
        </ActivePillRow>
      )}

      {/* AR-by-customer table — shared DataTable, sorted
          most-overdue-first. Inline edit stays as an expanded sub-row. */}
      {loading ? (
        <Card className="p-0 overflow-hidden">
          <TableSkeleton rows={8} cols={9} />
        </Card>
      ) : loadError ? (
        <QueryError message={loadError} onRetry={() => void load()} />
      ) : (
      <Card className="p-0 overflow-hidden">
        <DataTable<CustomerAR>
          columns={columns}
          data={visibleRows}
          getRowId={(customer) => customer.id}
          persistKey="customers"
          initialSort={[{ id: "oldest", desc: true }, { id: "owed", desc: true }]}
          pageSize={50}
          globalFilter={search}
          emptyState={
            <EmptyState
              icon={Users}
              title={agingBuckets.length > 0 ? "No matching brokers" : "No customers yet"}
              description={
                agingBuckets.length > 0
                  ? "No brokers match the selected aging bucket(s)."
                  : "Customers and brokers will appear once added."
              }
            />
          }
          renderSubRow={(row) => {
            const c = row.original;
            const showEdit = editing === c.id;
            const showLoads = expandedLoads === c.id;
            if (!showEdit && !showLoads) return null;
            return (
              <div className="space-y-4">
                {showEdit && (
                  <div className="rounded-lg bg-muted/30 p-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <LabeledInput label="AP / billing contact" value={draft.contactName ?? ""} onChange={(v) => setDraft((d) => ({ ...d, contactName: v }))} />
                      <LabeledInput label="AP / billing email" value={draft.email ?? ""} onChange={(v) => setDraft((d) => ({ ...d, email: v }))} />
                      <LabeledInput label="Phone" value={draft.phone ?? ""} onChange={(v) => setDraft((d) => ({ ...d, phone: v }))} />
                      <LabeledInput label="MC# / DOT#" value={draft.mcNumber ?? ""} onChange={(v) => setDraft((d) => ({ ...d, mcNumber: v }))} />
                      <LabeledInput label="Payment terms" value={draft.paymentTerms ?? ""} onChange={(v) => setDraft((d) => ({ ...d, paymentTerms: v }))} placeholder="Net 30 / QuickPay" />
                      <div className="space-y-1.5">
                        <span className="text-xs font-medium text-muted-foreground">Status</span>
                        <Select
                          value={draft.status ?? "Active"}
                          onValueChange={(value) => setDraft((d) => ({ ...d, status: value }))}
                        >
                          <SelectTrigger className="w-full h-9" aria-label="Status">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Active">Active</SelectItem>
                            <SelectItem value="Blocked">Blocked — do not load</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {draft.status === "Blocked" && (
                        <div className="sm:col-span-3">
                          <LabeledInput label="Block reason (kept for the record)" value={draft.blocklistNote ?? ""} onChange={(v) => setDraft((d) => ({ ...d, blocklistNote: v }))} placeholder="e.g. double-brokered load 1234 / pays 60+ days" />
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2 mt-3">
                      <Button onClick={() => save(c.id)} disabled={savingId === c.id} size="lg">
                        {savingId === c.id ? "Saving…" : "Save"}
                      </Button>
                      <Button onClick={() => setEditing(null)} disabled={savingId === c.id} variant="outline" size="lg">Cancel</Button>
                    </div>
                  </div>
                )}
                {showLoads && (
                  <div className="rounded-lg bg-muted/20 p-4">
                    <BrokerLoadsTable broker={c} />
                  </div>
                )}
              </div>
            );
          }}
        />
      </Card>
      )}
      <p className="text-xs text-muted-foreground">
        Aging (0-30 / 31-60 / 61-90 / 90+) and pay behavior are per broker above; expand a row to drill into its loads. Org-wide aging + DSO live on the dashboard.
      </p>
    </div>
    </TooltipProvider>
  );
};

const LabeledInput: React.FC<{ label: string; value: string; onChange: (v: string) => void; placeholder?: string }> = ({ label, value, onChange, placeholder }) => (
  <label className="space-y-1.5">
    <span className="text-xs font-medium text-muted-foreground">{label}</span>
    <Input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
  </label>
);
