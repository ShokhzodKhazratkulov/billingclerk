"use client";

/** Dispatch system of record. Money is always integer cents. */
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Segmented } from "antd";
import {
  MagnifyingGlass as Search,
  Truck,
} from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import {
  useLoads,
  useDrivers,
  useCustomers,
  useUpdateLoad,
} from "@/lib/hooks/use-loads";
import { toast } from "@/components/kit/toast";
import { Card } from "@/components/kit/card";
import { QueryError } from "@/components/kit/query-state";
import { DataTable } from "@/components/kit/data-table";
import { Input } from "@/components/kit/input";
import { PageHeader } from "@/components/kit/page-header";
import { loadStatusLabel } from "@/lib/status-colors";
import dynamic from "next/dynamic";
import { LoadDrawer } from "@/components/load-drawer";
import { DispatchFilterBar } from "@/components/dispatch-filter-bar";
// Lazy dnd-kit views keep table-only sessions light.
const DispatchWeekBoard = dynamic(
  () => import("@/components/dispatch-week-board").then((m) => m.DispatchWeekBoard),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-2" aria-hidden>
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-20 rounded-lg bg-muted animate-pulse" />
        ))}
      </div>
    ),
  }
);

const DispatchBoardKanban = dynamic(
  () => import("@/components/dispatch-board-kanban").then((m) => m.DispatchBoardKanban),
  {
    ssr: false,
    loading: () => (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4" aria-hidden>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-[480px] rounded-xl bg-muted animate-pulse" />
        ))}
      </div>
    ),
  }
);
import { applyDispatchFilters, EMPTY_FILTERS, hasActiveFilters, parseDispatchFilters, type DispatchFilters } from "@/lib/dispatch-filters";
import { useUrlState, stringCodec, nullableStringCodec, enumCodec } from "@/lib/hooks/use-url-state";
import { getStoredDispatchMode, setStoredDispatchMode, type DispatchMode } from "@/lib/dispatch-mode-pref";
import { mondayUTC, toDayStringUTC } from "@/lib/date-utils";
import { Rows, SquaresFour, CalendarBlank } from "@/components/kit/icons";
import {
  inDispatchView,
  dispatchViewCounts,
  type DispatchView,
} from "@/lib/cockpit-engine";
import { type SortingState } from "@/components/kit/data-table";
import type { Load } from "@/lib/hooks/use-loads";
import { useMe } from "@/lib/hooks/use-me";
import { canUpdateDispatchLoad } from "@/lib/dispatch-week-signals";
import { allowDispatchReassignment } from "@/components/dispatch-reassignment-feedback";
import { createDispatchBoardColumns } from "@/components/dispatch-board-columns";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import { useRecordTripPilotSurface } from "@/lib/hooks/use-trip-pilot";

// Sort default per triage view: active views (unassigned/inTransit) read
// oldest-first — the oldest active load is the fire a dispatcher works first —
// while history-heavy views (delivered/all) read newest-first (a year of
// imported history made oldest-first "all" open on last January).
const viewSortDefault = (v: DispatchView): SortingState =>
  [{ id: "nodeDate", desc: v === "delivered" || v === "all" }];
const dispatchViewCodec = enumCodec<DispatchView>(["unassigned", "inTransit", "delivered", "all"]);

