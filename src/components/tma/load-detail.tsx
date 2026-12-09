"use client";

/**
 * Driver TMA (S3) — LoadDetail screen: stops (tap address → maps), notes,
 * per-phase inspection state + action, MainButton binding (deliver/start
 * inspection), and a check-in row. ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { tmaToast as toast } from "@/components/tma/tma-toast";
import { tmaJson } from "@/lib/tma/request";
import { StopRow, InspectionRow } from "./load-detail-rows";
import {
  usePrimaryAction,
  useSecondaryAction,
  useTmaPlatform,
} from "@/lib/tma/platform/provider";
import { formatDateUTC } from "@/lib/date-utils";
import { Button } from "@/components/tma/tma-button";
import { TmaSkeleton } from "./tma-shell";
import type { InspectionPhase } from "@/lib/inspection-shared";
import { LOAD_DELAY_REASON_MAX } from "@/lib/load-delay-shared";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";

interface TmaLoadDetailData {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  originAddress: string | null;
  destinationAddress: string | null;
  pickupDate: string | null;
  deliveryDate: string | null;
  promisedDeliveryDate: string | null;
  vehicleInfo: string | null;
  vehicleColor: string | null;
  vehicleType: string | null;
  vin: string | null;
  pickupNotes: string | null;
  deliveryNotes: string | null;
  specialInstructions: string | null;
  customerName: string | null;
  delayReason: string | null;
  delayedAt: string | null;
}

interface TmaInspectionDetail {
  id: string;
  status: string;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
  photoCounts: { Pickup: number; Delivery: number };
  damageCounts: { Pickup: number; Delivery: number };
}

interface LoadDetailResponse {
  load: TmaLoadDetailData;
  vehicles: Array<{ id: string; position: number; vehicleInfo: string | null; rawVin: string | null; vehicleColor: string | null }>;
  inspection: TmaInspectionDetail | null;
  latestCheckinAt: string | null;
}

interface InspectionStartResponse {
  token: string;
  phase: InspectionPhase;
  inspectionId: string;
}

export function LoadDetail({
  loadId,
  onBack,
  onStartCapture,
}: {
  loadId: string;
  onBack: () => void;
  onStartCapture: (args: { loadId: string; phase: InspectionPhase; token: string }) => void;
}) {
  const platform = useTmaPlatform();
  const queryClient = useQueryClient();
  const [delayDraft, setDelayDraft] = React.useState("");
  const [vehicleId, setVehicleId] = React.useState("");
  // The SHELL owns the host BackButton and pops the navigation stack; binding
  // it here too would fight over one global affordance and let whichever
  // component mounted last win. This only asks whether the host renders one, so
  // the error state below can offer an in-page way out when it does not.
  const backButtonAvailable = platform.back.isSupported;

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["tma", "load", loadId, vehicleId || null],
    queryFn: () => {
      const search = new URLSearchParams({ id: loadId });
      if (vehicleId) search.set("vehicleId", vehicleId);
      return tmaJson<LoadDetailResponse>(`/api/tma/load?${search.toString()}`);
    },
  });

  React.useEffect(() => {
    const vehicles = data?.vehicles ?? [];
    if (!vehicleId && vehicles.length > 0) setVehicleId(vehicles[0].id);
  }, [data?.vehicles, vehicleId]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["tma", "load", loadId] });
    void queryClient.invalidateQueries({ queryKey: ["tma", "loads"] });
  };

  const startInspection = useMutation({
    mutationFn: (phase: InspectionPhase) =>
      tmaJson<InspectionStartResponse>("/api/tma/inspections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          loadId,
          ...(vehicleId ? { vehicleId } : {}),
          phase,
        }),
      }),
    onSuccess: (res) => {
      // Screen transition, not a completed action — light impact, not success.
      platform.haptics.impact("light");
      onStartCapture({ loadId, phase: res.phase, token: res.token });
    },
    onError: (error: Error) => {
      platform.haptics.notify("error");
      toast.error(error.message);
    },
  });

  const deliverMutation = useMutation({
    mutationFn: async () => {
      // OPTIONAL geo-stamp: a denied or unavailable fix must never block a
      // delivery, so a null result simply posts without coordinates.
      const fix = await platform.location.getOnce().catch(() => null);
      return tmaJson<{ ok: true }>("/api/tma/deliver", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          loadId,
          ...(fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy ?? null } : {}),
        }),
      });
    },
    onSuccess: () => {
      platform.haptics.notify("success");
      toast.success("Load marked delivered");
      invalidateAll();
    },
    onError: (error: Error) => {
      platform.haptics.notify("error");
      toast.error(error.message);
    },
  });

  const startMutation = useMutation({
    mutationFn: () =>
      tmaJson<{ ok: true }>("/api/tma/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loadId }),
      }),
    onSuccess: () => {
      platform.haptics.notify("success");
      toast("Trip started");
      invalidateAll();
    },
    onError: (error: Error) => {
      platform.haptics.notify("error");
      toast.error(error.message);
    },
  });

  const delayMutation = useMutation({
    mutationFn: (reason: string | null) =>
      tmaJson<{ delayReason: string | null }>("/api/tma/delay", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loadId, reason }),
      }),
    onSuccess: (result) => {
      platform.haptics.notify("success");
      setDelayDraft("");
      if (result.delayReason) toast.warning("Delay reported");
      else toast("Delay cleared");
      invalidateAll();
    },
    onError: (error: Error) => {
      platform.haptics.notify("error");
      toast.error(error.message);
    },
  });

  const checkinMutation = useMutation({
    mutationFn: async () => {
      const loc = await platform.location.getOnce();
      if (!loc) throw new Error("Location unavailable — check permissions and try again.");
      return tmaJson<{ ok: true }>("/api/tma/checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loadId, lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy ?? null }),
      });
    },
    onSuccess: () => {
      platform.haptics.notify("success");
      toast.success("Checked in");
      invalidateAll();
    },
    onError: (error: Error) => {
      platform.haptics.notify("error");
      toast.error(error.message);
    },
  });

  const load = data?.load;
  const selectedVehicle = data?.vehicles.find((vehicle) => vehicle.id === vehicleId);
  const inspection = data?.inspection ?? null;

  // ── MainButton binding: exactly one primary action per state ─────────────
  let mainButton: {
    kind: "deliver" | "start-trip" | "start-delivery-inspection";
    text: string;
    onClick: () => void;
    progress: boolean;
  } | null = null;
  if (load) {
    const deliverySigned = Boolean(inspection?.deliverySignedAt);
    if (load.status === "InTransit") {
      mainButton = {
        kind: "deliver",
        text: "Mark delivered",
        progress: deliverMutation.isPending,
        onClick: async () => {
          const confirmed = await platform.ui.confirm("Mark this load as delivered?");
          if (confirmed) deliverMutation.mutate();
        },
      };
    } else if (load.status === "Pending") {
      mainButton = {
        kind: "start-trip",
        text: "Start trip",
        progress: startMutation.isPending,
        onClick: async () => {
          const confirmed = await platform.ui.confirm("Mark this load picked up and in transit?");
          if (confirmed) startMutation.mutate();
        },
      };
    } else if (load.status === "Delivered" && !deliverySigned) {
      mainButton = {
        kind: "start-delivery-inspection",
        text: "Start delivery inspection",
        progress: startInspection.isPending,
        onClick: () => startInspection.mutate("Delivery"),
      };
    }
  }

  // useMainButton binds Telegram's native MainButton when available. When it
  // isn't (plain-browser preview, or a Telegram client below the version this
  // API needs), we render an in-page primary button below INSTEAD — never
  // both, so there's never a duplicate primary action on screen.
  const mainButtonAvailable = usePrimaryAction({
    text: mainButton?.text ?? "",
    visible: Boolean(mainButton),
    enabled: !deliverMutation.isPending && !startMutation.isPending && !startInspection.isPending,
    progress: mainButton?.progress ?? false,
    onClick: () => mainButton?.onClick(),
  });

  // SecondaryButton (7.10+): "Report delay" is a genuine second action on an
  // active load, so it belongs on the host button rather than a footer row.
  // Only offered while the load is actually running and not already delayed —
  // a delay on a Delivered load is meaningless, and clearing one is a
  // dispatcher action rather than a driver one.
  const canReportDelay =
    Boolean(load) &&
    (load?.status === "InTransit" || load?.status === "Pending") &&
    !load?.delayReason;
  const delayFieldRef = React.useRef<HTMLInputElement | null>(null);
  const secondaryButtonAvailable = useSecondaryAction({
    text: "Report delay",
    visible: canReportDelay,
    enabled: !delayMutation.isPending,
    progress: delayMutation.isPending,
    onClick: () => {
      platform.haptics.impact("light");
      // Focus the existing delay field rather than duplicating its validation:
      // one code path owns what a valid delay reason is.
      delayFieldRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      delayFieldRef.current?.focus();
    },
  });

  if (isLoading) return <TmaSkeleton rows={5} />;
  if (isError || !load) {
    const message = isError ? (error instanceof Error ? error.message : "Couldn't load this load") : "Couldn't load this load";

    return (
      <div className="space-y-3 p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.loadLoadError}
          title={message}
          action={{
            label: "Retry",
            onClick: () => void refetch(),
          }}
          className="tma-animate-in"
        />
        {/* Telegram's hardware BackButton (bound above via useBackButton)
            covers "back to loads" when available. When it isn't (plain-browser
            preview / old client), the error kit's only action is now Retry, so
            render an in-page fallback back affordance — otherwise this state
            has no way out. */}
        {!backButtonAvailable && (
          <button
            type="button"
            onClick={onBack}
            className="min-h-[var(--tma-touch-target-min)] w-full text-center text-sm text-[var(--tma-link,#2563eb)]"
          >
            Back to loads
          </button>
        )}
      </div>
    );
  }

  const rawStatus = load.status;
  const statusLabel =
    rawStatus === "InTransit"
      ? "In transit"
      : rawStatus === "Delivered"
        ? "Delivered"
        : rawStatus === "Pending"
          ? "Upcoming"
          : "Open";

  const vehicle = [selectedVehicle?.vehicleInfo ?? load.vehicleInfo, selectedVehicle?.vehicleColor ?? load.vehicleColor].filter(Boolean).join(" · ");

  return (
    <div className="space-y-5 p-4 pb-24 tma-animate-in">
      <header className="space-y-1">
        <h1 className="tma-type-title text-[var(--tma-text,#0a0a0a)]">
          {load.loadNumber ? `Load ${load.loadNumber}` : "Load"}
        </h1>
        {vehicle && <p className="text-sm text-[var(--tma-hint,#707579)]">{vehicle}</p>}
        {(selectedVehicle?.rawVin ?? load.vin) && (
          <p className="tma-vin font-mono text-xs text-[var(--tma-hint,#707579)]">
            VIN {selectedVehicle?.rawVin ?? load.vin}
          </p>
        )}
      </header>

      <section className="tma-kv-grid two-col" aria-label="Load status">
        <div className="tma-kv">
          <span className="tma-kv-label">Status</span>
          <span className="tma-kv-value">{statusLabel}</span>
        </div>
        <div className="tma-kv">
          <span className="tma-kv-label">Delay</span>
          <span className="tma-kv-value">{load.delayReason ? "Delayed" : "No delay"}</span>
        </div>
      </section>

      {(data.vehicles?.length ?? 0) > 1 && (
        <label className="block space-y-1 text-sm">
          <span className="font-medium text-[var(--tma-text,#0a0a0a)]">Vehicle for inspection</span>
          <select
            value={vehicleId}
            onChange={(event) => setVehicleId(event.target.value)}
            className="h-11 w-full rounded-xl border bg-[var(--tma-section-bg,#fff)] px-3"
          >
            {data.vehicles.map((item) => (
              <option key={item.id} value={item.id}>Vehicle {item.position} · {item.vehicleInfo || item.rawVin || "Unidentified"}</option>
            ))}
          </select>
        </label>
      )}

      <section className="space-y-2 tma-panel tma-surface">
        <StopRow
          label="Pickup"
          place={load.origin}
          address={load.originAddress}
          date={load.pickupDate}
        />
        <div className="tma-divider" />
        <StopRow
          label="Delivery"
          place={load.destination}
          address={load.destinationAddress}
          date={load.deliveryDate ?? load.promisedDeliveryDate}
        />
      </section>

      {(load.pickupNotes || load.deliveryNotes || load.specialInstructions || load.customerName) && (
        <section className="space-y-2 tma-panel tma-surface text-sm">
          {load.customerName && (
            <p>
              <span className="font-medium text-[var(--tma-text,#0a0a0a)]">Customer: </span>
              <span className="text-[var(--tma-hint,#707579)]">{load.customerName}</span>
            </p>
          )}
          {load.pickupNotes && (
            <p>
              <span className="font-medium text-[var(--tma-text,#0a0a0a)]">Pickup notes: </span>
              <span className="text-[var(--tma-hint,#707579)]">{load.pickupNotes}</span>
            </p>
          )}
          {load.deliveryNotes && (
            <p>
              <span className="font-medium text-[var(--tma-text,#0a0a0a)]">Delivery notes: </span>
              <span className="text-[var(--tma-hint,#707579)]">{load.deliveryNotes}</span>
            </p>
          )}
          {load.specialInstructions && (
            <p>
              <span className="font-medium text-[var(--tma-text,#0a0a0a)]">Special instructions: </span>
              <span className="text-[var(--tma-hint,#707579)]">{load.specialInstructions}</span>
            </p>
          )}
        </section>
      )}

      <section className="space-y-2 tma-panel tma-surface">
        <p className="text-sm font-medium text-[var(--tma-text,#0a0a0a)]">Delay</p>
        {load.delayReason ? (
          <div className="space-y-2">
            <p className="rounded-md bg-warning-bg p-2 text-sm text-warning">{load.delayReason}</p>
            <Button type="button" variant="outline" className="h-11 w-full" isLoading={delayMutation.isPending}
              onClick={() => delayMutation.mutate(null)}>Clear delay</Button>
          </div>
        ) : (
          <div className="space-y-2">
            <input ref={delayFieldRef} value={delayDraft} maxLength={LOAD_DELAY_REASON_MAX}
              onChange={(event) => setDelayDraft(event.target.value)}
              placeholder="Reason (required)" aria-label="Delay reason"
              className="h-11 w-full rounded-md border bg-transparent px-3 text-sm text-[var(--tma-text,#0a0a0a)]" />
            <Button type="button" variant="outline" className="h-11 w-full" isLoading={delayMutation.isPending}
              disabled={!delayDraft.trim()}
              onClick={() => {
                // hideKeyboard (9.1+) so the confirmation toast isn't hidden
                // behind the keyboard on a phone; a no-op below 9.1.
                platform.ui.hideKeyboard();
                delayMutation.mutate(delayDraft.trim());
              }}>Report delay</Button>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="tma-compact-label">
          Inspection
        </h2>
        <InspectionRow
          label="Pickup"
          signedAt={inspection?.pickupSignedAt ?? null}
          photoCount={inspection?.photoCounts.Pickup ?? 0}
          onStart={() => startInspection.mutate("Pickup")}
          pending={startInspection.isPending}
          startable={!inspection?.pickupSignedAt}
        />
        <InspectionRow
          label="Delivery"
          signedAt={inspection?.deliverySignedAt ?? null}
          photoCount={inspection?.photoCounts.Delivery ?? 0}
          onStart={() => startInspection.mutate("Delivery")}
          pending={startInspection.isPending}
          startable={!inspection?.deliverySignedAt}
          // The shell's primary action owns this exact transition in both
          // Telegram and browser fallback modes; never render it twice.
          hideOwnButton={mainButton?.kind === "start-delivery-inspection"}
        />
      </section>

      <section className="space-y-2 tma-panel tma-surface">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-medium text-[var(--tma-text,#0a0a0a)]">Check in</p>
            <p className="text-xs text-[var(--tma-hint,#707579)]">
              {data.latestCheckinAt
                ? `Last check-in ${formatDateUTC(data.latestCheckinAt)}`
                : "No check-ins yet"}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-11 shrink-0"
            isLoading={checkinMutation.isPending}
            onClick={() => checkinMutation.mutate()}
          >
            Check in
          </Button>
        </div>
      </section>

      {/* In-page fallback primary action — ONLY rendered when the Telegram
          MainButton isn't available (plain-browser preview / old client), so
          there is never a duplicate primary action on screen. */}
      {mainButton && !mainButtonAvailable && (
        <Button
          type="button"
          className="h-11 w-full"
          isLoading={mainButton.progress}
          disabled={deliverMutation.isPending || startMutation.isPending || startInspection.isPending}
          onClick={mainButton.onClick}
        >
          {mainButton.text}
        </Button>
      )}

      {/* The delay section above already carries an in-page "Report delay"
          control, so a host WITHOUT SecondaryButton (below 7.10, or browser
          preview) loses nothing — the action is reachable either way and is
          never rendered twice. This note exists so the absence of a fallback
          button here reads as deliberate rather than forgotten. */}
      {secondaryButtonAvailable && canReportDelay && (
        <p className="sr-only">Report delay is available on the secondary button.</p>
      )}
    </div>
  );
}
