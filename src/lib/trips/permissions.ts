import type { Role } from "@/lib/role-types";

export const TRIP_PLANNING_ROLES = [
  "owner",
  "admin",
  "dispatcher",
] as const satisfies readonly Role[];

export type TripPlanningRole = (typeof TRIP_PLANNING_ROLES)[number];

/** Client mirror of Trip write routes; requireRole always grants the org owner. */
export function canPlanTrips(
  role: string | null | undefined
): role is TripPlanningRole {
  return TRIP_PLANNING_ROLES.some((allowed) => allowed === role);
}

/**
 * Client mirror of the compensation READ surface — GET
 * /api/trips/{id}/compensation and POST .../compensation/preview both run
 * requireRole(["admin", "dispatcher", "accountant"]), and requireRole always
 * grants the org owner.
 */
export const TRIP_PAY_VIEW_ROLES = [
  "owner",
  "admin",
  "dispatcher",
  "accountant",
] as const satisfies readonly Role[];

/**
 * Client mirror of the compensation WRITE surface — POST (confirm) and DELETE
 * (void) on /api/trips/{id}/compensation run requireRole(["admin",
 * "accountant"]), plus the owner bypass. Dispatchers may READ a preview and may
 * NOT confirm or void.
 *
 * Hiding a button is convenience only: the route is the enforcement. Never
 * treat this list as the guard (defect class C-2).
 */
export const TRIP_PAY_WRITE_ROLES = [
  "owner",
  "admin",
  "accountant",
] as const satisfies readonly Role[];

export type TripPayViewRole = (typeof TRIP_PAY_VIEW_ROLES)[number];
export type TripPayWriteRole = (typeof TRIP_PAY_WRITE_ROLES)[number];

export function canViewTripPay(
  role: string | null | undefined
): role is TripPayViewRole {
  return TRIP_PAY_VIEW_ROLES.some((allowed) => allowed === role);
}

export function canWriteTripPay(
  role: string | null | undefined
): role is TripPayWriteRole {
  return TRIP_PAY_WRITE_ROLES.some((allowed) => allowed === role);
}

/**
 * Client mirror of the compensation-POLICY surface —
 * /api/trips/compensation-policies. GET runs requireRole(["admin",
 * "dispatcher", "accountant"]); POST (new effective-dated revision) and DELETE
 * (end the active policy) run requireRole(["admin"]) ALONE, a narrower grant
 * than the per-Trip confirm/void, which also admits an accountant.
 *
 * Both writes additionally run `requireTripWritesEnabledTx`, so the org Trip
 * switch refuses them regardless of role. Drawing a control is convenience
 * only: the route is the enforcement (defect class C-2).
 */
export const TRIP_POLICY_VIEW_ROLES = [
  "owner",
  "admin",
  "dispatcher",
  "accountant",
] as const satisfies readonly Role[];

export const TRIP_POLICY_WRITE_ROLES = ["owner", "admin"] as const satisfies readonly Role[];

export type TripPolicyViewRole = (typeof TRIP_POLICY_VIEW_ROLES)[number];
export type TripPolicyWriteRole = (typeof TRIP_POLICY_WRITE_ROLES)[number];

export function canViewTripPayPolicy(
  role: string | null | undefined
): role is TripPolicyViewRole {
  return TRIP_POLICY_VIEW_ROLES.some((allowed) => allowed === role);
}

export function canWriteTripPayPolicy(
  role: string | null | undefined
): role is TripPolicyWriteRole {
  return TRIP_POLICY_WRITE_ROLES.some((allowed) => allowed === role);
}