export function DispatchBoard() {
  const [searchQuery, setSearchQuery] = useState("");
  // Clicking a row opens the detail DRAWER (the old expand-dossier is gone — a
  // dispatcher edits fields, doesn't admire a hero card). Hold the load id; the
  // current load object is looked up from `loads` so the drawer always shows fresh
  // data after an inline edit invalidates the query.
  const [drawerLoadId, setDrawerLoadId] = useState<string | null>(null);
  const [drawerReturnFocusTarget, setDrawerReturnFocusTarget] =
    useState<HTMLElement | null>(null);
  const openLoadDrawer = useCallback((loadId: string) => {
    setDrawerReturnFocusTarget(
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    );
    setDrawerLoadId(loadId);
  }, []);
  // Triage view — the dispatcher's morning flow. Opens on "unassigned" (the to-do
  // list) when there IS one, else "all" — landing on an empty Unassigned tab for a
  // fully-assigned fleet would read as a broken/empty screen. `userPickedView`
  // tracks an explicit tab click so the adaptive default never fights the user.
  const [view, setView] = useState<DispatchView>("unassigned");
  const [userPickedView, setUserPickedView] = useState(false);
  // Per-view sort default (viewSortDefault): tab switches re-apply the tab's
  // default; a manual header sort holds within the tab. Declared here (with the
  // other view state) so pickView and the adaptive-default effect below can
  // reference it without a used-before-declared warning. DataTable's
  // controlled-sort escape hatch (sorting/onSortingChange) reflects this state.
  const [sorting, setSorting] = useState<SortingState>(viewSortDefault("unassigned"));
  const pickView = (v: DispatchView) => { setUserPickedView(true); setView(v); setSorting(viewSortDefault(v)); };
  // Table ⇄ Board ⇄ Week. Table is the dense system-of-record list; Board is the
  // status × driver kanban (drag a card to advance status / reassign driver). Both
  // read the SAME triage tab + search + loads, so toggling never changes the dataset.
  // Week is the driver × day grid — a complete view of its own (it owns its week
  // pager and data), so the triage strip / search / filters hide while it's open.
  //
  // Hydration-safe default: render Week on server, then apply URL > stored mode.
  const [mode, setMode] = useState<DispatchMode>("week");
  const { data: tripSettings } = useTripSettings();
  useRecordTripPilotSurface(
    mode === "week" ? "DispatchWeek" : null,
    tripSettings?.tripsEnabled === true
  );
  // Frozen per-page so later localStorage writes cannot strip a shareable URL.
  const [initialDefaultMode, setInitialDefaultMode] = useState<DispatchMode>("week");
  // Prevent the mount render from overwriting a returning user's preference.
  const prefResolved = useRef(false);
  useEffect(() => {
    const resolved = getStoredDispatchMode() ?? "week";
    // Intentional one-shot synchronization from localStorage.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInitialDefaultMode(resolved);
    // URL wins; this guard also avoids a week→stored→URL double flash.
    const urlMode = new URLSearchParams(window.location.search).get("mode");
    if (!urlMode) setMode(resolved);
    prefResolved.current = true;
  }, []);
  // Persist every mode change as "last used" (last-write-wins; single-tab
  // preference, not shared state). Gated on prefResolved — see above.
  useEffect(() => {
    if (!prefResolved.current) return;
    setStoredDispatchMode(mode);
  }, [mode]);
  // Week-grid anchor — the Monday (UTC midnight) of the week the grid shows.
  // Normalized through mondayUTC at every entry point (default, URL decode,
  // onWeekChange) so equality checks and the URL param are always a true Monday.
  const [weekMonday, setWeekMonday] = useState<Date>(() => mondayUTC(new Date()));
  // Field filters (Driver / Dates / Broker / Lane) — compose WITH the triage tab +
  // search. Pure predicate over the loads array (lib/dispatch-filters), no backend.
  const [filters, setFilters] = useState<DispatchFilters>(EMPTY_FILTERS);

  // Deep-linkable screen state (P-TIER1.1): search / triage tab / table⇄board⇄week /
  // week anchor / field filters mirror into the query string so a filtered board is
  // a shareable, refresh-proof URL. Only non-default state appears in the URL.
  // The view param routes through pickView so a deep link counts as an explicit
  // pick and the adaptive default never fights it.
  useUrlState("q", searchQuery, setSearchQuery, stringCodec);
  useUrlState(
    "view",
    userPickedView ? view : null,
    pickView,
    dispatchViewCodec
  );
  // PUSH mode: Table⇄Board⇄Week is a view-scale change, so Back steps between
  // views (defaultValue reverts a Back that removes the param). Keystroke
  // params (q, f) stay on replace so filter tweaks never pollute Back.
  //
  // URL-encoding choice: the default is no longer a static literal ("table")
  // — it's resolved per-visitor from localStorage-or-"week" (initialDefaultMode,
  // frozen above). We encode `null` (clean URL, param omitted) ONLY when `mode`
  // equals that frozen initial default; every other mode is written explicitly.
  // Why compare against the FROZEN value rather than "recompute the default
  // live": once mounted, "the default" for THIS page view is fixed — it's the
  // state the page opened in. If we instead asked "is `mode` the user's
  // CURRENT stored preference" on every change, switching Table→Board would
  // update localStorage to "board" and the comparison would flip, making
  // "board" look like the default and get its param stripped — silently
  // breaking the very link the user is about to copy/share/bookmark. Comparing
  // against a value fixed at mount avoids that: within one page view, one mode
  // is "the one you didn't have to ask for" and every other mode always shows
  // up in the URL, deep link, and Back history. Simplest-correct alternative
  // considered: always encode explicitly (never null). Rejected because it
  // would put `?mode=week` on every fresh, no-localStorage visit's very first
  // navigation-generated URL, which is noise for the common case (a first-time
  // or localStorage-cleared user landing on the new hard default).
  useUrlState(
    "mode",
    mode === initialDefaultMode ? null : mode,
    setMode,
    enumCodec<DispatchMode>(["table", "board", "week"]),
    {
      mode: "push",
      defaultValue: initialDefaultMode,
    }
  );
  // `?week=YYYY-MM-DD` — deep-linkable week for the Week grid. Null (clean URL)
  // while showing the current week; a malformed param decodes to null so the
  // state keeps its current-Monday default (never trust the query string).
  useUrlState(
    "week",
    toDayStringUTC(mondayUTC(weekMonday)) === toDayStringUTC(mondayUTC(new Date())) ? null : weekMonday,
    setWeekMonday,
    {
      encode: (d) => toDayStringUTC(mondayUTC(d)),
      decode: (s) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
        const d = new Date(`${s}T00:00:00Z`);
        return Number.isNaN(d.getTime()) ? null : mondayUTC(d);
      },
    }
  );
  useUrlState("f", hasActiveFilters(filters) ? filters : null, setFilters, {
    encode: (f) => JSON.stringify(f),
    decode: parseDispatchFilters,
  });
  // `?load=<id>` — the open detail drawer is a shareable, refresh-proof URL.
  // PUSH mode + defaultValue:null so Back CLOSES the drawer (steps back to the
  // no-drawer state) rather than leaving the page. The id is a plain string;
  // the drawer render (LoadDrawer below) resolves it against `loads` and shows
  // nothing until it resolves, so a stale/not-yet-loaded id never opens an empty
  // drawer — it just stays closed until the load arrives (or forever if gone).
  useUrlState<string | null>("load", drawerLoadId, setDrawerLoadId, nullableStringCodec, {
    mode: "push",
    defaultValue: null,
  });

  // Server state via TanStack Query. /api/loads enforces auth server-side and the
  // mutation hooks centralize res.ok→throw so a failed write can't revert silently.
  const { data: loads = [], isLoading: loadsLoading, error: loadsError, refetch: refetchLoads } = useLoads();
  const {
    data: drivers = [],
    isLoading: driversLoading,
    error: driversError,
    refetch: refetchDrivers,
  } = useDrivers();
  // Broker directory → the filter's broker picker lists every known broker, not
  // just those with current loads. Names only (the filter matches on name).
  const {
    data: customers = [],
    isLoading: customersLoading,
    error: customersError,
    refetch: refetchCustomers,
  } = useCustomers();
  const {
    data: me,
    isLoading: meLoading,
    error: meError,
    refetch: refetchMe,
  } = useMe();
  const canMutate = canUpdateDispatchLoad(me?.role);
  const dispatchError = loadsError ?? driversError ?? customersError ?? meError;
  const dispatchLoading =
    loadsLoading || driversLoading || customersLoading || meLoading;
  const retryDispatch = useCallback(() => {
    void Promise.all([
      refetchLoads(),
      refetchDrivers(),
      refetchCustomers(),
      refetchMe(),
    ]);
  }, [refetchCustomers, refetchDrivers, refetchLoads, refetchMe]);
  const customerNames = useMemo(() => customers.map((c) => c.name), [customers]);

  // ONE clock for every date-derived value on this screen — the tab counts, the
  // row filter, and the per-row urgency. Threading the SAME `now` into all three
  // is what makes "a tab's count can never disagree with the rows it shows" true by
  // construction (not by incidental same-render timing): otherwise counts (memoized
  // on [loads]) could keep yesterday's day-number while the filter recomputes with
  // today's across a midnight straddle. Ticks every 5 min so it rolls over the day
  // boundary on its own (and re-runs the memos) even on a quiet, never-refetched tab.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  // Field-filtered base — the loads after the Driver/Dates/Broker/Lane filters. The
  // triage tab counts AND the row sets both derive from THIS, so the tab numbers
  // reflect the active filters (filtering to one driver shows that driver's buckets).
  const filteredLoads = useMemo(() => applyDispatchFilters(loads, filters, now), [loads, filters, now]);

  // Triage tab counts — one pass over the filtered base, recomputed when it OR the day
  // changes. The same inDispatchView predicate (same `now`) drives both the counts and
  // the row filter, so a tab's number can never disagree with the rows it shows.
  const counts = useMemo(() => dispatchViewCounts(filteredLoads, now), [filteredLoads, now]);
  // The unassigned count over the UNFILTERED loads — drives the auto-default ONLY.
  // (If the auto-default keyed on the filtered count, applying a field filter that
  // empties the unassigned bucket would silently jump the active tab to "all" out
  // from under the user. The default is about the fleet's shape, not the filter's.)
  const baseUnassigned = useMemo(() => dispatchViewCounts(loads, now).unassigned, [loads, now]);
  // Adaptive default: until the user picks a tab, open on Unassigned if the fleet has
  // any, otherwise All. Runs only on the auto path so it never overrides a click — and
  // keys on the unfiltered count so a filter change can't move the tab.
  useEffect(() => {
    if (userPickedView || loadsLoading) return;
    // Cached loads are ready in the same commit that hydrates the URL. The
    // pending pickView state is not visible here yet, so honor the requested
    // queue before an adaptive default can replace it and rewrite the link.
    const requestedView = new URLSearchParams(window.location.search).get("view");
    if (requestedView !== null && dispatchViewCodec.decode(requestedView) !== null) return;
    const v: DispatchView = baseUnassigned > 0 ? "unassigned" : "all";
    // Intentional one-shot adaptive default (guarded above): this effect syncs
    // the active tab + its sort to the fleet's shape (has unassigned loads?)
    // until the user makes an explicit pick — the correct synchronization here,
    // not a cascading-render smell. Disable covers both setState calls in the
    // effect body (the rule reports the first).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView(v);
    // Keep the sort default in step with the auto-picked tab ("all" reads
    // newest-first; "unassigned" oldest-first).
    setSorting(viewSortDefault(v));
  }, [baseUnassigned, userPickedView, loadsLoading]);
  // Loads in the active view (the table's dataset). "all" passes everything.
  const viewLoads = useMemo(() => filteredLoads.filter((l) => inDispatchView(l, view, now)), [filteredLoads, view, now]);
  // The Board's dataset: the same triage-filtered set, narrowed by the search box so
  // the toggle and the search compose identically across Table and Board. (The Table
  // applies search via TanStack's globalFilterFn; the Board has no table, so we apply
  // the same broker+load# match here.)
  const boardLoads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return viewLoads;
    return viewLoads.filter((l) =>
      (l.customerName ?? "").toLowerCase().includes(q) ||
      (l.loadNumber ?? "").toLowerCase().includes(q) ||
      (l.order?.externalOrderId ?? "").toLowerCase().includes(q)
    );
  }, [viewLoads, searchQuery]);
  // Per-driver active-load car count — a load-balancing hint in the assign popover
  // (Σ vehicleCount of each driver's not-yet-delivered loads). Cheap, no schema.
  const capacityById = useMemo(() => {
    const m: Record<string, number> = {};
    for (const l of loads) {
      if (l.driverId && l.status !== "Delivered" && l.status !== "Cancelled") {
        m[l.driverId] = (m[l.driverId] ?? 0) + (l.vehicleCount ?? 1);
      }
    }
    return m;
  }, [loads]);
  const driverNameById = useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of drivers) m[d.id] = d.name;
    return m;
  }, [drivers]);

  // Inline mutations + board drag-drop share this ONE instance; onError is the sole error toast (a call-time onError on .mutate fires ADDITIONALLY, not instead).
  const updateLoad = useUpdateLoad({ onError: (e) => toast.error(`Couldn't save — reverted. ${e.message}`) });

  // useCallback so the columns useMemo dep array stays stable across renders
  // (both close over updateLoad.mutate; a fresh identity each render would churn
  // DataTable's internal memo). Same governed mutation path as before.
  const handleStatusUpdate = useCallback(
    (id: string, st: string) => {
      if (canMutate) updateLoad.mutate({ id, status: st });
    },
    [canMutate, updateLoad]
  );

  const handleDriverUpdate = useCallback(
    (id: string, driverId: string) => {
      if (!canMutate) return;
      if (!allowDispatchReassignment(
        loads.find((candidate) => candidate.id === id), driverId
      )) return;
      updateLoad.mutate({ id, driverId });
    },
    [canMutate, loads, updateLoad]
  );

  // Board drag-drop commit: a single PATCH carrying ONLY the axis/axes that changed. A
  // move OUT of the active triage tab gets a "moved to that tab" confirmation; every
  // other drop gets a terse toast (mirrors Week Board's toast-on-every-drop). Error
  // toast is updateLoad's shared onError above — not duplicated (double-toast).
  const handleBoardMove = (id: string, change: { status?: string; driverId?: string }) => {
    if (!canMutate || updateLoad.isPending) return;
    const current = loads.find((l) => l.id === id);
    if (change.driverId !== undefined &&
      !allowDispatchReassignment(current, change.driverId)) return;
    const willLeaveView =
      current != null &&
      view !== "all" &&
      inDispatchView(current, view, now) &&
      !inDispatchView({ ...current, ...change }, view, now);
    const label = change.status ? loadStatusLabel(change.status) : (change.driverId ? driverNameById[change.driverId] : null) ?? "board";
    const successMsg = willLeaveView && change.status
      ? `Marked ${change.status === "InTransit" ? "In Transit" : change.status} — moved to that tab`
      : `Moved to ${label}`;
    updateLoad.mutate({ id, ...change }, { onSuccess: () => toast.success(successMsg) });
  };

  const columns = useMemo(
    () =>
      createDispatchBoardColumns({
        now,
        drivers,
        driverNameById,
        capacityById,
        canMutate,
        onOpenLoad: openLoadDrawer,
        onStatusUpdate: handleStatusUpdate,
        onDriverUpdate: handleDriverUpdate,
      }),
    [
      now,
      drivers,
      driverNameById,
      capacityById,
      canMutate,
      openLoadDrawer,
      handleStatusUpdate,
      handleDriverUpdate,
    ]
  );

  // The triage tab strip — shared by the Table and Board views. Order = the
  // dispatcher's flow: what needs a truck → what's rolling → what's done → everything.
  const TABS: Array<{ key: DispatchView; label: string; count: number; tone?: "warn" | "danger" }> = [
    { key: "unassigned", label: "Unassigned", count: counts.unassigned, tone: counts.unassigned > 0 ? "warn" : undefined },
    { key: "inTransit", label: "In Transit", count: counts.inTransit },
    { key: "delivered", label: "Delivered", count: counts.delivered },
    { key: "all", label: "All", count: counts.all },
  ];

  return (
    <div className="min-h-full bg-background text-foreground">
      <div className="haulspan-workspace-heading">
        <PageHeader
          title="Dispatch"
          className="mb-0"
        />
      </div>
      {/* New Load + account menu live in the shared AppShell top bar now. The
          board keeps only its page-specific control (load search). */}
      <nav className="haulspan-workspace-toolbar sticky top-[var(--shell-topbar-height)] z-[40]">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {/* Table and Board share the queue; Week owns its date range. */}
          {dispatchError ? (
            <QueryError message={dispatchError.message} onRetry={retryDispatch} />
          ) : dispatchLoading ? (
            <div className="w-full space-y-2" role="status" aria-busy="true" aria-label="Loading dispatch data">
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="h-16 rounded-lg bg-muted animate-pulse" />
              ))}
            </div>
          ) : mode === "week" ? (
            <DispatchFilterBar filters={filters} onChange={setFilters} loads={loads} drivers={drivers} customerNames={customerNames} showNeedsReview={false} />
          ) : (
          <div className="min-w-0 max-w-full overflow-x-auto">
            <Segmented<DispatchView>
              size="small"
              aria-label="Dispatch queue"
              value={view}
              onChange={pickView}
              options={TABS.map((t) => ({
                value: t.key,
                label: (
                  <span className="inline-flex items-center gap-2">
                    {t.label}
                    <span className={cn(
                      "min-w-5 h-5 px-1 inline-flex items-center justify-center rounded-full text-2xs font-semibold tabular-nums",
                      view === t.key ? "bg-background/20"
                        : t.tone === "danger" ? "bg-danger-bg text-danger"
                        : t.tone === "warn" ? "bg-warning-bg text-warning"
                        : "bg-muted text-muted-foreground"
                    )}>
                      {t.count}
                    </span>
                  </span>
                ),
              }))}
            />
          </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {/* TABLE ⇄ BOARD ⇄ WEEK — segmented toggle → real tablist semantics via
                ui/tabs. Table/Board are two layouts over the same data (dense list vs
                status × driver drag board); Week is the driver × day grid. The `pill`
                variant carries the rail; per-trigger classes keep the SAME light look
                (bg-background active pill on a muted rail) rather than the variant's
                dark default, so the visual weight is unchanged. The layouts stay
                CONDITIONALLY RENDERED below (not TabsContent) so the kanban's dnd-kit
                bundle only mounts when Board is actually open. */}
            <Segmented<DispatchMode>
              size="small"
              aria-label="Dispatch layout"
              value={mode}
              onChange={setMode}
              options={[
                { value: "table", label: <span className="inline-flex items-center gap-2"><Rows className="size-5" weight="bold" /> Table</span> },
                { value: "board", label: <span className="inline-flex items-center gap-2"><SquaresFour className="size-5" weight="bold" /> Board</span> },
                { value: "week", label: <span className="inline-flex items-center gap-2"><CalendarBlank className="size-5" weight="bold" /> Week</span> },
              ]}
            />
            {mode !== "week" && (
            <div className="relative min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search loads..."
                aria-label="Search loads"
                uiSize="sm"
                className="pl-10 w-48"
              />
            </div>
            )}
          </div>
        </div>
        {/* Week filters share the layout-switch row above. */}
        {mode !== "week" && <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <DispatchFilterBar filters={filters} onChange={setFilters} loads={loads} drivers={drivers} customerNames={customerNames} showNeedsReview={mode === "table"} />
          {mode === "table" && <div id="dispatch-table-tools" />}
        </div>}
      </nav>

      <div className="haulspan-page-frame haulspan-register-frame">
        <section className="min-w-0">
          {mode === "week" ? (
            /* Week grid — owns its data + pager; week cards open the SAME LoadDrawer
               below via drawerLoadId. onWeekChange re-normalizes through mondayUTC so
               the URL param / clean-URL equality can never see a mid-week date. */
            <DispatchWeekBoard
              weekMonday={weekMonday}
              onWeekChange={(monday) => setWeekMonday(mondayUTC(monday))}
              onOpenLoad={openLoadDrawer}
              filters={filters}
            />
          ) : mode === "board" ? (
            <DispatchBoardKanban
              loads={boardLoads}
              drivers={drivers}
              onMove={handleBoardMove}
              onOpen={openLoadDrawer}
              now={now}
              view={view}
              hasSearch={searchQuery.trim().length > 0}
              canMove={canMutate && !updateLoad.isPending}
            />
          ) : (
          // p-0 + overflow-hidden matches billing/customers/settlements: it makes
          // the DataTable's own max-h-[70vh] overflow-auto container the sole
          // scroller, so the sticky (top-0) header actually pins inside the card.
          // A plain padded Card leaves the inner scroller unbounded and the header
          // scrolls away with the page. Loading/error branches keep their own
          // padding below, so dropping Card padding here costs no visual rhythm.
          <Card className="p-0 overflow-hidden">
            {(
              <DataTable<Load>
                columns={columns}
                data={viewLoads}
                getRowId={(l) => l.id}
                onRowClick={(l) => openLoadDrawer(l.id)}
                rowClassName={(l) => cn("group/row", drawerLoadId === l.id && "bg-muted")}
                sorting={sorting}
                onSortingChange={setSorting}
                globalFilter={searchQuery}
                pageSize={25}
                pageSizeOptions={[25, 50, 100, 5000]}
                toolbarTargetId="dispatch-table-tools"
                persistKey="dispatch-workspace"
                initialColumnVisibility={{ origin: false, destination: false, delivery: false, miles: false, rpm: false, chevron: false }}
                showColumnToggle
                showExport
                showPageSize
                emptyState={
                  <div className="py-16 text-center">
                    <Truck className="w-10 h-10 text-muted-foreground/40 mx-auto mb-4" weight="light" />
                    {/* View-aware empty state: "nothing in THIS view" reads very
                        differently from "no loads at all" (the latter only when All is empty). */}
                    <h3 className="text-sm font-semibold text-foreground">
                      {searchQuery.trim() ? "No loads match your search" : view === "all" ? "No loads in this view" :
                       view === "unassigned" ? "Everything's assigned" :
                       view === "delivered" ? "Nothing delivered yet" : "Nothing in transit"}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-2">
                      {searchQuery.trim() ? "Clear the search or adjust the filters to see other loads." : view === "all" ? "Adjust the filters or add a load to get started."
                        : "Switch tabs to see other loads."}
                    </p>
                  </div>
                }
              />
            )}
          </Card>
          )}
        </section>
      </div>

      {/* Detail DRAWER — replaces the old expand-dossier. The load is resolved from
          `loads` by id so it reflects the latest data after an inline/drawer edit
          invalidates the query (a stale captured object would show pre-edit values). */}
      <LoadDrawer
        load={drawerLoadId ? (loads.find((l) => l.id === drawerLoadId) ?? null) : null}
        onClose={() => setDrawerLoadId(null)}
        returnFocusTarget={drawerReturnFocusTarget}
      />
    </div>
  );
}
