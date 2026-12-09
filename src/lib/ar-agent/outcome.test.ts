import { describe, it, expect } from "vitest";
import {
  DUNNING_OUTCOMES,
  DUNNING_CHANNELS,
  OUTCOMES_REACHING_BROKER,
  OUTCOMES_POSSIBLY_REACHING_BROKER,
  countsTowardEscalationLevel,
  countsTowardCooldown,
  countsTowardBlastCap,
  dunningOutcomeToast,
  dunningOutcomeMeaning,
  type DunningOutcome,
} from "./outcome";

describe("the dunning outcome vocabulary", () => {
  it("is exactly the seven values the DB CHECK constraint allows — no 'sent', no 'bounced'", () => {
    expect([...DUNNING_OUTCOMES]).toEqual([
      "accepted",
      "unknown",
      "failed",
      "not-sent",
      "skipped-no-email",
      "skipped-untrusted-email",
      "recorded",
    ]);
    expect(DUNNING_OUTCOMES).not.toContain("sent");
    expect(DUNNING_OUTCOMES).not.toContain("bounced");
    expect([...DUNNING_CHANNELS]).toEqual(["email", "telegram-digest"]);
  });
});

describe("the three outcome sets are different sets", () => {
  // Test 1 (§I). NC: add "unknown" to OUTCOMES_REACHING_BROKER.
  it("unknown blocks the cooldown and the blast cap but never ratchets the escalation level", () => {
    expect(countsTowardCooldown("unknown")).toBe(true);
    expect(countsTowardBlastCap("unknown")).toBe(true);
    expect(countsTowardEscalationLevel("unknown")).toBe(false);
    expect(OUTCOMES_REACHING_BROKER).not.toContain("unknown");
  });

  it("accepted feeds all three; recorded ratchets the ladder but spends no blast budget", () => {
    expect(countsTowardEscalationLevel("accepted")).toBe(true);
    expect(countsTowardCooldown("accepted")).toBe(true);
    expect(countsTowardBlastCap("accepted")).toBe(true);
    // recorded is a level-4 call-note on channel "telegram-digest": it is the
    // terminal rung (so it must stop further escalation) but no email exists.
    expect(countsTowardEscalationLevel("recorded")).toBe(true);
    expect(countsTowardCooldown("recorded")).toBe(false);
    expect(countsTowardBlastCap("recorded")).toBe(false);
  });

  // Test 2 (§I). NC: add "failed" to OUTCOMES_POSSIBLY_REACHING_BROKER.
  it("failed, not-sent and both skips appear in none of the three sets", () => {
    for (const outcome of [
      "failed",
      "not-sent",
      "skipped-no-email",
      "skipped-untrusted-email",
    ] as const) {
      expect(countsTowardEscalationLevel(outcome)).toBe(false);
      expect(countsTowardCooldown(outcome)).toBe(false);
      expect(countsTowardBlastCap(outcome)).toBe(false);
    }
    // A provable non-send must not suppress a real chase — the first invariant.
    expect(OUTCOMES_POSSIBLY_REACHING_BROKER).not.toContain("failed");
    expect(OUTCOMES_POSSIBLY_REACHING_BROKER).not.toContain("not-sent");
  });

  it("the retired vocabulary is inert in every predicate", () => {
    for (const dead of ["sent", "bounced", "delivered", ""]) {
      expect(countsTowardEscalationLevel(dead)).toBe(false);
      expect(countsTowardCooldown(dead)).toBe(false);
      expect(countsTowardBlastCap(dead)).toBe(false);
    }
  });
});

describe("owner-facing copy", () => {
  // Test 3 (§I), REPAIRED. The design's original assertion was "every value has
  // DISTINCT copy", which does NOT go red on its own stated negative control:
  // "Approved." is the fallback, so returning it for "failed" keeps all seven
  // strings pairwise distinct and the test green. An exact per-value map is the
  // assertion that actually pins the copy.
  // NC: make dunningOutcomeToast return "Approved." for "failed" — this fails.
  const TOAST: Record<DunningOutcome, string> = {
    accepted: "Sent.",
    recorded: "Recorded — flag for a call (no email sent).",
    unknown:
      "Approved — Gmail did not confirm. Check your Sent folder; we will not re-send.",
    failed:
      "Approved — the send failed. Nothing went out; check the Gmail connection.",
    "not-sent":
      "Approved — nothing was sent (interrupted before dispatch). It will be chased again.",
    "skipped-no-email": "Approved — no broker email on file, nothing sent.",
    "skipped-untrusted-email":
      "Approved — broker email is unverified, held (not sent).",
  };

  it("every DUNNING_OUTCOMES value maps to its exact toast string", () => {
    for (const outcome of DUNNING_OUTCOMES) {
      expect(dunningOutcomeToast("Approved", outcome)).toBe(TOAST[outcome]);
    }
  });

  it("names the mailbox on accepted when one is known, and never invents one", () => {
    expect(dunningOutcomeToast("Approved", "accepted", "ar@jkx.test")).toBe(
      "Sent from ar@jkx.test."
    );
    // C-18: the deciding fact is the From address. Absent, we say less, not more.
    expect(dunningOutcomeToast("Approved", "accepted", null)).toBe("Sent.");
    expect(dunningOutcomeToast("Approved", "accepted")).toBe("Sent.");
  });

  it("a still-Sending action reports the pending recording, never a committed outcome", () => {
    // The measured §5.3 defect: the operator was shown ok:true with an outcome
    // the database did not yet hold. Status wins over outcome, for EVERY value.
    for (const outcome of DUNNING_OUTCOMES) {
      expect(dunningOutcomeToast("Sending", outcome)).toBe(
        "Approved — recording the result. Refresh in a moment."
      );
    }
  });

  it("an unknown outcome value falls back without throwing", () => {
    expect(dunningOutcomeToast("Approved", "sent")).toBe("Approved.");
    expect(dunningOutcomeToast("Approved", null)).toBe("Approved.");
  });

  it("every value has a distinct machine-readable meaning for the AI surfaces", () => {
    const meanings = DUNNING_OUTCOMES.map((o) => dunningOutcomeMeaning(o));
    expect(new Set(meanings).size).toBe(DUNNING_OUTCOMES.length);
    // accepted must never read as "delivered" to an assistant.
    expect(dunningOutcomeMeaning("accepted")).toContain("not confirmed");
    expect(dunningOutcomeMeaning("sent")).toBe("unrecognized outcome");
  });
});
