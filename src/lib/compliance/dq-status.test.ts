import { describe, expect, it } from "vitest";
import { complianceSpec } from "./catalog";
import { dqCategoryState, type DqVersionLike } from "./dq-status";

const NOW = new Date("2026-08-28T00:00:00.000Z");

const cdlSpec = complianceSpec("Driver", "CDL")!; // leadDays 60, no consent
const mvrSpec = complianceSpec("Driver", "MVR")!; // leadDays 30, requiresConsent MvrConsent
const w9Spec = complianceSpec("Driver", "W9")!; // Agreement, no expiresOn
const clearinghouseConsentSpec = complianceSpec("Driver", "ClearinghouseConsent")!; // Agreement, leadDays 30, time-boxed (L1-F1)

function version(overrides: Partial<DqVersionLike> = {}): DqVersionLike {
  return { expiresOn: null, signedOn: null, ...overrides };
}

describe("dqCategoryState — the five states", () => {
  it("missingDocument: no current version, no consent required", () => {
    expect(dqCategoryState(cdlSpec, null, null, NOW).state).toBe("missingDocument");
  });

  it("missingConsent: consent required and no SIGNED consent version exists", () => {
    expect(dqCategoryState(mvrSpec, version(), null, NOW).state).toBe("missingConsent");
    // A consent row that EXISTS but is unsigned is still missingConsent — the
    // gate is about the signature, not the row (§5.2).
    expect(
      dqCategoryState(mvrSpec, version(), version({ signedOn: null }), NOW).state
    ).toBe("missingConsent");
  });

  it("expired: current version's expiresOn is in the past", () => {
    const state = dqCategoryState(
      cdlSpec,
      version({ expiresOn: "2026-01-01" }),
      null,
      NOW
    );
    expect(state.state).toBe("expired");
    expect(state.daysLeft).toBeLessThan(0);
  });

  it("expiringSoon: within the category's leadDays window", () => {
    // CDL leadDays = 60; 30 days out is inside the window.
    const state = dqCategoryState(
      cdlSpec,
      version({ expiresOn: "2026-09-27" }),
      null,
      NOW
    );
    expect(state.state).toBe("expiringSoon");
  });

  it("current: expiresOn well beyond leadDays", () => {
    const state = dqCategoryState(
      cdlSpec,
      version({ expiresOn: "2027-06-01" }),
      null,
      NOW
    );
    expect(state.state).toBe("current");
  });

  it("C1/L4-F1/L2-F2: an explicit RESOLVED leadDays argument overrides the catalog default — the settings-authority fix", () => {
    // CDL's catalog default is 60. 75 days out: the catalog default alone
    // would say "current" (75 > 60), which is exactly the two-authority bug
    // this parameter exists to close.
    const in75 = version({ expiresOn: "2026-11-11" }); // NOW ("2026-08-28") + 75d
    expect(dqCategoryState(cdlSpec, in75, null, NOW).state).toBe("current"); // no leadDays arg -> catalog default 60
    expect(dqCategoryState(cdlSpec, in75, null, NOW, 90).state).toBe("expiringSoon"); // org override 90
    expect(dqCategoryState(cdlSpec, in75, null, NOW, 60).state).toBe("current"); // org override 60 (== catalog default)
  });

  it("current: an Agreement with a current version and no expiresOn at all", () => {
    const state = dqCategoryState(w9Spec, version({ signedOn: "2026-01-01" }), null, NOW);
    expect(state.state).toBe("current");
    expect(state.daysLeft).toBeNull();
    expect(state.expiresOn).toBeNull();
  });

  it("expired: a signed Agreement WITH an expiresOn in the past is expired, not current forever (L1-F1)", () => {
    const state = dqCategoryState(
      clearinghouseConsentSpec,
      version({ signedOn: "2025-01-01", expiresOn: "2026-01-01" }),
      null,
      NOW
    );
    expect(state.state).toBe("expired");
    expect(state.daysLeft).toBeLessThan(0);
  });

  it("current: a signed Agreement WITH an expiresOn well beyond leadDays flows through like a Document (L1-F1)", () => {
    const state = dqCategoryState(
      clearinghouseConsentSpec,
      version({ signedOn: "2026-01-01", expiresOn: "2027-06-01" }),
      null,
      NOW
    );
    expect(state.state).toBe("current");
  });

  it("missingDocument: an Agreement has a current version but no signedOn (L4-F2 — mirrors write.ts's signature-required refusal)", () => {
    const state = dqCategoryState(w9Spec, version({ signedOn: null }), null, NOW);
    expect(state.state).toBe("missingDocument");
  });

  it("missingConsent OUTRANKS missingDocument — a gated category with no consent stays missingConsent even with no document either", () => {
    const state = dqCategoryState(mvrSpec, null, null, NOW);
    expect(state.state).toBe("missingConsent");
  });
});
