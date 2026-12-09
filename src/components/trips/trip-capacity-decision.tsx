import type { TripRouteLoadState, TripRouteReady } from "@/lib/trips/route-plan";
import type { CapacityAnalysis, TripStopSummary } from "@/lib/trips/types";
import {
  buildTripCapacityDecision,
  buildTripCapacityFallback,
  tripCapacityAnalysisNotice,
  tripCapacityPlanNotice,
  type TripCapacityDecision as TripCapacityDecisionModel,
  type TripCapacityNotice,
} from "./trip-capacity-contract";

const SEGMENT_CLASS: Record<TripRouteLoadState, string> = {
  loaded: "bg-primary",
  empty: "border-y border-warning-fill bg-warning-bg [background-image:repeating-linear-gradient(135deg,transparent,transparent_3px,var(--warning-fill)_3px,var(--warning-fill)_5px)]",
  unknown: "bg-muted [background-image:repeating-linear-gradient(90deg,var(--muted-foreground)_0,var(--muted-foreground)_2px,transparent_2px,transparent_5px)]",
};

const STATE_BADGE_CLASS: Record<TripRouteLoadState, string> = {
  loaded: "bg-primary/10 text-primary",
  empty: "bg-warning-bg text-warning",
  unknown: "border border-border-strong bg-muted text-foreground",
};

function SummaryFact({
  label,
  value,
  detail,
  danger = false,
}: {
  label: string;
  value: string;
  detail: string;
  danger?: boolean;
}) {
  return (
    <div className="min-w-0 bg-card px-3 py-3 sm:px-4">
      <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
      <p className={`mt-1 break-words font-mono text-lg font-black tabular-nums ${danger ? "text-error" : "text-foreground"}`}>
        {value}
      </p>
      <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{detail}</p>
    </div>
  );
}

function capacityHeadline(decision: TripCapacityDecisionModel): string {
  if (decision.peakUsed == null) return "Movement coverage needs attention";
  return `${decision.peakUsed} of ${decision.nominalCapacity} spots used at peak`;
}

function openAtPeakValue(decision: TripCapacityDecisionModel): string {
  if (decision.openAtPeak == null || decision.overCapacityBy == null) {
    return "Not measured";
  }
  if (decision.overCapacityBy > 0) return `Over by ${decision.overCapacityBy}`;
  return decision.openAtPeak.toLocaleString("en-US");
}

type TripCapacityDecisionProps =
  | { plan: TripRouteReady; capacity?: never; stops?: never }
  | { plan?: never; capacity: CapacityAnalysis; stops: readonly TripStopSummary[] };

/**
 * The explicit "no chart" state. Rendering `null` here is what made the
 * headline capacity module disappear without a word on trailer-optional Trips.
 */
function CapacityNotice({ notice }: { notice: TripCapacityNotice }) {
  return (
    <section
      className="border-b border-border bg-card px-3 py-4 sm:px-5 sm:py-5"
      aria-label="Trailer capacity decision"
    >
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">Trailer capacity</p>
      <h4 className="mt-1 text-lg font-black tracking-tight text-foreground">{notice.headline}</h4>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{notice.detail}</p>
    </section>
  );
}

