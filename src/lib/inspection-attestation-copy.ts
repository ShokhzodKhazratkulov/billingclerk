/**
 * The condition-attestation sentences printed on the bill of lading, and the
 * rule that decides WHICH of the three honest states a phase is in.
 *
 * ── THE COPY IS FINAL (owner, 2026-08-16) ───────────────────────────────────
 *
 * The owner supplied the wording basis: the carrier's own Ship.Cars bills of
 * lading (dispatch #16117222, PU + DEL documents), whose vocabulary these
 * sentences follow — "Driver's assessment at origin" for the pickup claim, and
 * an exception-framed, actor-free statement for delivery. The pending-marker
 * era is over, but BOTH defences stay armed permanently:
 *
 *  1. The release guard (`apps/mobile/scripts/verify-pending-owner-copy.mjs`)
 *     still fails an EAS build if the marker token ever reappears in shipped
 *     source — the realistic regression is somebody pasting a marked draft
 *     sentence into a new module.
 *  2. The RENDER-TIME belt, right here. `conditionStatement` refuses to return
 *     a sentence carrying the marker and falls back to the neutral "no report
 *     was recorded" line. Rows outlive builds — a fixture, a restored backup,
 *     or a hand-rolled request can put a marked sentence in front of the
 *     renderer long after every build gate went green.
 *
 * ZERO IMPORTS (defect class C-8). This module is pulled in by the print
 * document, which is client-rendered, and by a node test. It must stay
 * constants and pure functions, forever.
 */

/**
 * The token that means "this sentence is an unapproved draft".
 *
 * Assembled rather than spelled — in the IDENTIFIER too — so this module no
 * longer trips the raw-source release guard now that the real copy has landed;
 * the guard's own documented convention (`verify-pending-owner-copy.mjs` names
 * its copy `PENDING_MARKER` for the same reason). The VALUE is unchanged, so
 * the render-time belt still recognizes every marked row ever written.
 */
export const PENDING_COPY_MARKER = ["OWNER", "COPY", "PENDING"].join("_");

/**
 * Origin: the driver's own claim, and the driver is nameable here.
 *
 * The pickup token is the driver's app credential, so the actor is known.
 * Wording follows the carrier's Ship.Cars BOL Section B frame ("Driver's
 * assessment at origin"), and claims only what the record supports: an
 * inspection happened (the attest predicate requires the full walk-around) and
 * nothing was recorded on it.
 */
export function pickupAttestedSentence(printedInstant: string): string {
  return `Driver's assessment at origin: the driver inspected this vehicle and recorded no damage or exceptions — ${printedInstant}.`;
}

/**
 * Destination: dated, and it NAMES NO ACTOR, deliberately.
 *
 * The Delivery token is the consignee's credential while the driver's mobile
 * app also holds one, so the row cannot identify who authored the delivery
 * record. An unattributed but dated claim is defensible; a claim naming the
 * wrong party is the first thing impeached, and impeaching it discredits the
 * origin sentence alongside it. "New" is load-bearing: origin marks are their
 * own record, and this sentence claims only the delivery-phase observation —
 * the Ship.Cars frame is "Consignee's exception at destination", and this is
 * its honest inverse.
 */
export function deliveryAttestedSentence(printedInstant: string): string {
  return `No new damage or exceptions were recorded for this vehicle at delivery — ${printedInstant}.`;
}

/**
 * The legacy / unrecorded state, and it is NOT a placeholder.
 *
 * It makes no legal claim about the vehicle at all — it reports the absence of
 * a record, which is a fact about this row and not a statement the owner has to
 * author. It is deliberately marker-free so the neutral state is printable
 * today, which is what keeps this module shippable ahead of the final copy.
 */
export const NO_CONDITION_REPORT_SENTENCE = "No condition report was recorded.";

