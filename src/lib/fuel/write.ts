import "server-only";
/**
 * THE single writer for FuelTransaction (enforced by the NO_DIRECT_FUEL_WRITE
 * lint selector). Every function takes the caller's withOrg `tx` and
 * returns `{ ok, … } | { ok: false, refusal }`. Money arrives as integer
 * cents already validated at the wire (C-5); nothing here divides.
 *
 * IMPORT (C-16 by construction): the browser maps and previews the file;
 * this writer receives already-normalised rows, resolves each unit number
 * to a LIVE truck and each driver name to an active driver, stamps a
 * fingerprint over the identifying fields, and inserts with
 * `skipDuplicates` (ON CONFLICT DO NOTHING against the partial unique) so
 * re-importing the same statement inserts nothing twice. Rows whose unit
 * cannot be resolved are reported back, never guessed (REF §5 G6).
 */
import { createHash } from "node:crypto";
import type { FuelTransaction, Prisma } from "@prisma/client";
import { parseDateDayStrict } from "@/lib/date-utils";
import type { FuelCreateInput, FuelImportInput, FuelUpdateInput } from "./validation";

export const FUEL_REFUSAL_STATUS = {
  "not-found": 404,
  "truck-not-found": 404,
  "driver-not-found": 404,
  "voided": 409,
  "charged-back": 409,
} as const;
export type FuelRefusalCode = keyof typeof FUEL_REFUSAL_STATUS;
export interface FuelRefusal { code: FuelRefusalCode; status: number; detail?: Record<string, unknown> }
type Refused = { ok: false; refusal: FuelRefusal };
export type FuelResult = { ok: true; row: FuelTransaction; before?: Record<string, unknown> } | Refused;
export interface FuelActor { userId: string; email: string }

