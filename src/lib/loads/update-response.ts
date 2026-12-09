import "server-only";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import { CollectionInstructionError } from "./collection-instructions";

import { NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { captureError } from "@/lib/observe";
import { isFkViolation } from "@/lib/prisma-errors";
import {
  BoardPositionScopeError,
  BoardPositionStaleError,
} from "@/lib/load-board-order-server";
import { uniqueViolationResponse } from "@/lib/loads/route-handlers";
import {
  LoadPaymentRoleError,
  LoadPaymentStateStaleError,
} from "@/lib/loads/update-payment";
import { paymentCutoverResponse } from "@/lib/payments/payment-route-support";
import { PAYMENT_ROLE_ERROR_MESSAGE } from "@/lib/payments/payment-permissions";
import { TripCompensationSourceFrozenError } from "@/lib/trips/compensation-guard";

type TaggedResult = Record<string, unknown>;

export interface SuccessfulLoadUpdate {
  id: string;
  driverId: string | null;
  loadNumber: string | null;
  vehicleInfo: string | null;
  origin: string;
  destination: string;
  pickupDate: Date | null;
}

/** Convert expected update exceptions to governed responses; capture the rest. */
export function loadUpdateExceptionResponse(
  error: unknown,
  method: string
): NextResponse {
  if (error instanceof CollectionInstructionError) return NextResponse.json({ error: error.message, code: "COLLECTION_INSTRUCTIONS_LOCKED" }, { status: 409 });
  if (error instanceof PostPaymentError && error.reason === "invoice_sealed") return NextResponse.json({ error: error.message }, { status: 409 });
  const cutover = paymentCutoverResponse(error);
  if (cutover) return cutover;
  if (error instanceof BoardPositionScopeError) {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }
  if (error instanceof BoardPositionStaleError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 409 }
    );
  }
  if (error instanceof MoneyError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof TripCompensationSourceFrozenError) {
    return NextResponse.json(
      {
        error: error.message,
        code: "TRIP_COMPENSATION_FROZEN",
        compensationId: error.compensationId,
      },
      { status: 409 }
    );
  }
  if (error instanceof LoadPaymentStateStaleError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 409 },
    );
  }
  if (error instanceof LoadPaymentRoleError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 403 },
    );
  }
  const duplicate = uniqueViolationResponse(error);
  if (duplicate) return duplicate;
  if (isFkViolation(error)) {
    return NextResponse.json(
      { error: "A referenced record (driver, equipment or broker) no longer exists." },
      { status: 409 }
    );
  }
  captureError(error, { scope: `api.loads.${method}` });
  return NextResponse.json({ error: "Failed to update load" }, { status: 500 });
}

/**
 * Maps transaction short-circuits to their public API response. Keeping this
 * policy outside the already-large route prevents new workflow guards from
 * making the handler harder to review.
 */
