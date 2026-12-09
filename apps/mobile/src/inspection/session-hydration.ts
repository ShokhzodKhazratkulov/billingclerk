/**
 * What a re-hydration of the inspection screen may overwrite.
 *
 * The screen hydrates from the durable store inside `useFocusEffect`, and that
 * effect re-runs whenever its `subject` input changes identity — which happens
 * on every refresh of the loads snapshot, not only when the driver returns to
 * the screen. While the store is being written by the upload drain, its writes
 * lag the driver's keystrokes by whole words. A re-hydration in that window
 * read the lagging value back into `signerName` state; the native text field
 * kept the typed text (a controlled value older than the field's own event
 * count is ignored), so the driver saw "Test Consignee", the screen held "T",
 * and Finish signed the delivery with "T" (D-2026-0909-9, C-81).
 *
 * The rule: the first hydration of a session seeds everything; a later one
 * never overwrites a value the driver typed, and never replaces the screen's
 * session ref with a stored copy that is older than what the screen holds.
 */
export interface HydrationInput {
  /** True until the screen has hydrated this session key once. */
  firstHydration: boolean;
  stored: { signerName: string | null; updatedAt: string | null };
  local: {
    signerName: string;
    /** `updatedAt` of the session the screen currently holds, null before hydration. */
    sessionUpdatedAt: string | null;
    /** The persister still has writes queued; the store is known to lag. */
    writesOutstanding: boolean;
  };
}

export interface HydrationDecision {
  /** The value to put in `signerName` state, or null to leave the state alone. */
  seedSignerName: string | null;
  /** Replace the screen's session ref with the stored copy. */
  commitStored: boolean;
}

function newerOrEqual(a: string | null, b: string | null): boolean {
  if (!a) return false;
  if (!b) return true;
  return Date.parse(a) >= Date.parse(b);
}

export function hydrationDecision(input: HydrationInput): HydrationDecision {
  const storedName = input.stored.signerName ?? '';
  if (input.firstHydration) {
    return { seedSignerName: storedName, commitStored: true };
  }
  const typed = input.local.signerName.trim().length > 0;
  const storeLags =
    input.local.writesOutstanding ||
    newerOrEqual(input.local.sessionUpdatedAt, input.stored.updatedAt);
  // A typed name is never overwritten by a re-hydration. The store either lags
  // it (the defect) or holds the same value (nothing to seed).
  const seedSignerName = typed ? null : storedName;
  // The ref follows the store only when the store is at least as new as what
  // the screen holds; a lagging store would regress the ref and the next
  // patch would be built on stale fields.
  return { seedSignerName, commitStored: !storeLags };
}
