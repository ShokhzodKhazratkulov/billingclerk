import "server-only";
/**
 * THE single writer for DrugAlcoholTest / DrugAlcoholPoolMembership (SAF-7;
 * enforced by NO_DIRECT_DRUG_ALCOHOL_WRITE in eslint.config.mjs and
 * drug-alcohol-single-writer.test.ts). Every function takes the caller's
 * `tx` and `orgId` and returns `{ ok: true, … } | { ok: false, refusal }`.
 *
 * No money. No lock beyond the row being updated: a test result is a fact
 * about one row; the only cross-row rule (one OPEN membership per driver) is
 * the partial unique index, caught under a SAVEPOINT (C-7). F10: the ONE
 * place a "YYYY-MM-DD" string becomes a Date. Voids are tombstones — a test
 * row is never deleted (it is a driver's history).
 */
import type { DrugAlcoholPoolMembership, DrugAlcoholTest, Prisma } from "@prisma/client";
import { parseDateDayStrict } from "@/lib/date-utils";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { DaEnrollInput, DaMembershipUpdateInput, DaTestCreateInput, DaTestUpdateInput } from "./validation";

export const DA_REFUSAL_STATUS = {
  "not-found": 404,
  "driver-not-found": 404,
  "accident-not-found": 404,
  "voided": 409,
  "already-enrolled": 409,
  "already-removed": 409,
  "result-date-mismatch": 422,
} as const;
export type DaRefusalCode = keyof typeof DA_REFUSAL_STATUS;
export interface DaRefusal { code: DaRefusalCode; status: number; detail?: Record<string, unknown> }
type Refused = { ok: false; refusal: DaRefusal };
const refuse = (code: DaRefusalCode, detail?: Record<string, unknown>): Refused => ({ ok: false, refusal: { code, status: DA_REFUSAL_STATUS[code], ...(detail ? { detail } : {}) } });

export type TestResult = { ok: true; test: DrugAlcoholTest; before?: Partial<DrugAlcoholTest> } | Refused;
export type MembershipResult = { ok: true; membership: DrugAlcoholPoolMembership; before?: Partial<DrugAlcoholPoolMembership> } | Refused;
export interface Actor { email: string }