/**
 * The LIMITED state, and it is not a placeholder either.
 *
 * A phase that recorded Dark / Rain / Snow / Dirty vehicle and no exceptions is
 * a fourth honest state, added on the owner's ruling. Printing the neutral line
 * for it would be false — the driver DID record a report, and the chips are it.
 * Printing the attested line would be worse: the server refuses to record an
 * attestation on such a row precisely because a vehicle nobody could fully see
 * cannot be certified clean.
 *
 * Marker-free, because it authors no legal claim the owner has to approve. It
 * reports two facts already on the row — which limitation was recorded, and
 * that no clean-condition claim was made — and asserts nothing whatever about
 * the vehicle's condition. That is the same ground `NO_CONDITION_REPORT_SENTENCE`
 * stands on, which is why neither needs the pending marker while the two
 * attested sentences do.
 *
 * ACTOR-FREE, like the delivery sentence and for the same reason: this renders
 * under both phases and the row cannot identify who authored the delivery
 * record. No instant either — the attestation column is NULL on exactly these
 * rows, so there is no stored instant to print, and the signature block beside
 * it already dates the page. Inventing one here would be C-31 in miniature.
 */
export function limitedConditionSentence(recordedConditions: string): string {
  return `An inspection limitation was recorded (${recordedConditions}). No clean-condition claim was made for this vehicle.`;
}

/**
 * The three honest states of one phase's condition section.
 *
 * The decision lives here rather than in the component because neither vitest
 * config in this repo collects `.tsx` — root and mobile both run
 * `environment: 'node'` over `*.test.ts` — so a rule inside a React component is
 * untestable by construction. `DamageEntries` renders TWICE, once per phase,
 * which is also why the sentence cannot be a fallback inside it: a single
 * default would print a driver-named claim under the consignee's column.
 */
export type ConditionStatement =
  /** The damage list carries the record; no sentence is printed. */
  | { kind: "entries" }
  /** The phase was reviewed and reported clean, at this instant. */
  | { kind: "attested"; sentence: string }
  /** A visibility limitation was recorded and no clean claim was made. */
  | { kind: "limited"; sentence: string }
  /** Nothing was ever recorded. Legacy rows and every non-attesting client. */
  | { kind: "unrecorded"; sentence: string };

export function conditionStatement(input: {
  phase: "Pickup" | "Delivery";
  entryCount: number;
  /** The stored instant, already formatted for print by the caller. */
  printedInstant: string | null;
  /**
   * This phase's recorded condition chips as a human list ("Dark, Snow"), or
   * null. Pre-formatted by the CALLER, exactly like `printedInstant` and for
   * exactly the same reason: this module has ZERO IMPORTS by contract (C-8), so
   * it cannot reach `INSPECTION_CONDITION_LABELS` to spell them itself.
   */
  recordedConditions?: string | null;
}): ConditionStatement {
  if (input.entryCount > 0) return { kind: "entries" };
  // BEFORE the instant branches, and the order is the rule. A row carrying both
  // a limitation and an instant is one the server should never have written —
  // the belt nulls the attestation whenever the conditions column is non-empty
  // — so if one ever exists (a restored backup, a hand-rolled request, a future
  // client) the limitation is the fact that must survive onto the page. The
  // clean claim is the dangerous half; understating is the only safe direction.
  const limitation = input.recordedConditions?.trim();
  if (limitation) {
    return { kind: "limited", sentence: limitedConditionSentence(limitation) };
  }
  if (input.printedInstant === null) {
    return { kind: "unrecorded", sentence: NO_CONDITION_REPORT_SENTENCE };
  }
  return printableStatement(
    input.phase === "Pickup"
      ? pickupAttestedSentence(input.printedInstant)
      : deliveryAttestedSentence(input.printedInstant)
  );
}

/**
 * THE RENDER-TIME BELT: unwritten copy never reaches paper, whatever wrote the
 * row.
 *
 * Keyed on the MARKER, not on a build flag or a date, so the owner replacing
 * the copy is the entire activation step — there is no second switch to
 * remember. Downgrading to the neutral line UNDERSTATES what the row holds: the
 * attestation is still on the record, in its column and in the audit row, and
 * this line reports the absence of a printed REPORT rather than denying the
 * claim. Understating is the only safe direction, because an unapproved
 * sentence printed as the carrier's own legal language cannot be taken back off
 * a document somebody has signed.
 *
 * Exported so the belt can be driven with a marker-free sentence, which is the
 * only way to prove it is a switch rather than a permanent downgrade.
 */
export function printableStatement(sentence: string): ConditionStatement {
  return sentence.includes(PENDING_COPY_MARKER)
    ? { kind: "unrecorded", sentence: NO_CONDITION_REPORT_SENTENCE }
    : { kind: "attested", sentence };
}
