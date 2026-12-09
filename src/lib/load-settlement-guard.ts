/**
 * P0-1 — settled-load edit guard (financial-architecture-audit §2).
 *
 * A load whose driver-pay has been SETTLED on a finalized statement is payroll
 * history: its SettlementLine snapshot is frozen, and `Load.settledOnSettlementId`
 * records which statement paid it. Editing the load's money afterwards
 * (`grossRate`, `driverPay`, `driverId`, or the invoice financials) silently makes
 * the stored statement disagree with its own lines — Load↔Statement reconciliation
 * breaks with no error surfaced (defect class C-2: the settlement engine enforces
 * its own immutability, but the loads PUT never checked it).
 *
 * This is the server-side ENFORCEMENT (not a display guard): the loads PUT calls
 * `assertSettledLoadEditable` inside the SAME transaction as the read of the load,
 * so there's no TOCTOU gap. A non-money edit (notes, dates, status, carrier text)
 * is allowed to proceed even on a settled load — only money-outcome-affecting keys
 * are rejected.
 *
 * Zero server imports on purpose (pure predicate) so it's unit-testable and can be
 * shared without pulling `db`/`with-org` into a client bundle (defect class C-8).
 */

/**
 * The keys on a load-update body whose change would alter a money OUTCOME the
 * settlement already captured. Editing any of these on a settled load is what we
 * reject.
 *
 *  - grossRate / driverPay: re-derive the split (settle/settleManual) → change
 *    the driver payable that was already settled.
 *  - driverId: reassigning changes whose margin drives the split, and whose
 *    payroll the load belongs to.
 *
 * Deliberately NOT locked — the AR side (invoiceStatus / dueDate / paidDate):
 * a settlement freezes the DRIVER-PAY side of the load; the broker's invoice
 * lifecycle continues independently and usually completes AFTER settlement
 * (drivers are paid weekly, brokers pay on terms). Blocking invoiceStatus here
 * would make a settled load permanently unmarkable-Paid on the web while the
 * Telegram `paid:` path (bot.ts) happily marks it — inconsistent enforcement
 * and a blocked real workflow. The statement's own lines snapshot driver pay,
 * not invoice state, so an AR transition cannot desync it. (Main-loop QA catch
 * on the original A1 draft, 2026-07-07.)
 *
 * Also NOT money-affecting (allowed on a settled load): notes, origin/
 * destination, pickup/delivery/promised dates, distanceMiles (reporting only),
 * carrier/vehicle/vin text, specialInstructions, status.
 */
export const SETTLED_LOAD_LOCKED_FINANCIAL_KEYS = [
  "grossRate",
  "driverPay",
] as const;

/** The shape the guard needs off the current (persisted) load. */
export interface SettledLoadState {
  /** The statement this load's pay was settled ON (null = unsettled). */
  settledOnSettlementId: string | null;
  /** Does any SettlementLine of kind "load" reference this load? A defensive
   *  second signal: settledOnSettlementId is the canonical stamp, but a load
   *  line can exist on a Draft statement before finalize stamps the load. Either
   *  signal means "this load is already on a statement" and money edits must be
   *  blocked. */
  hasLoadSettlementLine: boolean;
  /** Active membership in a Trip already stamped to a statement. Defense in
   * depth for historical/inconsistent rows even though new finalization also
   * stamps every child Load directly. */
  hasSettledTripMembership: boolean;
}

/** The subset of a PUT /api/loads body the guard inspects. `financials` may carry
 *  any of the money keys; `driverId` lives at the top level. All optional — a
 *  PATCH only sends what changed. */
export interface LoadEditPatch {
  driverId?: string | null;
  financials?: Record<string, unknown> | null;
}

/**
 * Would this patch change a money outcome on the load? True if it sends a
 * driverId (reassign/clear) OR any locked financial key with a non-undefined
 * value. A key present but `undefined` is "not sent" and does not count.
 *
 * `driverId` counts whenever it is PRESENT in the body (including an explicit ""
 * clear or null) — the caller has already normalized "" → null before the guard,
 * and either is a reassignment of who the load's pay belongs to. Callers that
 * want to allow a same-driver no-op should compare against the current driver
 * BEFORE calling (the route does: it only forwards a driverId that actually
 * differs). Here we treat any present driverId as a money-affecting intent.
 */
export function patchTouchesSettledMoney(patch: LoadEditPatch): boolean {
  if (patch.driverId !== undefined) return true;
  const fin = patch.financials;
  if (fin) {
    for (const key of SETTLED_LOAD_LOCKED_FINANCIAL_KEYS) {
      if (fin[key] !== undefined && fin[key] !== null) return true;
    }
  }
  return false;
}

/** Is this load settled (on a statement) — by either canonical signal? */
export function isLoadSettled(state: SettledLoadState): boolean {
  return state.settledOnSettlementId != null ||
    state.hasLoadSettlementLine ||
    state.hasSettledTripMembership;
}

/**
 * The rejection result. `blocked: true` carries a human message naming the
 * statement id so the caller can surface it (409). `blocked: false` = proceed.
 */
export type SettledEditDecision =
  | { blocked: false }
  | { blocked: true; message: string };

/**
 * Decide whether a load edit may proceed. Blocks ONLY when the load is settled
 * AND the patch touches a money outcome; a non-money edit on a settled load, or
 * any edit on an unsettled load, proceeds.
 */
export function decideSettledLoadEdit(
  state: SettledLoadState,
  patch: LoadEditPatch
): SettledEditDecision {
  if (!isLoadSettled(state)) return { blocked: false };
  if (!patchTouchesSettledMoney(patch)) return { blocked: false };
  const stmt = state.settledOnSettlementId
    ? `settlement statement ${state.settledOnSettlementId}`
    : "a finalized settlement statement";
  return {
    blocked: true,
    message:
      `This load's driver pay was already settled on ${stmt}. ` +
      `Void that statement and reissue to change gross rate, driver pay, or driver — ` +
      `editing them here would make the statement disagree with its own lines. ` +
      `Everything else (invoice status, dates, notes) can still be edited.`,
  };
}
