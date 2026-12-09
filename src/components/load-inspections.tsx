"use client";

/**
 * Load drawer — "Inspections (eBOL)" section (own file: the drawer is near its
 * LOC budget). Lazy like HistorySection: collapsed by default, the GET fires
 * only once expanded.
 *
 * S5 (TMA-only pivot): the old copy-link mint UI is retired. Per phase
 * (Pickup/Delivery) the ONLY action is [Send to driver] — it POSTs the new
 * org route (/api/loads/inspections/send), which DMs the load's linked driver
 * a Telegram button that opens the Mini App straight to this load. No token or
 * URL is ever handed to this client anymore (the TMA mints its own capture
 * token on demand). Revoke (kills any leftover live web-capture links from the
 * legacy flow) and View BOL are unchanged. Voiding is an admin affordance
 * behind an inline confirm WITH a required reason (the blocklist alert()
 * precedent said "no browser prompts" — this is the minimal in-place form
 * instead).
 */
import * as React from "react";
import { CaretDown, ArrowSquareOut, PaperPlaneTilt } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { cn } from "@/lib/utils";
import {
  INSPECTION_PHASES,
  isPhaseSigned,
  type InspectionPhase,
} from "@/lib/inspection-shared";
import {
  useLoadInspection,
  useSendInspection,
  useRevokeInspectionToken,
  useVoidInspection,
  type LoadInspectionSummary,
} from "@/lib/hooks/use-inspections";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import type { OrderVehicle } from "@/lib/hooks/use-loads";

function phaseChip(
  inspection: LoadInspectionSummary | null | undefined,
  phase: InspectionPhase
): { label: string; variant: "neutral" | "info" | "success" } {
  if (!inspection) return { label: "Not started", variant: "neutral" };
  if (isPhaseSigned(inspection, phase)) {
    const at = phase === "Pickup" ? inspection.pickupSignedAt : inspection.deliverySignedAt;
    return {
      label: `Signed ✓ ${at ? new Date(at).toLocaleDateString() : ""}`.trim(),
      variant: "success",
    };
  }
  if (
    inspection.photoCounts[phase] > 0 ||
    inspection.damageCounts[phase] > 0 ||
    inspection.activeTokens[phase]
  ) {
    return { label: "In progress", variant: "info" };
  }
  return { label: "Not started", variant: "neutral" };
}