export function loadUpdateRejectionResponse(
  result: unknown
): NextResponse | null {
  if (result === null) {
    return NextResponse.json({ error: "Load not found" }, { status: 404 });
  }
  if (!result || typeof result !== "object") return null;
  const tagged = result as TaggedResult;

  if ("invalidSchedule" in tagged) {
    return NextResponse.json({ error: tagged.invalidSchedule, code: "INVALID_LOAD_SCHEDULE" }, { status: 400 });
  }

  if ("settledBlock" in tagged) {
    return NextResponse.json(
      { error: tagged.settledBlock },
      { status: 409 }
    );
  }
  if ("workflowAssignmentBlocked" in tagged) {
    return NextResponse.json(
      { error: tagged.workflowAssignmentBlocked },
      { status: 409 }
    );
  }
  if ("assignmentChangedDuringLock" in tagged) {
    return NextResponse.json(
      {
        error: "This load's driver changed in another session. Refresh and retry.",
        code: "LOAD_ASSIGNMENT_STALE",
      },
      { status: 409 }
    );
  }
  if ("loadTripOwned" in tagged) {
    const owner = tagged.loadTripOwned;
    const tripNumber =
      owner && typeof owner === "object" && "tripNumber" in owner
        ? String(owner.tripNumber)
        : "another trip";
    return NextResponse.json(
      {
        error: `Driver assignment and driver pay for this load are controlled by ${tripNumber}. Open the Trip to make that change.`,
        code: "LOAD_TRIP_OWNED",
      },
      { status: 409 }
    );
  }
  if ("codBilledStatusBlocked" in tagged) {
    return NextResponse.json(
      {
        error:
          "Driver collection load — it cannot enter the invoice lifecycle. Use Pending, or Paid once the cash is collected.",
      },
      { status: 400 }
    );
  }
  if ("codFlipBlocked" in tagged) {
    return NextResponse.json(
      {
        error:
          "This load's invoice is still open (Invoiced/Sent/Overdue) — clear the invoice status before selecting driver collection.",
      },
      { status: 400 }
    );
  }
  if ("driverNotFound" in tagged) {
    return NextResponse.json({ error: "Driver not found" }, { status: 404 });
  }
  // Trip Ops PR 1.2. "or has been retired" is the load-bearing half of these
  // messages: the id CAN be perfectly valid and still be refused, because
  // archivedAt is the only liveness signal on Truck/Trailer and the database
  // would accept a retired asset without complaint. A bare "not found" would
  // send the operator hunting for a typo in an id that exists.
  if ("truckNotFound" in tagged) {
    return NextResponse.json(
      { error: "That truck no longer exists or has been retired." },
      { status: 404 }
    );
  }
  if ("trailerNotFound" in tagged) {
    return NextResponse.json(
      { error: "That trailer no longer exists or has been retired." },
      { status: 404 }
    );
  }
  if ("truckOutOfService" in tagged) {
    return NextResponse.json(
      { error: "That truck is out of service and cannot be assigned." },
      { status: 409 }
    );
  }
  if ("trailerOutOfService" in tagged) {
    return NextResponse.json(
      { error: "That trailer is out of service and cannot be assigned." },
      { status: 409 }
    );
  }
  if ("p6SplitMoneyBlocked" in tagged) {
    return NextResponse.json(
      {
        error:
          "Shared-Order driver and money changes require the reviewed split-allocation workflow.",
      },
      { status: 409 }
    );
  }
  if ("paidRoleBlocked" in tagged) {
    return NextResponse.json(
      { error: PAYMENT_ROLE_ERROR_MESSAGE },
      { status: 403 }
    );
  }
  if ("paidAmountMissing" in tagged) {
    return NextResponse.json(
      {
        error:
          "Marking an invoice Paid requires the amount received (paidAmountCents).",
      },
      { status: 400 }
    );
  }
  if ("paidAmountRejected" in tagged) {
    return NextResponse.json(
      { error: "paidAmountCents can only be set when the invoice is Paid." },
      { status: 400 }
    );
  }
  if ("paidCorrectionBlocked" in tagged) {
    return NextResponse.json(
      { error: "Use Payment History to add or reverse a payment; a posted ledger total cannot be overwritten." },
      { status: 409 }
    );
  }
  if ("paymentVoidReasonMissing" in tagged) {
    return NextResponse.json(
      { error: "A reason is required to reverse payments and leave Paid." },
      { status: 400 }
    );
  }
  if ("paymentReferenceRejected" in tagged) {
    return NextResponse.json(
      { error: "paymentReference can only be set when the invoice is Paid." },
      { status: 400 }
    );
  }
  return null;
}

export function assertSuccessfulLoadUpdate(
  result: unknown
): asserts result is SuccessfulLoadUpdate {
  if (
    !result ||
    typeof result !== "object" ||
    !("id" in result) ||
    typeof result.id !== "string"
  ) {
    throw new Error("Unhandled load update result");
  }
}
