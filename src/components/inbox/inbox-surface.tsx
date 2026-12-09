"use client";

/**
 * `/decisions` — the money-ranked, read-only surface.
 *
 * C-4: NO SERVER LIST IS MIRRORED INTO STATE. The only `useState` here holds
 * FILTER values the user typed. Every row, count and dollar is read from the
 * TanStack cache on each render — `flattenInboxPages` derives the render model
 * FROM the cache's accumulated pages, it does not copy them anywhere.
 *
 * C-2: this component draws no action control it decided on. The buttons come
 * from `item.allowedActions`, computed server-side; the SELECTION is local
 * state (which cards are ticked is a UI fact, not a server one), but what the
 * selection can DO is derived from the same server-sent lists, and the batch
 * itself is re-checked card by card on the server before anything commits.
 *
 * THE SELECTION IS PRUNED AGAINST THE SERVER'S OWN ROWS on every render — it is
 * a set of ids, and the cards it resolves to are looked up in the CACHE, never
 * copied into state. A card that left the page (settled, filtered out, paged
 * away) silently drops out of the batch instead of being sent as a stale id
 * whose exposure nobody can still see (C-4).
 *
 * C-5: the header never prints `$0.00` for "we could not price this". A filtered
 * set with nothing priced renders the words, not a number.
 *
 * NO CLIENT SORTING. `partitionByBand` splits the server's order into the priced
 * and unpriced sections without comparing two items — see its own comment for
 * why re-sorting would corrupt cursor traversal.
 *
 * C-8: every import is browser-safe — the `@/lib/inbox/list-types` +
 * `view-model` + `contract` trio has zero server imports, `@/lib/money` imports
 * nothing at all, and `useInboxList` talks to the route over `fetch`.
 */
import { useEffect, useMemo, useState } from "react";
import { Robot } from "@/components/kit/icons";
import { AppShell } from "@/components/kit/app-shell";
import { Button } from "@/components/kit/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/kit/page-header";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import {
  enumCodec,
  nullableStringCodec,
  stringCodec,
  useUrlState,
  type UrlCodec,
} from "@/lib/hooks/use-url-state";
import { useInboxList } from "@/lib/hooks/use-inbox";
import { formatUSD } from "@/lib/money";
import {
  INBOX_VIEWS,
  canonicalInboxFilters,
  type InboxView,
  type PipelineHealth,
} from "@/lib/inbox/list-types";
import { inboxExposureBasisLabel } from "@/lib/inbox/presentation";
import {
  agentsInView,
  flattenInboxPages,
  partitionByBand,
  pricedCount,
  unpricedCount,
} from "@/lib/inbox/view-model";
import { useReviewQueueFocus } from "./review-queue-table";
import { InboxBulkBar } from "./inbox-bulk-bar";
import { isInboxCardBatchable } from "./inbox-card";
import { InboxReviewQueue, InboxDecisionInspector } from "./inbox-review-queue";
import { InboxFilters, type InboxFilterState } from "./inbox-filters";
import { InboxHealthBanner } from "./inbox-health-banner";

const viewCodec = enumCodec<InboxView>(INBOX_VIEWS);
const workstreamCodec: UrlCodec<string> = {
  encode: (source) =>
    ({ recon: "payment", verify: "billing", ar: "collections", watch: "health" })[
      source
    ] ?? null,
  decode: (slug) =>
    ({ payment: "recon", billing: "verify", collections: "ar", health: "watch" })[
      slug
    ] ?? null,
};

