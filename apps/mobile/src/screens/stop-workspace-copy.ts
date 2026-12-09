/**
 * Every sentence the Stop Workspace can say, and the two composers over them.
 *
 * SPLIT OUT of `stop-workspace-contract.ts` at the 600-line ceiling (AGENTS.md:
 * split, never bump). Nothing else moved with it: this module is pure strings
 * plus two pure functions over a `StopAccountability`, so it stays importable
 * from a plain node test with no native mocks and no store path (C-8).
 *
 * Driver-facing copy about custody of evidence is owner copy — the same family
 * as `CAPACITY_COPY` — so it lives in one object rather than inline in JSX,
 * where a wording change becomes a hunt.
 */
import type { StopAccountability } from '@/domain/stop';

/**
 * Every sentence this screen can say, in one place.
 *
 * Driver-facing copy about custody of evidence is owner copy — the same family
 * as `CAPACITY_COPY`, which ruling 6 fixed verbatim. Keeping it here makes a
 * wording change a one-line edit instead of a hunt through JSX.
 */
export const STOP_WORKSPACE_COPY = {
  /**
   * ONE state WORD per row, and no custody qualifier on it (D1-1/D1-3).
   *
   * This label used to read "Not sent · iPhone", which made it the third of
   * FOUR places one screen narrated the same fact ("1 still only on this
   * iPhone" / "NOT SENT · IPHONE" / "8 of 8 photos on this iPhone" /
   * "Feedback saved on this iPhone"). Custody is now said exactly once, by
   * `stopAccountabilitySentence` under the identity header. The row says only
   * where the CAR stands, which is the one thing a row is for.
   */
  onDevice: 'Not sent',
  confirmed: 'Confirmed',
  awaiting: 'Not inspected',
  released: 'Released',
  reported: 'Reported',
  // The same "not this office's word yet" distinction the sentence above
  // draws, at row size and still without repeating the device noun.
  reportedOnDevice: 'Reported · not sent',
  /** The trailing header badge, which exists ONLY for a terminal stop. */
  doneBadge: 'Done',
  startFirst: 'Start first vehicle',
  continueAt: (position: number, total: number) =>
    `Continue — vehicle ${position} of ${total}`,
  closeoutBlocked: (awaiting: number) =>
    awaiting === 1
      ? '1 vehicle still needs inspecting before this stop can be closed.'
      : `${awaiting} vehicles still need inspecting before this stop can be closed.`,
  terminalTitle: 'This stop is finished.',
  terminalAction: 'Back to work',
  unknownVehicle: 'Vehicle',
  marks: (count: number) =>
    count === 1 ? '1 condition mark' : `${count} condition marks`,
  /**
   * Photo coverage, stated as a fraction of the required checklist.
   *
   * Bare, since D1-1: the row sat under a header line that already names
   * exactly what this device is holding and what the office has confirmed,
   * so repeating "on this iPhone" here was the fourth narration of one fact,
   * not a qualification. The COUNT stays — a manifest that says nothing about
   * coverage is how "my photos are gone" gets reported for evidence that is
   * sitting right there.
   */
  photos: (captured: number, total: number) =>
    `${captured} of ${total} photos`,
  /**
   * The two authorities, in one sentence, ALWAYS in this order and never
   * summed: what the office has confirmed, then what only this phone holds.
   * `stopAccountabilitySentence` composes them; the words live here with the
   * rest of the owner copy.
   */
  confirmedByOffice: (confirmed: number, total: number) =>
    `${confirmed} of ${total} confirmed by the office`,
  savedOnDevice: (count: number, deviceName: string) =>
    `${count} saved on this ${deviceName}`,
  releasedByDispatch: (count: number) => `${count} released by dispatch`,
  /**
   * A VIN FRAGMENT, drawn as one. "VIN R10482" reads as a whole VIN and is
   * not one — a gate pass, a bill of lading and a damage claim are each
   * matched on 17 characters — so the ellipsis says out loud that these are
   * the last six. Same form and same accessibility phrasing as
   * `loadIdentitySummary` in `load-detail-contract.ts`, deliberately.
   */
  vin: (last6: string) => `VIN …${last6}`,
  vinAccessibility: (last6: string) =>
    `VIN ending ${last6.split('').join(' ')}`,
} as const;

/**
 * The ONE sync sentence a stop surface is allowed to say.
 *
 * Both stop screens draw this line, under the identity header, and nothing
 * else on either screen restates it. The office's count and this device's
 * count stay two clauses of one sentence — `stopAccountability` refuses to sum
 * them, and so does this: a single "1 of 1 done" would claim a confirmation
 * the app does not have.
 */
export function stopAccountabilitySentence(
  accountability: StopAccountability,
  deviceName: string
): string {
  return [
    STOP_WORKSPACE_COPY.confirmedByOffice(
      accountability.confirmed,
      accountability.total
    ),
    ...(accountability.locallyAccounted > 0
      ? [
          STOP_WORKSPACE_COPY.savedOnDevice(
            accountability.locallyAccounted,
            deviceName
          ),
        ]
      : []),
    // Released cars were accounted for and never inspected; folding them into
    // either count above would claim evidence that does not exist.
    ...(accountability.waived > 0
      ? [STOP_WORKSPACE_COPY.releasedByDispatch(accountability.waived)]
      : []),
  ].join(' · ');
}

/**
 * The identity header's meta line on both stop surfaces: when, then where.
 *
 * The date is META TEXT and never a badge (spec §4 — a date is not a status,
 * and blue is the action signal). Shared so the closeout and the workspace
 * cannot drift into two different orders of the same two facts.
 */
export function stopIdentityMeta(identity: {
  dayLabel: string;
  addressLine: string | null;
}): string | undefined {
  const parts = [identity.dayLabel, identity.addressLine].filter(
    (part): part is string => Boolean(part && part.trim())
  );
  return parts.length > 0 ? parts.join(' · ') : undefined;
}
