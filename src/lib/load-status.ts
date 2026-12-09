/**
 * Load status transition side-effects (extracted from the web PUT /api/loads so
 * the Driver TMA's "Mark delivered" and the web edit share ONE authority for what
 * "becoming Delivered" does — never two drifting copies of the due-date / delivery
 * -date rules).
 *
 * The ONLY transition modeled here is → Delivered, because it's the one with
 * financial + date side-effects (dueDate derivation, deliveryDate stamp-once).
 * The web PUT does much more (driver re-settle, tri-state clears, invoiceStatus)
 * that is edit-form-specific and stays in the route; this helper isolates the two
 * Delivered effects both surfaces must agree on.
 *
 * PURE: no I/O. Callers thread the result into their own withOrg update. `now` is
 * injected so tests pin exact dates and the two effects can never disagree with
 * the wall clock the route already read.
 *
 * PARITY with the pre-extraction web PUT (proven in load-status.test.ts):
 *  - autoDueDate: set when the load is BECOMING Delivered (or terms are being
 *    added to an already-Delivered load that still has no due date), computed via
 *    calculateDueDate(now, terms) — the ONE terms→due-date authority. Never
 *    overwrites an incoming/existing dueDate (the caller's resolveDueDatePatch
 *    still wins for an explicit set; autoDueDate only fills the gap).
 *  - deliveryDate: stamped to `now` EXACTLY ONCE — only when becoming Delivered,
 *    the load has no prior deliveryDate, AND the caller isn't providing an
 *    explicit deliveryDate. Re-saving a Delivered load never moves the date.
 */
import type { Load, Financials } from "@prisma/client";
import { calculateDueDate } from "@/lib/date-utils";

/** The minimal current-load shape applyDeliveredPatch reads. */
export interface DeliveredPatchLoad {
  status: string;
  paymentTerms: string | null;
  deliveryDate: Date | null;
}

/** The minimal current-financials shape (its existing dueDate). Null = no row. */
export interface DeliveredPatchFinancials {
  dueDate: Date | null;
}

/** Caller intent that modulates the transition, mirroring the web PUT inputs. */
export interface DeliveredPatchIntent {
  /** The status the caller is setting this request (undefined = unchanged). */
  nextStatus?: string;
  /** A payment-terms change this request carries (undefined = unchanged). */
  nextPaymentTerms?: string | null;
  /** An explicit deliveryDate the caller is providing (suppresses the now-stamp). */
  explicitDeliveryDate?: Date | null;
  /** An explicit dueDate the caller is providing (suppresses the auto-calc). */
  hasIncomingDueDate?: boolean;
}

/** What to write. `autoDueDate` is set only when this request should derive one;
 *  `stampDeliveryDate` true means write deliveryDate=now. Both undefined/false
 *  means the Delivered side-effects don't apply to this request. */
export interface DeliveredPatch {
  autoDueDate?: Date;
  stampDeliveryDate: boolean;
}

/** Every server-side →Delivered writer clears an active operational delay. */
export const DELIVERED_DELAY_CLEAR = { delayReason: null, delayedAt: null } as const;

/**
 * Compute the → Delivered side-effects for a load update.
 *
 * Mirrors the web PUT exactly:
 *   isBecomingDelivered      = nextStatus === "Delivered" && current.status !== "Delivered"
 *   isUpdatingTermsOnDelivered = nextPaymentTerms set && (nextStatus==="Delivered" || current
 *                                is Delivered) && no incoming dueDate && no existing dueDate
 *   → autoDueDate = calculateDueDate(now, terms) when either holds and terms exist
 *   stampDeliveryDate = isBecomingDelivered && !current.deliveryDate && explicitDeliveryDate == null
 */
export function applyDeliveredPatch(
  load: DeliveredPatchLoad,
  financials: DeliveredPatchFinancials | null,
  intent: DeliveredPatchIntent,
  now: Date = new Date()
): DeliveredPatch {
  const isBecomingDelivered = intent.nextStatus === "Delivered" && load.status !== "Delivered";
  const isUpdatingTermsOnDelivered =
    !!intent.nextPaymentTerms &&
    (intent.nextStatus === "Delivered" || load.status === "Delivered") &&
    !intent.hasIncomingDueDate &&
    !financials?.dueDate;

  let autoDueDate: Date | undefined;
  if (isBecomingDelivered || isUpdatingTermsOnDelivered) {
    const terms = intent.nextPaymentTerms || load.paymentTerms;
    if (terms) autoDueDate = calculateDueDate(now, terms);
  }

  const stampDeliveryDate =
    isBecomingDelivered && !load.deliveryDate && intent.explicitDeliveryDate == null;

  return { ...(autoDueDate ? { autoDueDate } : {}), stampDeliveryDate };
}

// Type-only re-exports to keep the Prisma model shapes reachable by callers that
// want the full row types (the route passes real Load/Financials rows in).
export type { Load, Financials };