export function LoadInspectionsSection({
  loadId,
  loadNumber,
  vehicles,
  canManage,
  canVoid,
}: {
  loadId: string;
  loadNumber: string | null;
  vehicles: OrderVehicle[];
  canManage: boolean;
  canVoid: boolean;
}) {
  const vehicleSelectId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [vehicleId, setVehicleId] = React.useState(vehicles[0]?.id ?? "");
  React.useEffect(() => {
    if (!vehicles.some((vehicle) => vehicle.id === vehicleId)) {
      setVehicleId(vehicles[0]?.id ?? "");
    }
  }, [vehicleId, vehicles]);
  const { data: inspection, isLoading, isError, refetch } = useLoadInspection(loadId, {
    enabled: open,
    vehicleId,
  });
  const send = useSendInspection();
  const revoke = useRevokeInspectionToken();
  const voidMut = useVoidInspection();
  // Success feedback per phase: "Sent to <name>" + a subtle timestamp, kept only
  // for THIS drawer session (the route doesn't persist a last-sent stamp yet).
  const [sentInfo, setSentInfo] = React.useState<Partial<Record<InspectionPhase, { to: string; at: string }>>>({});
  // Last send error per phase — rendered as a small persistent hint (not just a
  // toast that disappears) so a dispatcher who navigates away and back still
  // sees why the last attempt failed (e.g. "Driver not connected"). The route
  // 409s with the actionable message; we render it verbatim.
  const [sendError, setSendError] = React.useState<Partial<Record<InspectionPhase, string>>>({});
  const [voidOpen, setVoidOpen] = React.useState(false);
  const [voidReason, setVoidReason] = React.useState("");

  const sendToDriver = (phase: InspectionPhase) => {
    if (!canManage) return;
    setSendError((s) => ({ ...s, [phase]: undefined }));
    send.mutate(
      { loadId, vehicleId, phase },
      {
        onSuccess: (data) => {
          setSentInfo((s) => ({ ...s, [phase]: { to: data.sentTo, at: data.at } }));
          setSendError((s) => ({ ...s, [phase]: undefined }));
          toast.success(`Sent to ${data.sentTo} on Telegram`);
        },
        // The route's error messages are already actionable (e.g. "Driver isn't
        // connected to Telegram — send them an invite from the Drivers page") —
        // surface verbatim as both a toast AND a persistent inline hint.
        onError: (e) => {
          setSendError((s) => ({ ...s, [phase]: e.message }));
          toast.error(e.message);
        },
      }
    );
  };

  const signedAny =
    inspection != null &&
    (inspection.status === "PickupSigned" || inspection.status === "Completed");

  return (
    <div className="space-y-3">
      <Button
        onClick={() => setOpen((o) => !o)}
        variant="ghost"
        className="w-full h-auto justify-between px-0 text-xs font-semibold text-foreground uppercase tracking-wide hover:bg-transparent"
      >
        Inspections (eBOL)
        <CaretDown
          className={cn("w-3.5 h-3.5 text-muted-foreground transition-transform", open && "rotate-180")}
          weight="bold"
        />
      </Button>

      {open &&
        (isLoading ? (
          <div className="space-y-2">
            {[0, 1].map((i) => (
              <div key={i} className="h-14 rounded-md bg-muted/60 animate-pulse" />
            ))}
          </div>
        ) : isError ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5">
            <span className="text-sm text-danger">Couldn&apos;t load inspections.</span>
            <Button
              onClick={() => void refetch()}
              variant="ghost"
              className="h-auto shrink-0 px-0 text-xs font-medium text-danger hover:bg-transparent hover:underline"
            >
              Retry
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {vehicles.length > 1 && (
              <div className="space-y-1 text-xs">
                <Label
                  htmlFor={vehicleSelectId}
                  className="font-medium text-muted-foreground"
                >
                  Vehicle for this BOL
                </Label>
                <Select value={vehicleId} onValueChange={setVehicleId}>
                  <SelectTrigger id={vehicleSelectId} className="h-10 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                  {vehicles.map((vehicle) => (
                      <SelectItem key={vehicle.id} value={vehicle.id}>
                      Vehicle {vehicle.position} · {vehicle.vehicleInfo || vehicle.rawVin || "Unidentified"}
                      </SelectItem>
                  ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {INSPECTION_PHASES.map((phase) => {
              const chip = phaseChip(inspection, phase);
              const hasLink = inspection?.activeTokens[phase] ?? false;
              const sending = send.isPending && send.variables?.phase === phase;
              const revoking = revoke.isPending && revoke.variables?.phase === phase;
              const sent = sentInfo[phase];
              const phaseAlreadySigned = inspection ? isPhaseSigned(inspection, phase) : false;
              return (
                <div key={phase} data-phase={phase} className="rounded-md border px-3 py-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-medium text-foreground">{phase}</span>
                      <Badge variant={chip.variant}>{chip.label}</Badge>
                    </div>
                    <span className="text-xs text-muted-foreground shrink-0 tabular-nums">
                      {inspection ? `${inspection.photoCounts[phase]} photos` : "0 photos"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canManage && !phaseAlreadySigned && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => sendToDriver(phase)}
                        isLoading={sending}
                      >
                        <PaperPlaneTilt className="size-3.5" weight="bold" />
                        Send to driver
                      </Button>
                    )}
                    {canManage && hasLink && inspection && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          revoke.mutate(
                            { id: inspection.id, phase },
                            {
                              onSuccess: () =>
                                setSentInfo((s) => {
                                  const next = { ...s };
                                  delete next[phase];
                                  return next;
                                }),
                            }
                          )
                        }
                        isLoading={revoking}
                      >
                        Revoke
                      </Button>
                    )}
                    {signedAny && inspection && phaseAlreadySigned && (
                      <Button
                        href={`/inspections/${inspection.id}`}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`View BOL${loadNumber ? ` for load ${loadNumber}` : ""}`}
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                      >
                        <ArrowSquareOut className="size-3.5" weight="bold" />
                        View BOL
                      </Button>
                    )}
                  </div>
                  {sent && (
                    <p className="text-xs text-muted-foreground">
                      Sent {new Date(sent.at).toLocaleString()}
                    </p>
                  )}
                  {sendError[phase] && (
                    <p className="text-xs text-danger" role="alert">
                      {sendError[phase]}
                    </p>
                  )}
                </div>
              );
            })}

            {inspection && canVoid && (
              <div className="space-y-2">
                {voidOpen ? (
                  <div className="rounded-md border border-danger/30 bg-danger-bg/40 p-3 space-y-2">
                    <p className="text-xs text-foreground">
                      Voiding is permanent — capture progress leaves the BOL flow and all live
                      links are revoked. A new inspection can be created afterwards.
                    </p>
                    <Input
                      uiSize="sm"
                      value={voidReason}
                      onChange={(e) => setVoidReason(e.target.value)}
                      placeholder="Reason (required)"
                      maxLength={500}
                      aria-label="Void reason"
                    />
                    <div className="flex gap-2">
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={!voidReason.trim()}
                        isLoading={voidMut.isPending}
                        onClick={() =>
                          voidMut.mutate(
                            { id: inspection.id, voidReason: voidReason.trim() },
                            {
                              onSuccess: () => {
                                toast.success("Inspection voided.");
                                setVoidOpen(false);
                                setVoidReason("");
                                setSentInfo({});
                              },
                            }
                          )
                        }
                      >
                        Void inspection
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setVoidOpen(false);
                          setVoidReason("");
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-0 text-xs text-muted-foreground hover:bg-transparent hover:text-danger hover:underline"
                    onClick={() => setVoidOpen(true)}
                  >
                    Void inspection
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
    </div>
  );
}