export function InboxSurface({ health }: { health: PipelineHealth }) {
  const [view, setView] = useState<InboxView>("open");
  const [sourceAgent, setSourceAgent] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [q, setQ] = useState("");

  // REPLACE mode throughout: a keystroke or a chip click must not become a
  // browser-history entry. Reviewing a decision keeps these list filters intact.
  useUrlState("view", view, setView, viewCodec);
  useUrlState("workstream", sourceAgent, setSourceAgent, workstreamCodec);
  useUrlState("kind", kind, setKind, nullableStringCodec);
  useUrlState("q", q, setQ, stringCodec);

  const filters = useMemo(
    // The route's `q` floor is 2 characters; sending a 1-character term would be
    // a 400 on every first keystroke, so it is held back until it is a real term.
    () =>
      canonicalInboxFilters({
        view,
        sourceAgent: sourceAgent ?? undefined,
        kind: kind ?? undefined,
        q: q.trim().length >= 2 ? q : undefined,
      }),
    [view, sourceAgent, kind, q]
  );

  const { data, isLoading, error, refetch, isFetching, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInboxList(filters);

  const flat = useMemo(() => flattenInboxPages(data?.pages), [data]);
  const { priced, unpriced } = useMemo(
    () => partitionByBand(flat?.items ?? []),
    [flat]
  );
  const agents = useMemo(() => agentsInView(flat?.items ?? []), [flat]);

  // A wall clock that ticks in an EFFECT. Reading `Date.now()` during render is
  // both a lint error (react-hooks/purity) and a bug: a value captured at render
  // never advances, so "3h ago" would freeze on an idle tab.
  const [clock, setClock] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setClock(Date.now());
    update();
    const id = setInterval(update, 30_000);
    return () => clearInterval(id);
  }, []);
  const now = useMemo(() => new Date(clock ?? 0), [clock]);

  const onFilterChange = (next: Partial<InboxFilterState>) => {
    if (next.view !== undefined) setView(next.view);
    if (next.sourceAgent !== undefined) setSourceAgent(next.sourceAgent);
    if (next.kind !== undefined) setKind(next.kind);
    if (next.q !== undefined) setQ(next.q);
  };
  const clearFilters = () => {
    setSourceAgent(null);
    setKind(null);
    setQ("");
  };

  const unpricedTotal = flat === undefined ? 0 : unpricedCount(flat.bands);
  const pricedTotal = flat === undefined ? 0 : pricedCount(flat.bands);

  // SELECTION: a set of IDs, never a copy of the rows. The rows themselves are
  // resolved from the cache on every render, so a card that settled, was
  // filtered out or paged away leaves the batch by itself — there is no stale
  // snapshot of an exposure figure anywhere in this component (C-4).
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const reviewFocus = useReviewQueueFocus('[aria-label="Search decisions"]');
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const selectedItems = useMemo(
    () => (flat?.items ?? []).filter((item) => selectedIds.has(item.id) && isInboxCardBatchable(item)),
    [flat, selectedIds]
  );
  const toggleSelected = (id: string, next: boolean) => {
    setSelectedIds((current) => {
      const updated = new Set(current);
      if (next) updated.add(id);
      else updated.delete(id);
      return updated;
    });
  };

  return (
    <AppShell>
      <div className="haulspan-page-frame space-y-3">
        <PageHeader
          title="Decisions"
          actions={<Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching}>Refresh</Button>}
        />
        <InboxHealthBanner health={health} />

        <section aria-label="Decision exposure by basis" className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border bg-card px-3 py-2">
          <div className="min-w-40">
            <p className="text-sm font-semibold">{flat?.totalCount ?? "—"} decisions in this view</p>
            <p className="text-xs text-muted-foreground">{pricedTotal} priced · {unpricedTotal} need facts</p>
          </div>
          {(flat?.exposureGroups ?? []).map((group) => (
            <div key={group.basis} className="min-w-36 border-l pl-4">
              <p className="text-xs text-muted-foreground">{inboxExposureBasisLabel(group.basis)} · {group.count}</p>
              <p className="text-base font-semibold tabular-nums">{formatUSD(group.exposureCents)}</p>
            </div>
          ))}
          <p className="max-w-44 text-xs text-muted-foreground">{flat === undefined ? "Loading decisions…" : flat.exposureGroups.length === 0 ? "No priced exposure in this view." : "Different amount bases. Not added together."}</p>
        </section>

        <InboxFilters value={{ view, sourceAgent, kind, q }} agents={agents} onChange={onFilterChange} onClear={clearFilters} />

        {error !== null && flat !== undefined && <p role="alert" className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning">The queue could not refresh. Showing the last loaded decisions. Use Refresh to try again.</p>}
        {isLoading && flat === undefined ? (
          <TableSkeleton rows={8} cols={6} />
        ) : error !== null && flat === undefined ? (
          <QueryError message={error.message} onRetry={() => void refetch()} />
        ) : flat !== undefined && flat.items.length === 0 ? (
          <EmptyState icon={Robot} variant="card" title={sourceAgent !== null || kind !== null || q.trim() ? "No matching decisions" : "Nothing to decide"} description={health.status === "ok" ? "No decisions match this view. Change or clear filters to review other work." : "No decisions match this view. Decision checks are unconfirmed above, so this queue may be incomplete."} />
        ) : (
          <div className="space-y-4">
            {priced.length > 0 && <section aria-label="Priced decisions"><InboxReviewQueue items={priced} now={now} selectedIds={selectedIds} onSelectedChange={toggleSelected} onReview={(id) => { reviewFocus.remember(id); setInspectedId(id); }} /></section>}
            {unpriced.length > 0 && (
              <section className="space-y-2" aria-label="Unpriced decisions">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className="text-sm font-semibold">{unpricedTotal} {plural(unpricedTotal, "decision")} {unpricedTotal === 1 ? "needs" : "need"} more facts</h2>
                  <p className="text-xs text-muted-foreground">No amount could be established. These are not zero-value decisions.</p>
                </div>
                <InboxReviewQueue items={unpriced} now={now} selectedIds={selectedIds} onSelectedChange={toggleSelected} onReview={(id) => { reviewFocus.remember(id); setInspectedId(id); }} />
              </section>
            )}
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>{flat?.items.length ?? 0} of {flat?.totalCount ?? "—"} decisions loaded · priority order</span>
              {hasNextPage === true && <Button size="sm" variant="outline" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>{isFetchingNextPage ? "Loading…" : "Show more"}</Button>}
            </div>
          </div>
        )}
        <InboxBulkBar selected={selectedItems} onClear={() => setSelectedIds(new Set())} />
        <InboxDecisionInspector inspectedId={inspectedId} items={flat?.items ?? []} now={now} onClose={() => { setInspectedId(null); reviewFocus.restore(); }} onAfterClose={reviewFocus.restore} />
      </div>
    </AppShell>
  );
}

function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}
