"use client";

/**
 * Trip drawer → Financial tab. Wires the org Trip-pay switch, the actor's role,
 * and the server's compensation state into the presentation panel, and routes
 * both writes through mutations that fan out `invalidateTripCaches` (C-4).
 */
import * as React from "react";
import { Modal } from "antd";
import { Textarea } from "@/components/kit/textarea";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import {
  tripDriverPayFailure,
  useConfirmTripCompensation,
  useTripCompensation,
  useTripCompensationPreview,
  useVoidTripCompensation,
} from "@/lib/hooks/use-trip-compensation";
import { formatUSD } from "@/lib/money";
import type { TripCompensationPreview } from "@/lib/trips/compensation-contract";
import {
  acceptsManualDriverPay,
  deriveTripDriverPayView,
  parseManualDriverPayDollars,
  summarizeTripPayHistory,
} from "@/lib/trips/compensation-view";
import { canViewTripPay } from "@/lib/trips/permissions";
import type { TripDetail } from "@/lib/trips/types";
import {
  TripDriverPayPanel,
  TripMoneyHeadline,
  type TripManualPayControl,
} from "./trip-driver-pay-panel";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-pay-${Date.now()}-${Math.random()}`;
}

export function TripFinancialTab({ trip, role }: { trip: TripDetail; role?: string }) {
  const settingsQuery = useTripSettings();
  const driverPayEnabled = settingsQuery.data?.driverPayEnabled;
  // The server's own gate is `status === "Completed" && completedAt`. Mirroring
  // it here only decides whether to ASK; the route still enforces (C-2). It
  // stops an un-completed Trip from re-issuing the same 409 GET on every visit.
  const tripCompleted = trip.status === "Completed" && trip.completedAt != null;
  const compensation = useTripCompensation(
    trip.id,
    driverPayEnabled === true && canViewTripPay(role) && tripCompleted
  );
  const manualPreview = useTripCompensationPreview(trip.id);
  const confirm = useConfirmTripCompensation(trip.id);
  const voidPay = useVoidTripCompensation(trip.id);
  const [manualDollars, setManualDollars] = React.useState("");
  const [manualError, setManualError] = React.useState<string | null>(null);
  const [manualResult, setManualResult] = React.useState<
    { preview: TripCompensationPreview; cents: number } | null
  >(null);
  const [voidReason, setVoidReason] = React.useState("");
  const [voidOpen, setVoidOpen] = React.useState(false);

  const view = deriveTripDriverPayView({
    driverPayEnabled,
    role,
    tripCompleted,
    history: summarizeTripPayHistory(trip.activity),
    preview: manualResult?.preview ?? compensation.data,
    manual: manualResult !== null,
    failure: settingsQuery.isError
      ? tripDriverPayFailure(settingsQuery.error)
      : manualResult
        ? null
        : tripDriverPayFailure(compensation.error),
  });
  const confirmedPayCents = view.kind === "recorded" ? view.record.driverPayCents : null;
  const recordStatus = view.kind === "recorded" ? view.record.status : "Confirmed";

  // Manual entry is offered only where the server can actually settle without a
  // policy: no resolvable policy, or a Manual-basis policy.
  const manual: TripManualPayControl | null =
    view.kind === "blocked" && acceptsManualDriverPay(view.code) && canViewTripPay(role)
      ? {
          value: manualDollars,
          error: manualError,
          pending: manualPreview.isPending,
          onChange: (value) => {
            setManualDollars(value);
            setManualError(null);
          },
          onPreview: () => {
            const parsed = parseManualDriverPayDollars(manualDollars);
            if (!parsed.ok) {
              setManualError(parsed.message);
              return;
            }
            setManualError(null);
            manualPreview.mutate(
              { manualDriverPayCents: parsed.cents },
              {
                onSuccess: (preview) => setManualResult({ preview, cents: parsed.cents }),
              }
            );
          },
        }
      : null;

  const closeVoid = () => {
    setVoidOpen(false);
    setVoidReason("");
  };

  return (
    <div className="space-y-6 py-2">
      <TripMoneyHeadline
        label="Allocated gross"
        amount={trip.grossCents == null ? "Not fully allocated" : formatUSD(trip.grossCents)}
        note="Gross is the sum of confirmed load allocations. Missing or draft allocations are never shown as zero."
      />
      <dl>
        <div className="border-b border-border/70 py-3 last:border-0">
          <dt className="text-3xs font-semibold uppercase tracking-[0.13em] text-muted-foreground">
            Planned miles
          </dt>
          <dd className="mt-1 text-sm font-semibold text-foreground">
            {trip.plannedMiles == null ? "Not available" : `${trip.plannedMiles.toLocaleString()} mi`}
          </dd>
        </div>
      </dl>
      <TripDriverPayPanel
        view={view}
        role={role}
        history={summarizeTripPayHistory(trip.activity)}
        pending={confirm.isPending || voidPay.isPending}
        writeError={tripDriverPayFailure(confirm.error ?? voidPay.error)}
        manual={manual}
        onConfirm={() => confirm.mutate({
          requestId: requestId(),
          ...(manualResult ? { manualDriverPayCents: manualResult.cents } : {}),
        })}
        onVoidRequest={() => setVoidOpen(true)}
      />
      <Modal
        open={voidOpen}
        title={recordStatus === "Confirmed" ? "Void confirmed driver pay" : "Void draft driver pay"}
        onCancel={closeVoid}
        okText={recordStatus === "Confirmed" ? "Void driver pay" : "Void draft pay"}
        okButtonProps={{ danger: true, disabled: voidReason.trim().length < 3 }}
        confirmLoading={voidPay.isPending}
        onOk={() => voidPay.mutate(
          { requestId: requestId(), reason: voidReason.trim() },
          { onSuccess: closeVoid }
        )}
        destroyOnHidden
      >
        <p className="text-sm">
          Void the <strong>{recordStatus}</strong> driver-pay record{" "}
          <strong className="font-mono tabular-nums">
            {confirmedPayCents == null ? "on this Trip" : `of ${formatUSD(confirmedPayCents)}`}
          </strong>{" "}
          for Trip <strong className="font-mono">{trip.tripNumber}</strong>? The funding loads are
          released and the record pays nothing.
        </p>
        <label
          htmlFor="trip-compensation-void-reason"
          className="mt-4 block text-xs font-semibold text-muted-foreground"
        >
          Reason
          <Textarea
            id="trip-compensation-void-reason"
            className="mt-1"
            value={voidReason}
            maxLength={500}
            placeholder="Required — recorded in the Trip audit trail"
            onChange={(event) => setVoidReason(event.target.value)}
          />
        </label>
      </Modal>
    </div>
  );
}
