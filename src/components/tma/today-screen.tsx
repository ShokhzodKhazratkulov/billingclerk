"use client";

/**
 * Home = Today, not a menu.
 *
 * A driver opening the app gets the answer to "what do I do next" as the first
 * thing on screen: the active load with its next action, then what is coming,
 * then the money. Shaping lives in core/load-vm.ts — this file is markup.
 * ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Money } from "@phosphor-icons/react";
import { tmaJson } from "@/lib/tma/request";
import { formatUSD } from "@/lib/money";
import { toTodayVM, type TmaLoadSource } from "@/lib/tma/core/load-vm";
import { useTmaPlatform } from "@/lib/tma/platform/provider";
import { TodaySkeleton } from "./load-card-skeleton";
import { PullToRefresh } from "./pull-to-refresh";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";
import { LoadCard } from "./load-card";

interface LoadsResponse {
  loads: TmaLoadSource[];
}

export function TodayScreen({ onOpenLoad }: { onOpenLoad: (id: string) => void }) {
  const platform = useTmaPlatform();
  const { data, isPending, isError, error, refetch, isRefetching } = useQuery({
    queryKey: ["tma", "loads"],
    queryFn: () => tmaJson<LoadsResponse>("/api/tma/loads"),
  });

  // `now` is captured once per render rather than per card, so every relative
  // date on screen is measured against the same instant.
  const vm = React.useMemo(
    () => (data ? toTodayVM(data.loads, new Date()) : null),
    [data]
  );

  if (isPending) return <TodaySkeleton />;

  if (isError || !vm) {
    return (
      <div className="p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title={error instanceof Error ? error.message : "Couldn't load your day"}
          action={{ label: "Retry", onClick: () => void refetch() }}
          className="tma-animate-in"
        />
      </div>
    );
  }

  const nothingAtAll =
    vm.active.length === 0 && vm.upcoming.length === 0 && vm.recentlyDelivered.length === 0;

  if (nothingAtAll) {
    return (
      <div className="p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.noLoads}
          className="tma-animate-in"
        />
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={() => void refetch()} refreshing={isRefetching}>
    <div className="space-y-4 p-4 pb-8">
      {vm.active.length > 0 ? (
        <Section title="Now" count={vm.active.length}>
          {vm.active.map((card, index) => (
            <LoadCard
              key={card.id}
              card={card}
              delayMs={index * 40}
              onOpen={() => {
                platform.haptics.selection();
                onOpenLoad(card.id);
              }}
            />
          ))}
        </Section>
      ) : (
        <div className="tma-surface tma-panel tma-animate-in">
          <p className="text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
            Nothing active right now
          </p>
          <p className="mt-1 text-xs text-[var(--tma-hint,#707579)]">
            {vm.upcoming.length > 0
              ? "Your next pickup is below."
              : "Dispatch will message you when a load is assigned."}
          </p>
        </div>
      )}

      {vm.codLoadCount > 0 && (
        <CodCarryCard cents={vm.codOutstandingCents} loadCount={vm.codLoadCount} />
      )}

      {vm.upcoming.length > 0 && (
        <Section title="Coming up" count={vm.upcoming.length}>
          {vm.upcoming.map((card, index) => (
            <LoadCard
              key={card.id}
              card={card}
              delayMs={index * 40}
              onOpen={() => {
                platform.haptics.selection();
                onOpenLoad(card.id);
              }}
            />
          ))}
        </Section>
      )}

      {vm.recentlyDelivered.length > 0 && (
        <Section title="Recently delivered" count={vm.recentlyDelivered.length}>
          {vm.recentlyDelivered.map((card, index) => (
            <LoadCard
              key={card.id}
              card={card}
              delayMs={index * 40}
              onOpen={() => {
                platform.haptics.selection();
                onOpenLoad(card.id);
              }}
            />
          ))}
        </Section>
      )}

    </div>
    </PullToRefresh>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2">
      <h2 className="tma-compact-label flex items-center gap-2">
        <span>{title}</span>
        <span className="tma-tabular text-[var(--tma-hint,#707579)]">{count}</span>
      </h2>
      {children}
    </section>
  );
}

/**
 * Cash the driver is currently responsible for.
 *
 * Loud by design: COD is money in a driver's pocket that belongs to the
 * company, and burying it in a load detail is how it gets forgotten at
 * settlement. Delivered COD is excluded upstream — that cash has already
 * changed hands.
 */
function CodCarryCard({ cents, loadCount }: { cents: number; loadCount: number }) {
  return (
    <section
      className="tma-panel tma-animate-in flex items-start gap-3 rounded-xl border border-[var(--tma-warning-border,#e3b341)] bg-[var(--tma-warning-bg,#fff8e6)] p-3"
      aria-label="Cash to collect"
    >
      <Money
        className="mt-0.5 size-5 shrink-0 text-[var(--tma-warning-text,#7a5b00)]"
        weight="fill"
      />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-[var(--tma-warning-text,#7a5b00)]">
          Collect {formatUSD(cents)} cash
        </p>
        <p className="mt-0.5 text-xs text-[var(--tma-warning-text,#7a5b00)]">
          Across {loadCount} COD {loadCount === 1 ? "load" : "loads"} — hand it in at settlement.
        </p>
      </div>
    </section>
  );
}
