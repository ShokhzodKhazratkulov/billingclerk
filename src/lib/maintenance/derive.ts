/**
 * THE money authority for a work order: a line's cents and the order's
 * totalCents are pure functions of the line rows and NOTHING ELSE. write.ts
 * calls deriveWorkOrderTotal on every line mutation, inside the caller's
 * withOrg transaction, under the order row's FOR UPDATE, and stores the
 * result (the roadside totalFineCents precedent: stored so the register
 * list is one indexed query, refused on the wire, C-2). The drawer calls
 * the same functions on the rows it has as a MIRROR, never the enforcement.
 *
 * Money discipline (C-5): quantities are integer HUNDREDTHS and prices are
 * integer cents; a line's cents is roundCents(quantityHundredths × unitCents
 * ÷ 100) — money.ts's half-up rounding, declared once. Garbage throws
 * MoneyError, never coerces to 0. A total past the INTEGER column is
 * refused by write.ts BEFORE the write (wouldOverflow) with a typed 422.
 *
 * ZERO-SERVER-IMPORT: money.ts is a pure module.
 */
import { MoneyError, roundCents } from "@/lib/money";

export interface WorkOrderLineLike {
  quantityHundredths: number;
  unitCents: number;
}

/** PostgreSQL INTEGER max; WorkOrder.totalCents is INTEGER. */
export const INT32_MAX = 2_147_483_647;

function assertNonNegativeInt(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new MoneyError(`work order: ${name} must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
}

export function lineCents(line: WorkOrderLineLike): number {
  assertNonNegativeInt(line.quantityHundredths, "quantityHundredths");
  assertNonNegativeInt(line.unitCents, "unitCents");
  return roundCents((line.quantityHundredths * line.unitCents) / 100);
}

export function deriveWorkOrderTotal(lines: readonly WorkOrderLineLike[]): number {
  let total = 0;
  for (const line of lines) {
    total += lineCents(line);
    if (total > INT32_MAX) throw new MoneyError("work order: totalCents exceeds the INTEGER column");
  }
  return total;
}

/** Pure pre-check for the writer: would replacing one line's cents push the
 *  stored total past the INTEGER column? Same integer arithmetic as above. */
export function wouldOverflow(existingTotalCents: number, replacedCents: number, newCents: number): boolean {
  return existingTotalCents - replacedCents + newCents > INT32_MAX;
}

/** "1.50" from hundredths — display only. */
export function formatQuantity(quantityHundredths: number): string {
  const whole = Math.trunc(quantityHundredths / 100);
  const frac = quantityHundredths % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0")}`;
}
