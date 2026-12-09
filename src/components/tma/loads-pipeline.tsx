"use client";

/**
 * Loads pipeline — segmented Assigned / Picked up / Delivered.
 *
 * The segment is a filter over the SAME shaped cards the Today screen renders,
 * so a load looks identical wherever a driver meets it. Shaping lives in
 * core/load-vm.ts. ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { tmaJson } from "@/lib/tma/request";
import {
  toLoadCardVM,
  type LoadCardVM,
  type LoadPipelineStage,
  type TmaLoadSource,
} from "@/lib/tma/core/load-vm";
import { useTmaPlatform } from "@/lib/tma/platform/provider";
import { PipelineSkeleton } from "./load-card-skeleton";
import { PullToRefresh } from "./pull-to-refresh";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";
import { LoadCard } from "./load-card";

interface LoadsResponse {
  loads: TmaLoadSource[];
}

const SEGMENTS: Array<{ stage: LoadPipelineStage; label: string }> = [
  { stage: "assigned", label: "Assigned" },
  { stage: "picked-up", label: "Picked up" },
  { stage: "delivered", label: "Delivered" },
];

const EMPTY_COPY: Record<LoadPipelineStage, string> = {
  assigned: "Nothing assigned right now. Dispatch will message you when a load lands.",
  "picked-up": "No loads in transit. Start a trip from Assigned once you have picked up.",
  delivered: "Nothing delivered in the last two weeks.",
};

export function LoadsPipeline({ onOpenLoad }: { onOpenLoad: (id: string) => void }) {
  const platform = useTmaPlatform();
  const [stage, setStage] = React.useState<LoadPipelineStage>("assigned");

  const { data, isPending, isError, error, refetch, isRefetching } = useQuery({
    queryKey: ["tma", "loads"],
    queryFn: () => tmaJson<LoadsResponse>("/api/tma/loads"),
  });

  const cards = React.useMemo(
    () => (data ? data.loads.map((load) => toLoadCardVM(load, new Date())) : []),
    [data]
  );

  const counts = React.useMemo(() => {
    const tally: Record<LoadPipelineStage, number> = {
      assigned: 0,
      "picked-up": 0,
      delivered: 0,
    };
    for (const card of cards) tally[card.stage] += 1;
    return tally;
  }, [cards]);

  if (isPending) return <PipelineSkeleton />;

  if (isError) {
    return (
      <div className="p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title={error instanceof Error ? error.message : "Couldn't load your loads"}
          action={{ label: "Retry", onClick: () => void refetch() }}
          className="tma-animate-in"
        />
      </div>
    );
  }

  const visible = cards.filter((card) => card.stage === stage);

  return (
    <PullToRefresh onRefresh={() => void refetch()} refreshing={isRefetching}>
    <div className="space-y-3 p-4 pb-8">
      <div
        role="tablist"
        aria-label="Load pipeline"
        className="flex gap-1 rounded-lg bg-[var(--tma-surface-2,#f1f3f6)] p-1"
      >
        {SEGMENTS.map((segment) => {
          const active = segment.stage === stage;
          return (
            <button
              key={segment.stage}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                // Selection haptic — a segmented control is a discrete choice,
                // not an action with a result.
                platform.haptics.selection();
                setStage(segment.stage);
              }}
              className={
                active
                  ? "h-11 flex-1 rounded-md bg-[var(--tma-bg,#fff)] px-2 text-xs font-semibold text-[var(--tma-text,#0a0a0a)] shadow-xs"
                  : "h-11 flex-1 rounded-md px-2 text-xs font-medium text-[var(--tma-hint,#707579)]"
              }
            >
              {segment.label}
              <span className="tma-tabular ml-1 tabular-nums">{counts[segment.stage]}</span>
            </button>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <div className="tma-surface tma-panel tma-animate-in">
          <p className="text-sm text-[var(--tma-hint,#707579)]">{EMPTY_COPY[stage]}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map((card: LoadCardVM, index) => (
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
        </div>
      )}
    </div>
    </PullToRefresh>
  );
}
