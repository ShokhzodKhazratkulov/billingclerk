/**
 * Pure projections for the /fleet workspace (FLT-9): human labels and badge
 * variants for a unit row. Never a cuid (C-63). ZERO-SERVER-IMPORT:
 * @/lib/fleet/validation (zod-only) and nothing else.
 */
import type { FleetUnitKind } from "./validation";

export type FleetBadgeVariant = "neutral" | "success" | "info" | "warning" | "error";

export function unitKindLabel(kind: FleetUnitKind): string {
  return kind === "truck" ? "Truck" : "Trailer";
}

/** "2019 Peterbilt 389" / "Peterbilt" / "—": whatever the row knows. */
export function unitDescription(unit: { year: number | null; make: string | null; model: string | null }): string {
  const parts = [unit.year ? String(unit.year) : null, unit.make, unit.model].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(" ") : "—";
}

/** Status is the OPERATING state (Active / OutOfService); `archivedAt` is the
 *  separate retirement tombstone, rendered as its own badge. */
export function unitStatusBadge(status: string): { variant: FleetBadgeVariant; label: string } {
  if (status === "Active") return { variant: "success", label: "Active" };
  if (status === "OutOfService") return { variant: "error", label: "Out of service" };
  return { variant: "neutral", label: status };
}

/** The attention tone for a unit's compliance column: expired beats due. */
export function docsAttentionBadge(docs: { expired: number; due: number }): { variant: FleetBadgeVariant; label: string } {
  if (docs.expired > 0) return { variant: "error", label: `${docs.expired} expired` };
  if (docs.due > 0) return { variant: "warning", label: `${docs.due} due` };
  // This input counts expiry alerts, not document coverage. An empty file also
  // has no alerts and must never receive a green verification claim.
  return { variant: "neutral", label: "No expiry alerts" };
}

/** The attention tone for a unit's preventive-maintenance column. */
export function maintenanceBadge(m: { overdue: number; dueSoon: number }): { variant: FleetBadgeVariant; label: string } {
  if (m.overdue > 0) return { variant: "error", label: `${m.overdue} overdue` };
  if (m.dueSoon > 0) return { variant: "warning", label: `${m.dueSoon} due soon` };
  return { variant: "neutral", label: "—" };
}

export function defectsBadge(openDefects: number): { variant: FleetBadgeVariant; label: string } {
  return openDefects > 0
    ? { variant: "warning", label: `${openDefects} open` }
    : { variant: "neutral", label: "None" };
}

/** "Jane Doe, John Roe" or "Unassigned". */
export function assignedDriversLabel(drivers: ReadonlyArray<{ name: string }>): string {
  return drivers.length ? drivers.map((d) => d.name).join(", ") : "Unassigned";
}

export function unitHref(kind: FleetUnitKind, id: string): string {
  return `/fleet/${kind}/${encodeURIComponent(id)}`;
}