function refuse(code: FuelRefusalCode, detail?: Record<string, unknown>): Refused {
  return { ok: false, refusal: { code, status: FUEL_REFUSAL_STATUS[code], ...(detail ? { detail } : {}) } };
}
function dayToDate(value: string): Date {
  const parsed = parseDateDayStrict(value);
  if (!parsed) throw new Error(`fuel write: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return parsed;
}

async function resolveRefs(tx: Prisma.TransactionClient, orgId: string, ids: { truckId?: string; driverId?: string | null }): Promise<Refused | null> {
  const one = { select: { id: true } } as const;
  if (ids.truckId && !(await tx.truck.findFirst({ where: { id: ids.truckId, orgId, archivedAt: null }, ...one }))) return refuse("truck-not-found");
  if (ids.driverId && !(await tx.driver.findFirst({ where: { id: ids.driverId, orgId }, ...one }))) return refuse("driver-not-found");
  return null;
}

/** The per-driver default decides an omitted `chargeback`; no driver → false. */
async function chargebackDefault(tx: Prisma.TransactionClient, orgId: string, driverId: string | null | undefined): Promise<boolean> {
  if (!driverId) return false;
  const d = await tx.driver.findFirst({ where: { id: driverId, orgId }, select: { fuelChargebackDefault: true } });
  return d?.fuelChargebackDefault ?? false;
}

export async function createFuel(tx: Prisma.TransactionClient, orgId: string, actor: FuelActor, input: FuelCreateInput): Promise<FuelResult> {
  const missing = await resolveRefs(tx, orgId, input);
  if (missing) return missing;
  const { purchasedOn, driverId, chargeback, ...rest } = input;
  const row = await tx.fuelTransaction.create({
    data: { ...rest, orgId, driverId: driverId ?? null, chargeback: chargeback ?? (await chargebackDefault(tx, orgId, driverId)), purchasedOn: dayToDate(purchasedOn), source: "manual", createdByEmail: actor.email },
  });
  return { ok: true, row };
}

/**
 * Finalize (ACC-9′): pin each charged-back purchase to the settlement line
 * that deducts it. Conditional on "still live, still flagged, not yet
 * stamped" and count-checked by the caller — a purchase voided or unflagged
 * since the draft makes the finalize refuse, never a silent double charge.
 */
export async function stampChargebackLines(tx: Prisma.TransactionClient, orgId: string, pairs: ReadonlyArray<{ fuelTransactionId: string; lineId: string }>): Promise<number> {
  let stamped = 0;
  for (const p of pairs) {
    const r = await tx.fuelTransaction.updateMany({ where: { orgId, id: p.fuelTransactionId, chargeback: true, chargebackLineId: null, voidedAt: null }, data: { chargebackLineId: p.lineId } });
    stamped += r.count;
  }
  return stamped;
}

/** Void: the statement that deducted these purchases is reversed; free them for the reissue. */
export async function releaseChargebackLines(tx: Prisma.TransactionClient, orgId: string, lineIds: readonly string[]): Promise<number> {
  if (lineIds.length === 0) return 0;
  const r = await tx.fuelTransaction.updateMany({ where: { orgId, chargebackLineId: { in: [...lineIds] } }, data: { chargebackLineId: null } });
  return r.count;
}

export async function updateFuel(tx: Prisma.TransactionClient, orgId: string, id: string, patch: FuelUpdateInput): Promise<FuelResult> {
  const current = await tx.fuelTransaction.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.voidedAt) return refuse("voided");
  // Once a chargeback line has posted this purchase, its money and its
  // driver are settlement history: only the descriptive fields may change.
  if (current.chargebackLineId && (patch.totalCents !== undefined || patch.gallonsThousandths !== undefined || patch.driverId !== undefined || patch.chargeback === false)) {
    return refuse("charged-back", { chargebackLineId: current.chargebackLineId });
  }
  const missing = await resolveRefs(tx, orgId, patch);
  if (missing) return missing;
  const { purchasedOn, ...rest } = patch;
  const row = await tx.fuelTransaction.update({
    where: { orgId_id: { orgId, id } },
    data: { ...rest, purchasedOn: purchasedOn === undefined ? undefined : dayToDate(purchasedOn) },
  });
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, (current as Record<string, unknown>)[k]]));
  return { ok: true, row, before };
}

export async function voidFuel(tx: Prisma.TransactionClient, orgId: string, id: string, reason: string | null): Promise<FuelResult> {
  const current = await tx.fuelTransaction.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.voidedAt) return refuse("voided");
  if (current.chargebackLineId) return refuse("charged-back", { chargebackLineId: current.chargebackLineId });
  const row = await tx.fuelTransaction.update({ where: { orgId_id: { orgId, id } }, data: { voidedAt: new Date(), voidReason: reason } });
  return { ok: true, row, before: { voidedAt: null } };
}

export interface FuelImportOutcome {
  inserted: number;
  duplicates: number;
  unresolved: Array<{ rowNumber: number; unitNumber: string; reason: "unit-not-found" | "driver-not-found" }>;
}

/** Fingerprint over the identifying fields — the same statement row hashes
 *  the same way on every import, a different purchase never collides. */
export function fuelFingerprint(row: { purchasedOn: string; truckId: string; gallonsThousandths: number; totalCents: number; jurisdiction: string; receiptRef: string | null; cardRef: string | null }): string {
  return createHash("sha256")
    .update([row.purchasedOn, row.truckId, row.gallonsThousandths, row.totalCents, row.jurisdiction, row.receiptRef ?? "", row.cardRef ?? ""].join("|"))
    .digest("hex");
}

export async function importFuel(tx: Prisma.TransactionClient, orgId: string, actor: FuelActor, input: FuelImportInput): Promise<FuelImportOutcome> {
  const [trucks, drivers] = await Promise.all([
    tx.truck.findMany({ where: { orgId, archivedAt: null }, select: { id: true, unitNumber: true } }),
    tx.driver.findMany({ where: { orgId }, select: { id: true, name: true, fuelChargebackDefault: true } }),
  ]);
  const truckByNumber = new Map(trucks.map((t) => [t.unitNumber.trim().toLowerCase(), t.id]));
  const driverByName = new Map(drivers.map((d) => [d.name.trim().toLowerCase(), d]));
  const unresolved: FuelImportOutcome["unresolved"] = [];
  const data: Prisma.FuelTransactionCreateManyInput[] = [];
  const seen = new Set<string>();
  for (const r of input.rows) {
    const truckId = truckByNumber.get(r.unitNumber.trim().toLowerCase());
    if (!truckId) { unresolved.push({ rowNumber: r.rowNumber, unitNumber: r.unitNumber, reason: "unit-not-found" }); continue; }
    let driverId: string | null = null;
    let chargeback = false;
    if (r.driverName) {
      const d = driverByName.get(r.driverName.trim().toLowerCase());
      if (!d) { unresolved.push({ rowNumber: r.rowNumber, unitNumber: r.unitNumber, reason: "driver-not-found" }); continue; }
      driverId = d.id;
      chargeback = d.fuelChargebackDefault;
    }
    const importFingerprint = fuelFingerprint({ ...r, truckId });
    if (seen.has(importFingerprint)) continue;
    seen.add(importFingerprint);
    data.push({
      orgId, truckId, driverId, chargeback, purchasedOn: dayToDate(r.purchasedOn), jurisdiction: r.jurisdiction, productType: r.productType,
      gallonsThousandths: r.gallonsThousandths, totalCents: r.totalCents, odometer: r.odometer ?? null, vendorName: r.vendorName,
      location: r.location, cardRef: r.cardRef, receiptRef: r.receiptRef, source: "import", importFileName: input.fileName,
      importFingerprint, createdByEmail: actor.email,
    });
  }
  const result = data.length ? await tx.fuelTransaction.createMany({ data, skipDuplicates: true }) : { count: 0 };
  return { inserted: result.count, duplicates: data.length - result.count, unresolved };
}
