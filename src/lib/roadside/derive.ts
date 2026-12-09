/**
 * THE rollup authority for a roadside inspection: outOfService and
 * totalFineCents are a pure function of the inspection's violation rows and
 * NOTHING ELSE. write.ts calls this on every violation mutation, inside the
 * caller's withOrg transaction, under the inspection row's FOR UPDATE, and
 * writes the result; the wire refuses both fields (C-2). The drawer calls the
 * same function on the rows it already has to render a rollup that can never
 * disagree with what the server stored — a MIRROR, never the enforcement.
 *
 * Money discipline (C-5): each fineCents is asserted to be a non-negative
 * INTEGER or this throws MoneyError — never coerced, never `|| 0`. The sum is
 * integer addition (no float anywhere). A sum past the Int32 column throws
 * here too, but that throw is the CORRUPT-COLUMN backstop (a raw fixture or
 * psql wrote garbage): the client-reachable overflow (22 violations at the
 * $1M cap = 2.2e9 cents > INT32_MAX) is refused by write.ts BEFORE the write
 * with a typed 422 `fine-total-overflow` (§5.1), using `wouldOverflow()`
 * below, so no input the wire accepts can 500.
 *
 * ZERO-SERVER-IMPORT: money.ts is a pure module (it imports nothing).
 */
import { MoneyError } from "@/lib/money";

export interface RollupViolationLike {
  outOfService: boolean;
  fineCents: number;
}

export interface InspectionRollup {
  outOfService: boolean;
  totalFineCents: number;
}

/** PostgreSQL INTEGER max; RoadsideInspection.totalFineCents is INTEGER. */
export const INT32_MAX = 2_147_483_647;

/** Pure pre-check for the writer: would adding/replacing one fine push the
 *  total past the INTEGER column? Same integer arithmetic as the rollup. */
export function wouldOverflow(existingTotalCents: number, replacedCents: number, newCents: number): boolean {
  return existingTotalCents - replacedCents + newCents > INT32_MAX;
}

export function deriveInspectionRollup(violations: readonly RollupViolationLike[]): InspectionRollup {
  let totalFineCents = 0;
  let outOfService = false;
  for (const v of violations) {
    if (!Number.isInteger(v.fineCents) || v.fineCents < 0) {
      throw new MoneyError(
        `deriveInspectionRollup: fineCents must be a non-negative integer, got ${JSON.stringify(v.fineCents)}`
      );
    }
    totalFineCents += v.fineCents;
    if (totalFineCents > INT32_MAX) {
      throw new MoneyError("deriveInspectionRollup: totalFineCents exceeds the INTEGER column");
    }
    if (v.outOfService === true) outOfService = true;
  }
  return { outOfService, totalFineCents };
}
