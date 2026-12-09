"use client";

/**
 * Driver TMA (S3) — MyLoads screen: the app's root screen. Section headers by
 * status (In transit / Upcoming / Recently delivered), a load card per row
 * with inspection phase chips, empty state, and a manual refresh affordance.
 * ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowClockwise,
  CheckCircle,
  CaretRight,
  Dot,
  Timer,
} from "@phosphor-icons/react";
import { tmaJson } from "@/lib/tma/request";
import { daysUntilDue, formatDateUTC } from "@/lib/date-utils";
import { TmaSkeleton } from "./tma-shell";
import { useTmaPlatform } from "@/lib/tma/platform/provider";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";

export interface TmaLoadInspection {
  status: string;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
}

export interface TmaLoadListItem {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  pickupDate: string | null;
  deliveryDate: string | null;
  promisedDeliveryDate: string | null;
  vehicleInfo: string | null;
  vehicleColor: string | null;
  vehicleType: string | null;
  vin: string | null;
  delayReason: string | null;
  inspection: TmaLoadInspection | null;
}

interface LoadsResponse {
  loads: TmaLoadListItem[];
}

function phaseChip(label: string, signedAt: string | null, active: boolean): React.ReactNode {
  const state = signedAt ? "done" : active ? "active" : "pending";
  const styles =
    state === "done"
      ? "tma-chip tma-chip-done"
      : state === "active"
        ? "tma-chip tma-chip-active tma-route-beam"
        : "tma-chip tma-chip-pending";
  const text = state === "done" ? `${label} ✓` : state === "active" ? `${label}: In progress` : `${label}: —`;
  return (
    <span key={label} className={`rounded-full px-2 py-0.5 text-xs font-medium ${styles}`}>
      {text}
    </span>
  );
}

function LoadCard({
  load,
  onOpen,
  delayMs,
}: {
  load: TmaLoadListItem;
  onOpen: (id: string) => void;
  delayMs: number;
}) {
  const platform = useTmaPlatform();
  const vehicle = [load.vehicleInfo, load.vehicleColor].filter(Boolean).join(" · ");
  const insp = load.inspection;
  const dueDays = daysUntilDue(load.promisedDeliveryDate);
  const inspectionClosed =
    insp?.status === "Completed" || insp?.status === "Voided";
  const activePhase =
    inspectionClosed || insp?.deliverySignedAt
      ? null
      : load.status === "Pending" && !insp?.pickupSignedAt
        ? "Pickup"
        : load.status === "InTransit" || load.status === "Delivered"
          ? "Delivery"
          : null;
  const statusLabel = load.status === "InTransit" ? "In transit" : load.status === "Pending" ? "Upcoming" : load.status === "Delivered" ? "Delivered" : "Open";
  const statusClass =
    load.status === "Pending"
      ? "tma-status-upcoming"
      : load.status === "InTransit"
        ? "tma-status-in-transit"
        : load.status === "Delivered"
          ? "tma-status-delivered"
          : "tma-status-in-transit";

  const dueLabel =
    load.status === "Delivered" || dueDays === null
      ? null
      : dueDays > 0
        ? `Due in ${dueDays} day${dueDays === 1 ? "" : "s"}`
        : dueDays === 0
          ? "Due today"
          : `Overdue by ${Math.abs(dueDays)} day${Math.abs(dueDays) === 1 ? "" : "s"}`;

  return (
    <button
      type="button"
      onClick={() => {
        platform.haptics.selection();
        onOpen(load.id);
      }}
      aria-label={`Open load ${load.loadNumber ?? load.id}`}
      className="tma-list-card tma-animate-in"
      style={{ animationDelay: `${delayMs}ms` }}
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`tma-status-chip ${statusClass}`}>
            <Dot className="size-3" />
            {statusLabel}
          </span>
          {load.delayReason && <span className="tma-status-chip tma-status-delayed">Delayed</span>}
        </div>

        <p className="truncate text-sm font-semibold text-[var(--tma-text,#0a0a0a)]">
          {load.loadNumber ? `Load ${load.loadNumber}` : "Load"}
        </p>

        {vehicle && <p className="truncate text-xs text-[var(--tma-hint,#707579)]">{vehicle}</p>}
        <p className="truncate text-xs text-[var(--tma-hint,#707579)]">
          {load.origin} → {load.destination}
        </p>
        <p className="text-xs text-[var(--tma-hint,#707579)]">
          {load.pickupDate ? `Pickup ${formatDateUTC(load.pickupDate)}` : "Pickup —"}
          {" · "}
          {load.deliveryDate
            ? `Delivered ${formatDateUTC(load.deliveryDate)}`
            : load.promisedDeliveryDate
              ? `Due ${formatDateUTC(load.promisedDeliveryDate)}`
              : "Delivery —"}
        </p>

        <div className="tma-chip-list">
          {phaseChip("Pickup", insp?.pickupSignedAt ?? null, activePhase === "Pickup")}
          {phaseChip("Delivery", insp?.deliverySignedAt ?? null, activePhase === "Delivery")}
          {dueLabel && (
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                dueDays !== null && dueDays < 0
                  ? "tma-chip tma-chip-danger"
                  : dueDays === 0
                    ? "tma-chip tma-chip-warning"
                    : "tma-chip tma-chip-neutral"
              }`}
            >
              {dueLabel}
            </span>
          )}
        </div>
      </div>

      <CaretRight className="size-4 shrink-0 text-[var(--tma-hint,#707579)]" aria-hidden="true" />
    </button>
  );
}

const SECTIONS: {
  key: string;
  title: string;
  icon: React.ReactNode;
  match: (status: string) => boolean;
}[] = [
  {
    key: "intransit",
    title: "In transit",
    icon: <Timer className="size-3.5 text-[var(--tma-hint,#707579)]" weight="duotone" />,
    match: (s) => s === "InTransit",
  },
  {
    key: "upcoming",
    title: "Upcoming",
    icon: <Dot className="size-3.5 text-[var(--tma-hint,#707579)]" />,
    match: (s) => s === "Pending",
  },
  {
    key: "delivered",
    title: "Recently delivered",
    icon: <CheckCircle className="size-3.5 text-[var(--tma-success-fill,#16a34a)]" weight="duotone" />,
    match: (s) => s === "Delivered",
  },
];

export function MyLoads({ onOpenLoad }: { onOpenLoad: (id: string) => void }) {
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["tma", "loads"],
    queryFn: () => tmaJson<LoadsResponse>("/api/tma/loads"),
    refetchOnWindowFocus: true,
  });

  if (isLoading) return <TmaSkeleton rows={4} />;
  if (isError) {
    return (
      <div className="p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title="Couldn't load your loads"
          action={{
            label: "Retry",
            onClick: () => void refetch(),
          }}
          compact
          className="tma-animate-in"
        />
      </div>
    );
  }

  const loads = data?.loads ?? [];
  const delayedCount = loads.filter((load) => Boolean(load.delayReason)).length;
  const inTransitCount = loads.filter((load) => load.status === "InTransit").length;
  const pendingCount = loads.filter((load) => load.status === "Pending").length;
  const sectionRows = SECTIONS.map((section) => ({
    ...section,
    items: loads.filter((load) => section.match(load.status)),
  }));
  const total = loads.length;

  return (
    <div className="space-y-5 p-4 pb-8">
      <div className="flex items-center justify-between">
        <h1 className="tma-type-title text-[var(--tma-text,#0a0a0a)]">My loads</h1>
        <button
          type="button"
          onClick={() => void refetch()}
          aria-label="Refresh loads"
          disabled={isFetching}
          className="inline-flex min-h-[var(--tma-touch-target-min)] items-center gap-2 rounded-full border border-[var(--tma-separator,#000000)]/20 px-3 py-2 text-sm text-[var(--tma-hint,#707579)] disabled:opacity-50"
        >
          <ArrowClockwise className={isFetching ? "size-5 animate-spin" : "size-5"} weight="bold" />
          <span>Refresh</span>
        </button>
      </div>

      <div className="tma-utility-strip">
        <span className="tma-tabular text-xs font-semibold text-[var(--tma-hint,#707579)]">
          {total} active load{total === 1 ? "" : "s"} assigned
        </span>
        {isFetching && <span className="text-xs text-[var(--tma-hint,#707579)]">Updating…</span>}
      </div>

      <section className="tma-kv-grid two-col" aria-label="Load summary">
        <div className="tma-kv">
          <span className="tma-kv-label">In-transit</span>
          <span className="tma-kv-value tma-tabular">{inTransitCount}</span>
        </div>
        <div className="tma-kv">
          <span className="tma-kv-label">Open / delayed</span>
          <span className="tma-kv-value tma-tabular">
            {pendingCount}
            {delayedCount > 0 ? ` (${delayedCount} delayed)` : ""}
          </span>
        </div>
      </section>

      {loads.length === 0 ? (
        <TmaVisualKit {...tmaVisualKitCatalog.noLoads} compact />
      ) : (
        <section className="space-y-3">
          {sectionRows.map((section) =>
            section.items.length === 0 ? null : (
              <article key={section.key} className="space-y-2">
                <h2 className="tma-compact-label">
                  <span className="inline-flex items-center gap-2">
                    {section.icon}
                    {section.title}
                    <span className="tma-tabular font-normal text-[var(--tma-hint,#707579)]">{section.items.length}</span>
                  </span>
                </h2>
                <div className="space-y-2">
                  {section.items.map((load, idx) => (
                    <LoadCard key={load.id} load={load} onOpen={onOpenLoad} delayMs={idx * 28} />
                  ))}
                </div>
              </article>
            )
          )}
        </section>
      )}
    </div>
  );
}
