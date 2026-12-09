/**
 * Pure cache transforms for the shared load mutation.
 *
 * The PUT response contains canonical load scalars + financials, while the GET
 * cache also carries joined driver/customer/equipment/order data. Replacing a
 * cached GET row with the PUT response drops those joins; waiting for a refetch
 * leaves controlled fields showing their old value in the meantime. These
 * helpers preserve the richer read shape while keeping the edited controls
 * coherent immediately.
 */
import type {
  FinancialsInput,
  Load,
  LoadUpdateResult,
  UpdateLoadInput,
} from "@/lib/hooks/load-types";
import { parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";

/** Convert a canonical GET timestamp back to the strict date-day PUT contract. */
export function loadWireDateDay(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  if (parseDateDayStrict(value)) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : toDayStringUTC(parsed);
}

/**
 * Orders callbacks from independent `useUpdateLoad` instances. A drawer edit
 * and a board edit can target the same load concurrently; the older response
 * must never overwrite the newer optimistic value merely because the network
 * completed out of order.
 */
export class LoadMutationRevisionTracker {
  private nextRevision = 0;
  private readonly latestByLoad = new Map<string, number>();

  issue(loadId: string): number {
    const revision = ++this.nextRevision;
    this.latestByLoad.set(loadId, revision);
    return revision;
  }

  isLatest(loadId: string, revision: number): boolean {
    return this.latestByLoad.get(loadId) === revision;
  }

  finish(loadId: string, revision: number): void {
    if (this.isLatest(loadId, revision)) this.latestByLoad.delete(loadId);
  }
}

export const loadMutationRevisions = new LoadMutationRevisionTracker();

/**
 * Serialize HTTP writes for one load across every mounted useUpdateLoad hook in
 * this browser runtime. Optimistic updates can still render immediately, but
 * the server observes the same action order the operator produced. A rejected
 * request never poisons the queue, and unrelated loads remain fully parallel.
 */
export class LoadMutationQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(loadId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(loadId) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.then(
      () => undefined,
      () => undefined
    );
    this.tails.set(loadId, tail);
    return result.finally(() => {
      if (this.tails.get(loadId) === tail) this.tails.delete(loadId);
    });
  }
}

export const loadMutationQueue = new LoadMutationQueue();

export const OPTIMISTIC_LOAD_FIELDS = [
  "status",
  "additionalNotes",
  "paymentTerms",
  "vehicleInfo",
  "driverId",
  "driverAssigned",
  "pickupDate",
  "deliveryDate",
  "promisedDeliveryDate",
  "paymentMethod",
  "origin",
  "destination",
  "originAddress",
  "destinationAddress",
  "distanceMiles",
  "loadNumber",
  "customerName",
  "carrierName",
  "carrierMC",
] as const;

const OPTIMISTIC_FINANCIAL_FIELDS = ["invoiceStatus", "dueDate"] as const;
const CLEARABLE_RELATION_IDS = ["driverId"] as const;

function normalizeRelationIds(load: Load): Load {
  const next = { ...load };
  if (next.driver?.id !== next.driverId) next.driver = null;
  if (next.truck?.id !== next.truckId) next.truck = null;
  if (next.trailer?.id !== next.trailerId) next.trailer = null;
  if (next.customer?.id !== next.customerId) next.customer = null;
  return next;
}

/** Apply only display-safe wire fields. Money inputs stay off the optimistic path. */
export function optimisticLoadMerge(load: Load, patch: UpdateLoadInput): Load {
  const next = { ...load } as Load & Record<string, unknown>;
  const writableNext: Record<string, unknown> = next;
  for (const key of OPTIMISTIC_LOAD_FIELDS) {
    if (patch[key] !== undefined) writableNext[key] = patch[key];
  }
  for (const key of CLEARABLE_RELATION_IDS) {
    if (next[key] === "") next[key] = null;
  }
  if (patch.financials && load.financials) {
    const financials = { ...load.financials } as Load["financials"] & Record<string, unknown>;
    const writableFinancials: Record<string, unknown> = financials;
    for (const key of OPTIMISTIC_FINANCIAL_FIELDS) {
      if (patch.financials[key] !== undefined) writableFinancials[key] = patch.financials[key];
    }
    next.financials = financials;
  }
  return normalizeRelationIds(next);
}

/** Build the strict wire patch used by the shared mutation's Undo action. */
export function inverseLoadPatch(
  before: Load,
  patch: UpdateLoadInput
): UpdateLoadInput | null {
  const inversePatch: UpdateLoadInput = { id: before.id, __undo: true };
  const inverse = inversePatch as UpdateLoadInput & Record<string, unknown>;
  let any = false;
  for (const key of Object.keys(patch)) {
    if (key === "id" || key === "__undo" || key === "financials") continue;
    if (!(OPTIMISTIC_LOAD_FIELDS as readonly string[]).includes(key)) return null;
    if (key === "driverId") {
      inverse[key] = before.driverId ?? "";
    } else if (
      key === "pickupDate" ||
      key === "deliveryDate" ||
      key === "promisedDeliveryDate"
    ) {
      inverse[key] = loadWireDateDay(
        (before as unknown as Record<string, string | null | undefined>)[key]
      );
    } else {
      inverse[key] = (before as unknown as Record<string, unknown>)[key] ?? null;
    }
    any = true;
  }
  if (patch.financials) {
    if (
      patch.financials.grossRate !== undefined ||
      patch.financials.driverPay !== undefined
    ) return null;
    const financials: FinancialsInput = {};
    if (patch.financials.invoiceStatus !== undefined) {
      if (before.financials?.invoiceStatus === "Overdue") return null;
      financials.invoiceStatus = before.financials?.invoiceStatus ?? "Pending";
      any = true;
    }
    if (patch.financials.dueDate !== undefined) {
      financials.dueDate = loadWireDateDay(before.financials?.dueDate);
      any = true;
    }
    if (Object.keys(financials).length) inversePatch.financials = financials;
  }
  return any ? inversePatch : null;
}

/**
 * Merge a successful PUT response over the richer GET row. A changed relation
 * id invalidates its old joined label; the subsequent invalidation refetches the
 * canonical relation without ever pairing a new id with an old name.
 */
export function canonicalLoadUpdateMerge(
  cached: Load,
  result: LoadUpdateResult
): Load {
  return normalizeRelationIds({ ...cached, ...result });
}