function dayToDate(value: string): Date {
  const d = parseDateDayStrict(value);
  if (!d) throw new Error(`drug-alcohol write: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return d;
}
const dayOrNull = (v: string | null | undefined): Date | null | undefined => (v === undefined ? undefined : v === null ? null : dayToDate(v));
const one = { select: { id: true } } as const;

async function resolveDriver(tx: Prisma.TransactionClient, orgId: string, driverId: string): Promise<Refused | null> {
  return (await tx.driver.findFirst({ where: { id: driverId, orgId }, ...one })) ? null : refuse("driver-not-found");
}
async function resolveAccident(tx: Prisma.TransactionClient, orgId: string, accidentId: string | null | undefined): Promise<Refused | null> {
  if (!accidentId) return null;
  return (await tx.accident.findFirst({ where: { id: accidentId, orgId }, ...one })) ? null : refuse("accident-not-found");
}

/* ------------------------------------------------------------------ tests */

export async function createTest(tx: Prisma.TransactionClient, orgId: string, actor: Actor, input: DaTestCreateInput): Promise<TestResult> {
  const missing = (await resolveDriver(tx, orgId, input.driverId)) ?? (await resolveAccident(tx, orgId, input.accidentId));
  if (missing) return missing;
  const { orderedOn, collectedOn, resultOn, accidentId, ...rest } = input;
  const test = await tx.drugAlcoholTest.create({
    data: {
      ...rest, orgId, orderedOn: dayToDate(orderedOn), collectedOn: dayOrNull(collectedOn) ?? null, resultOn: dayOrNull(resultOn) ?? null,
      accidentId: accidentId ?? null, createdByEmail: actor.email,
    },
  });
  return { ok: true, test };
}

export async function updateTest(tx: Prisma.TransactionClient, orgId: string, id: string, patch: DaTestUpdateInput): Promise<TestResult> {
  const current = await tx.drugAlcoholTest.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.voidedAt) return refuse("voided");
  if (patch.driverId !== undefined) { const m = await resolveDriver(tx, orgId, patch.driverId); if (m) return m; }
  if (patch.accidentId) { const m = await resolveAccident(tx, orgId, patch.accidentId); if (m) return m; }
  // Pending ⇔ no result date, evaluated on the MERGED row so a partial patch
  // cannot slip past the DB CHECK as a 500 (C-26: a refusal that returns).
  const result = patch.result ?? current.result;
  const resultOn = patch.resultOn === undefined ? current.resultOn : dayOrNull(patch.resultOn) ?? null;
  if ((result === "Pending") !== (resultOn === null)) return refuse("result-date-mismatch");
  const { orderedOn, collectedOn, resultOn: _r, accidentId, ...rest } = patch;
  void _r;
  const test = await tx.drugAlcoholTest.update({
    where: { id },
    data: {
      ...rest,
      ...(orderedOn !== undefined ? { orderedOn: dayToDate(orderedOn) } : {}),
      ...(collectedOn !== undefined ? { collectedOn: dayOrNull(collectedOn) ?? null } : {}),
      ...(patch.resultOn !== undefined || patch.result !== undefined ? { resultOn, result } : {}),
      ...(accidentId !== undefined ? { accidentId } : {}),
    },
  });
  return { ok: true, test, before: pick(current, Object.keys(patch) as (keyof DrugAlcoholTest)[]) };
}

export async function voidTest(tx: Prisma.TransactionClient, orgId: string, id: string, reason: string): Promise<TestResult> {
  const current = await tx.drugAlcoholTest.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.voidedAt) return refuse("voided");
  const test = await tx.drugAlcoholTest.update({ where: { id }, data: { voidedAt: new Date(), voidReason: reason } });
  return { ok: true, test, before: { result: current.result, testType: current.testType } };
}

/* ------------------------------------------------------------- pool */

export async function enrollDriver(tx: Prisma.TransactionClient, orgId: string, actor: Actor, input: DaEnrollInput): Promise<MembershipResult> {
  const missing = await resolveDriver(tx, orgId, input.driverId);
  if (missing) return missing;
  await tx.$executeRawUnsafe("SAVEPOINT da_enroll");
  try {
    const membership = await tx.drugAlcoholPoolMembership.create({
      data: { orgId, driverId: input.driverId, consortiumName: input.consortiumName, enrolledOn: dayToDate(input.enrolledOn), notes: input.notes, createdByEmail: actor.email },
    });
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT da_enroll");
    return { ok: true, membership };
  } catch (error) {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT da_enroll");
    if (isUniqueViolation(error)) return refuse("already-enrolled");
    throw error;
  }
}

export async function updateMembership(tx: Prisma.TransactionClient, orgId: string, id: string, patch: DaMembershipUpdateInput): Promise<MembershipResult> {
  const current = await tx.drugAlcoholPoolMembership.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.removedOn && patch.removedOn !== null && (patch.removedOn !== undefined || patch.consortiumName !== undefined || patch.enrolledOn !== undefined)) return refuse("already-removed");
  const { enrolledOn, removedOn, ...rest } = patch;
  await tx.$executeRawUnsafe("SAVEPOINT da_membership");
  try {
    const membership = await tx.drugAlcoholPoolMembership.update({
      where: { id },
      data: {
        ...rest,
        ...(enrolledOn !== undefined ? { enrolledOn: dayToDate(enrolledOn) } : {}),
        ...(removedOn !== undefined ? { removedOn: dayOrNull(removedOn) ?? null, ...(removedOn === null ? { removalReason: null } : {}) } : {}),
      },
    });
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT da_membership");
    return { ok: true, membership, before: pick(current, Object.keys(patch) as (keyof DrugAlcoholPoolMembership)[]) };
  } catch (error) {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT da_membership");
    // Re-opening a membership (removedOn → null) while another open one exists.
    if (isUniqueViolation(error)) return refuse("already-enrolled");
    throw error;
  }
}

function pick<T extends object>(row: T, keys: (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) if (k in row) out[k] = row[k];
  return out;
}
