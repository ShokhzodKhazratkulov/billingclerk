/**
 * Fleet selector decision logic (Trip Operations PR 1.2) — how the equipment
 * picker filters, labels and empties out.
 *
 * ZERO-SERVER-IMPORT MODULE, same contract as fleet-vocabulary.ts: it imports
 * nothing at all. A `"use client"` component that transitively reaches
 * `db`/`with-org`/`pg` fails `npm run build` with "Can't resolve 'dns'" while
 * tsc and vitest both stay green (defect class C-8).
 *
 * WHY A SEPARATE MODULE and not just inline in the component: vitest runs
 * `environment: "node"` in this repo with no React renderer, so nothing that
 * lives inside a .tsx component can be unit-tested at all. C-4's standing
 * prevention says the rules a renderer-less environment cannot reach belong in
 * a pure module — so every decision the selector makes lives here, and the
 * component is left holding only markup and event wiring.
 */

export interface FleetTruck {
  id: string;
  unitNumber: string;
  vin: string | null;
  make: string | null;
  model: string | null;
  year: number | null;
  status: string;
}

export interface FleetTrailer {
  id: string;
  unitNumber: string;
  vin: string | null;
  trailerType: string;
  nominalVehicleCapacity: number;
  enclosed: boolean;
  inoperableCapable: boolean;
  status: string;
}

export interface FleetAssets {
  trucks: FleetTruck[];
  trailers: FleetTrailer[];
}

export type FleetKind = "truck" | "trailer";

/**
 * How many rows the dropdown shows. The 2026-08-11 production census measured
 * 4 truck numbers (free text) and ZERO trailers, so this cap is headroom for a
 * fleet that grows, not a limit anyone hits today.
 */
export const MAX_FLEET_OPTIONS = 20;

/**
 * UI clear sentinel. Driver route normalization turns it into a stored null;
 * load routes reject equipment keys entirely.
 */
export const EQUIPMENT_CLEAR = "";

/**
 * What the wire carries for a pick. `undefined` from antd's `allowClear` means
 * the operator cleared the field, which is an INTENT to unassign — not "leave
 * it alone" — so it becomes the clear sentinel, never null and never dropped.
 */
export function equipmentPatchValue(picked: string | undefined | null): string {
  return picked == null || picked === "" ? EQUIPMENT_CLEAR : picked;
}

/** Case-insensitive substring match on the two identifiers a human would type. */
function matchesQuery(asset: { unitNumber: string; vin: string | null }, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
    return (
      asset.unitNumber.toLowerCase().includes(needle) ||
      (asset.vin?.toLowerCase().includes(needle) ?? false)
    );
}

/**
 * Filter + cap, client-side.
 *
 * DELIBERATELY NOT a server `?q=` round trip, even though GET /api/fleet
 * supports one. Debouncing the query into a TanStack query key mints a new
 * cache entry per keystroke, and every one of them then has to be invalidated
 * when an inline create lands — the exact shape of C-4 (cache written by one
 * path, read by another, never invalidated). The whole fleet is a handful of
 * rows; one cached list filtered in memory has no such failure mode. This
 * mirrors BrokerCombobox, which filters 382 brokers the same way.
 */
export function filterTrucks(trucks: FleetTruck[], query: string): FleetTruck[] {
  const q = query.trim();
  return trucks.filter((t) => matchesQuery(t, q)).slice(0, MAX_FLEET_OPTIONS);
}

export function filterTrailers(trailers: FleetTrailer[], query: string): FleetTrailer[] {
  const q = query.trim();
  return trailers.filter((t) => matchesQuery(t, q)).slice(0, MAX_FLEET_OPTIONS);
}

/**
 * Unit number first — it is the handle a dispatcher says out loud — then the
 * details that disambiguate two similar units. Empty parts are dropped rather
 * than rendered as gaps, because most production rows carry only a unit number.
 */
export function truckOptionLabel(truck: FleetTruck): string {
  const detail = [truck.year?.toString(), truck.make, truck.model].filter(Boolean).join(" ");
  const parts = [truck.unitNumber, detail || null, truck.status === "OutOfService" ? "out of service" : null];
  return parts.filter(Boolean).join(" · ");
}

/**
 * Capacity is spelled out in the label on purpose. It is plan item P-1, the
 * value the whole Phase-4 capacity engine reads, and it exists nowhere in
 * production — so the one moment it is most likely to be caught wrong is when
 * a dispatcher picks the trailer and sees "7 cars" next to a unit they know
 * holds 9.
 */
export function trailerOptionLabel(trailer: FleetTrailer): string {
  const cars = `${trailer.nominalVehicleCapacity} ${trailer.nominalVehicleCapacity === 1 ? "car" : "cars"}`;
  const parts = [
    trailer.unitNumber,
    trailer.trailerType,
    cars,
    trailer.enclosed ? "enclosed" : null,
    trailer.status === "OutOfService" ? "out of service" : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

/**
 * The empty state distinguishes "you have no fleet yet" from "your search
 * matched nothing" — the census means the FIRST of those is the common
 * first-run case (zero trailers exist in production), and an operator shown a
 * bare "no results" for an empty table has no idea the answer is "create one".
 */
/**
 * CLIENT MIRROR of the server gate on POST /api/fleet, which is
 * `requireRole(["admin","dispatcher"])` with `owner` bypassing every check
 * (require-role.ts). Same contract as canMarkPaidRole: this decides whether the
 * "Add" affordance is DRAWN — it is not the enforcement, and it must never
 * exceed the server's list. C-2 is the class where a hidden button is mistaken
 * for a permission; the button being visible or not changes nothing about what
 * the endpoint accepts.
 */
export function canCreateFleetAsset(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher";
}

/**
 * Keep the CURRENTLY ASSIGNED asset selectable even when it is not in the list.
 *
 * Two ways that happens, both real: the asset was retired after this driver was
 * linked (GET /api/fleet returns only `archivedAt IS NULL`, while the profile
 * retains its current link), or the operator typed a filtering query. Without
 * this, antd renders the raw cuid as the selected label, or nothing at all, and
 * the drawer appears to have lost the assignment.
 */
export function ensureSelectedOption(
  options: Array<{ value: string; label: string; disabled?: boolean }>,
  selectedId: string | null,
  selectedLabel: string | null
): Array<{ value: string; label: string; disabled?: boolean }> {
  if (!selectedId) return options;
  if (options.some((o) => o.value === selectedId)) return options;
  return [{ value: selectedId, label: selectedLabel ?? selectedId }, ...options];
}

export function fleetEmptyMessage(kind: FleetKind, totalCount: number, query: string): string {
  const noun = kind === "truck" ? "truck" : "trailer";
  if (totalCount === 0) return `No ${noun}s yet — add the first one.`;
  if (query.trim()) return `No ${noun} matches "${query.trim()}".`;
  return `No ${noun}s available.`;
}
