/**
 * Decides whether to offer the "add to home screen" prompt.
 *
 * Pure and host-agnostic so the policy is testable and ports to React Native.
 * The rule the brief asks for: drivers open this daily, so offering the install
 * is worthwhile — but only AFTER they have completed a real flow, never on
 * first launch, and never again once dismissed.
 */

export const HOME_SCREEN_PROMPT_KEY = "tma.homeScreenPrompt.v1";

export type HomeScreenPromptState = "pending" | "dismissed" | "added";

export interface HomeScreenPromptInput {
  /** Whether the host can add to the home screen at all (8.0+). */
  isSupported: boolean;
  /** Host-reported current status. */
  status: "added" | "missed" | "unsupported" | "unknown";
  /** Persisted record of a previous offer, if any. */
  stored: string | null;
  /** Has the driver finished at least one inspection this session? */
  completedFlow: boolean;
}

/** Parse whatever is in storage, tolerating absent or corrupt values — a bad
 *  record must not wedge the prompt on or off forever. */
export function parsePromptState(stored: string | null): HomeScreenPromptState | null {
  if (stored === "pending" || stored === "dismissed" || stored === "added") return stored;
  return null;
}

/**
 * True only when every condition holds: the host supports it, the icon is not
 * already installed, the driver has completed a flow, and they have not
 * previously dismissed the offer.
 */
export function shouldOfferHomeScreen(input: HomeScreenPromptInput): boolean {
  if (!input.isSupported) return false;
  if (!input.completedFlow) return false;
  if (input.status === "added" || input.status === "unsupported") return false;

  const previous = parsePromptState(input.stored);
  if (previous === "dismissed" || previous === "added") return false;

  // "unknown" means the host never answered the status check. Offering is still
  // correct: the worst case is a driver seeing an offer for an icon they already
  // have, which is a far smaller cost than never offering it to anyone whose
  // client is quiet about status.
  return true;
}