export function TripCapacityDecision(props: TripCapacityDecisionProps) {
  const usePlan = "plan" in props && props.plan != null;
  const decision = usePlan
    ? buildTripCapacityDecision(props.plan)
    : buildTripCapacityFallback(props.capacity, props.stops);
  if (!decision) {
    return (
      <CapacityNotice
        notice={usePlan
          ? tripCapacityPlanNotice(props.plan)
          : tripCapacityAnalysisNotice(props.capacity)}
      />
    );
  }
  const isOverCapacity = decision.overCapacityBy != null && decision.overCapacityBy > 0;
  const roadDistanceMeasured = decision.presentationBasis === "road_distance";

  return (
    <section
      className="border-b border-border bg-card px-3 py-4 sm:px-5 sm:py-5"
      aria-label="Trailer capacity decision"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">Trailer capacity</p>
          <h4 className="mt-1 text-lg font-black tracking-tight text-foreground">
            {capacityHeadline(decision)}
          </h4>
        </div>
        <p className="max-w-md text-xs leading-5 text-muted-foreground sm:text-right">
          {roadDistanceMeasured
            ? "Each horizontal bar is one trailer spot. Segment length follows road miles."
            : "Each horizontal bar is one trailer spot. Road miles are unavailable, so segments follow stop order."}
        </p>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border-strong bg-border sm:grid-cols-4">
        <SummaryFact
          label="Peak used"
          value={decision.peakUsed == null ? "Not measured" : `${decision.peakUsed} / ${decision.nominalCapacity}`}
          detail={roadDistanceMeasured ? "Busiest road leg" : "Busiest stop-to-stop leg"}
        />
        <SummaryFact
          label="Open at peak"
          value={openAtPeakValue(decision)}
          detail={isOverCapacity ? "Capacity exceeded" : "Spots still available"}
          danger={isOverCapacity}
        />
        <SummaryFact
          label="Route use"
          value={decision.routeUtilizationPercent == null ? "Not measured" : `${decision.routeUtilizationPercent.toFixed(0)}%`}
          detail={roadDistanceMeasured ? "Across every road leg" : "Needs routed miles"}
        />
        <SummaryFact
          label="Empty exposure"
          value={decision.emptySlotMiles == null ? "Not measured" : `${decision.emptySlotMiles.toLocaleString("en-US")} slot-mi`}
          detail={roadDistanceMeasured ? "Unused spot distance" : "Needs routed miles"}
        />
      </div>

      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs text-foreground" aria-label="Capacity bar legend">
        {([
          ["loaded", "Loaded", "occupied"],
          ["empty", "Empty", "open"],
          ["unknown", "Unknown", "movement coverage missing"],
        ] as const).map(([state, label, detail]) => (
          <span key={state} className="inline-flex items-center gap-2">
            <span aria-hidden="true" className={`h-3 w-7 rounded-sm ${SEGMENT_CLASS[state]}`} />
            <span><strong>{label}</strong> · {detail}</span>
          </span>
        ))}
      </div>

      <ol className="mt-3 space-y-1.5 rounded-lg bg-surface-sunken p-3" aria-label="Trailer spots across the route">
        {decision.slots.map((slot) => (
          <li key={slot.number} className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" className="w-5 shrink-0 text-right font-mono text-xs font-bold tabular-nums text-muted-foreground">
              {slot.number}
            </span>
            <div
              role="img"
              aria-label={slot.accessibleLabel}
              className="flex h-3.5 min-w-0 flex-1 overflow-hidden rounded-sm bg-card ring-1 ring-inset ring-border-strong"
            >
              {slot.segments.map((segment) => (
                <span
                  key={segment.key}
                  aria-hidden="true"
                  data-capacity-state={segment.state}
                  className={`h-full min-w-0 border-r border-card/70 last:border-r-0 ${SEGMENT_CLASS[segment.state]}`}
                  style={{ width: `${segment.distanceSharePercent}%` }}
                  title={segment.accessibleLabel}
                />
              ))}
            </div>
          </li>
        ))}
      </ol>

      {decision.hiddenCapacity > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          First {decision.visibleCapacity} of {decision.nominalCapacity} spots shown.
        </p>
      ) : null}

      <details className="group mt-4 border-t border-border pt-1">
        <summary className="flex min-h-11 cursor-pointer items-center font-bold text-foreground outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring">
          {roadDistanceMeasured ? "Read capacity by road leg" : "Read capacity by stop sequence"}
        </summary>
        <ul className="divide-y divide-border border-t border-border text-xs">
          {decision.legs.map((leg) => (
            <li key={leg.key} className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5">
              <div className="min-w-0">
                <p className="break-words font-semibold leading-5 text-foreground">{leg.routeLabel}</p>
                <p className="mt-0.5 leading-5 text-muted-foreground">{leg.distanceLabel} · {leg.onboardLabel}</p>
              </div>
              <span className={`rounded-md px-2 py-1 font-bold ${STATE_BADGE_CLASS[leg.state]}`}>
                {leg.stateLabel}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
