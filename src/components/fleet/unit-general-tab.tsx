"use client";

/**
 * The unit page's General tab (FLT-9): the stored facts as a definition
 * grid plus the drivers currently assigned. Read-only; the edit dialog owns
 * writes. Names and unit numbers only, never a cuid (C-63).
 */
import { Badge } from "@/components/kit/badge";
import type { FleetUnitDetail } from "@/lib/hooks/use-fleet-units";
import { assignedDriversLabel } from "@/lib/fleet/view";

function Row({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 py-2">
      <dt className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={mono ? "font-mono text-sm" : "text-sm"}>{value ?? <span className="text-muted-foreground">—</span>}</dd>
    </div>
  );
}

const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? null : String(v));

export function UnitGeneralTab({ detail }: { detail: FleetUnitDetail }) {
  const { unit, derived } = detail;
  return (
    <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2 lg:grid-cols-3">
      <Row label="Unit number" value={unit.unitNumber} />
      <Row label="VIN" value={dash(unit.vin)} mono />
      <Row label="Year" value={dash(unit.year)} />
      <Row label="Make" value={dash(unit.make)} />
      <Row label="Model" value={dash(unit.model)} />
      <Row label="Plate" value={dash([unit.licensePlate, unit.plateState].filter(Boolean).join(" "))} />
      {detail.kind === "truck" ? (
        <>
          <Row label="Ownership" value={dash(detail.unit.ownershipType)} />
          <Row label="Odometer (typed)" value={detail.unit.odometer === null ? null : `${detail.unit.odometer.toLocaleString()} mi`} />
        </>
      ) : (
        <>
          <Row label="Trailer type" value={detail.unit.trailerType} />
          <Row label="Capacity" value={`${detail.unit.nominalVehicleCapacity} vehicles`} />
          <Row label="Max cargo weight" value={detail.unit.maxCargoWeightLbs === null ? null : `${detail.unit.maxCargoWeightLbs.toLocaleString()} lb`} />
          <Row
            label="Configuration"
            value={
              <span className="flex flex-wrap gap-1.5">
                <Badge variant={detail.unit.enclosed ? "info" : "neutral"}>{detail.unit.enclosed ? "Enclosed" : "Open"}</Badge>
                {detail.unit.inoperableCapable ? <Badge variant="info">Inop-capable</Badge> : null}
              </span>
            }
          />
        </>
      )}
      <Row label="Assigned drivers" value={<span className={derived.drivers.length ? "" : "text-muted-foreground"}>{assignedDriversLabel(derived.drivers)}</span>} />
      <Row label="Added" value={new Date(unit.createdAt).toLocaleDateString()} />
    </dl>
  );
}
