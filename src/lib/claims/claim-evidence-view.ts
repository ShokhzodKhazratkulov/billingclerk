import type { InspectionDamageVM, InspectionPhase } from "@/lib/inspection-shared";
import { isPhaseSigned } from "@/lib/inspection-shared";

/**
 * THE C-18 decision, decided ONCE for the screen (spec §4.1/§4.5): given the
 * inspection VM's marks, the phase-signed stamps and the claim's existing
 * links, which marks may this claim cite, and why not the others.
 *
 * Rules (§0.4/D-2 both phases linkable; §5.3 step 5; R1-F7):
 *   - every mark on a SIGNED phase is selectable. Pickup (origin) marks carry
 *     the dimmed origin style on the frame but REMAIN selectable — a claim may
 *     cite pre-existing damage too (e.g. to dispute it).
 *   - a mark on an UNSIGNED phase is never selectable ("phase-unsigned"),
 *     because the two pre-sign delete paths can still remove it (§0.3).
 *   - an already-linked mark is not offered twice ("already-linked").
 *   - ordering (Fixture C, §8.11): the sealed-ness question precedes the
 *     duplicate question — `damageDeleteOutcome`'s fixed-order analogue.
 *   - originMarks (Pickup) are ALWAYS returned, selectable or not, so the
 *     reviewer sees pre-existing damage beside the delivery exception (C-18).
 *
 * The server writer (claims/claim-evidence.ts) re-derives the SAME answer from
 * the SAME inputs and is authoritative (C-2); `claim-evidence-parity.test.ts`
 * feeds both the same fixtures. `isPhaseSigned` is imported as a VALUE (not
 * re-derived here) so the two halves share the one signed-ness resolver
 * (C-17); inspection-shared.ts is zero-server-import, so C-8 holds.
 *
 * ZERO-SERVER-IMPORT — walked by claim-kinds.zero-import.test.ts.
 */
export type UnselectableReason = "phase-unsigned" | "already-linked";

export interface DamageChoice {
  id: string;
  phase: InspectionPhase;
  code: string;
  area: string | null;
  note: string | null;
  view: InspectionDamageVM["view"];
  x: number | null;
  y: number | null;
  /** 1-based index within its OWN phase's list — the BOL's marker number. */
  n: number;
}

export interface ClaimEvidenceViewInput {
  damages: readonly InspectionDamageVM[];
  pickupSignedAt: string | Date | null;
  deliverySignedAt: string | Date | null;
  linkedDamageIds: readonly string[];
}

export interface ClaimEvidenceView {
  selectable: DamageChoice[];
  originMarks: DamageChoice[];
  deliveryMarks: DamageChoice[];
  reasonsUnselectable: Record<string, UnselectableReason>;
}

/** Why one mark cannot be linked, or null when it can. Sealed-ness first. */
export function evidenceUnselectableReason(
  mark: { id: string; phase: InspectionPhase },
  signed: { pickupSignedAt: string | Date | null; deliverySignedAt: string | Date | null },
  linked: ReadonlySet<string>
): UnselectableReason | null {
  if (!isPhaseSigned(signed, mark.phase)) return "phase-unsigned";
  if (linked.has(mark.id)) return "already-linked";
  return null;
}

export function buildClaimEvidenceView(input: ClaimEvidenceViewInput): ClaimEvidenceView {
  const linked = new Set(input.linkedDamageIds);
  const signed = { pickupSignedAt: input.pickupSignedAt, deliverySignedAt: input.deliverySignedAt };
  const counters: Record<InspectionPhase, number> = { Pickup: 0, Delivery: 0 };
  const selectable: DamageChoice[] = [];
  const originMarks: DamageChoice[] = [];
  const deliveryMarks: DamageChoice[] = [];
  const reasonsUnselectable: Record<string, UnselectableReason> = {};

  for (const d of input.damages) {
    counters[d.phase] += 1;
    const choice: DamageChoice = {
      id: d.id,
      phase: d.phase,
      code: d.code,
      area: d.area,
      note: d.note,
      view: d.view,
      x: d.x,
      y: d.y,
      n: counters[d.phase],
    };
    (d.phase === "Pickup" ? originMarks : deliveryMarks).push(choice);
    const reason = evidenceUnselectableReason(d, signed, linked);
    if (reason) reasonsUnselectable[d.id] = reason;
    else selectable.push(choice);
  }
  return { selectable, originMarks, deliveryMarks, reasonsUnselectable };
}
