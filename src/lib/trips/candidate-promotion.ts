/**
 * Client-safe bridge from a server-reviewed speculative candidate to the one
 * shared New Load surface. The signed receipts travel beside the editable form
 * defaults; raw coordinate numbers are intentionally not part of the Load
 * create payload.
 */
import type { NewLoadPrefill } from "@/lib/duplicate-load";
import { toDollars } from "@/lib/money";
import type { TripScenarioCandidateInput } from "./scenario-contract";

interface PromotionRouteFacts {
  origin?: string | null;
  originAddress?: string | null;
  destination?: string | null;
  destinationAddress?: string | null;
}

/**
 * A promoted receipt pair is all-or-nothing. Editing any signed display fact is
 * an intentional switch back to ordinary Load creation and server geocoding.
 */
export function unchangedTripLocationReceipts(input: {
  receipts: { pickup: string; delivery: string } | undefined;
  initial: PromotionRouteFacts | null | undefined;
  submitted: PromotionRouteFacts;
}): { pickup: string; delivery: string } | undefined {
  if (!input.receipts || !input.initial) return undefined;
  const same = (left: string | null | undefined, right: string | null | undefined) =>
    (left ?? "") === (right ?? "");
  return same(input.submitted.origin, input.initial.origin) &&
    same(input.submitted.originAddress, input.initial.originAddress) &&
    same(input.submitted.destination, input.initial.destination) &&
    same(input.submitted.destinationAddress, input.initial.destinationAddress)
    ? input.receipts
    : undefined;
}

export function tripCandidateLoadPrefill(input: {
  candidate: TripScenarioCandidateInput;
  driverId?: string;
  pickupDate: string;
}): NewLoadPrefill | null {
  const { candidate } = input;
  if (
    candidate.pickup.storage !== "permanent" ||
    candidate.delivery.storage !== "permanent"
  ) {
    return null;
  }
  return {
    driverId: input.driverId,
    tripLocationReceipts: {
      pickup: candidate.pickup.receipt,
      delivery: candidate.delivery.receipt,
    },
    aiData: {
      customerName: candidate.label,
      loadNumber: null,
      vehicleInfo: null,
      vin: null,
      vehicleCount: candidate.vehicleCount,
      origin: candidate.pickup.name,
      originAddress: candidate.pickup.address,
      destination: candidate.delivery.name,
      destinationAddress: candidate.delivery.address,
      pickupDate: input.pickupDate,
      deliveryDate: null,
      promisedDeliveryDate: null,
      distanceMiles: null,
      grossRate: candidate.provisionalGrossCents == null
        ? null
        : toDollars(candidate.provisionalGrossCents),
      driverPay: null,
      paymentTerms: null,
      carrierMC: null,
      specialInstructions: "Promoted from the Trip planning sandbox.",
    },
  };
}
