import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * config.ts — the kill-switch + autonomy + caps config over OrgConfig. Pins the
 * defaults, the normalize/clamp logic (a garbage cap must never become a huge or
 * negative blast allowance), the autonomy → auto-send-ceiling mapping, and the
 * fail-safe read (absent/unparseable → defaults).
 */

const getOrgConfig = vi.fn();
const setOrgConfig = vi.fn();
vi.mock("@/lib/org-config", () => ({
  getOrgConfig: (...a: unknown[]) => getOrgConfig(...a),
  setOrgConfig: (...a: unknown[]) => setOrgConfig(...a),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import {
  getArAgentConfig,
  setArAgentConfig,
  normalizeConfig,
  autoSendCeiling,
  AR_AGENT_CONFIG_DEFAULTS,
  SERVER_ACCEPTED_AUTONOMY,
} from "./config";

beforeEach(() => {
  getOrgConfig.mockReset();
  setOrgConfig.mockReset().mockResolvedValue(undefined);
});

describe("defaults", () => {
  it("enabled TRUE, draft-only, 10 org/day, 1 broker/day", () => {
    expect(AR_AGENT_CONFIG_DEFAULTS).toEqual({
      enabled: true,
      autonomy: "draft-only",
      maxAutoSendsPerDay: 10,
      maxPerBrokerPerDay: 1,
    });
  });
});

/**
 * The ceiling is 0 for EVERY value — signed `na-policy-v1` Decision 3
 * (2026-08-04, effective auto-send ceiling 0) and plan §4.4's autonomy gate.
 * Two of these three cases previously asserted 1 and 3; they are UPDATED, not
 * relaxed — the mapping itself is what the signature changed, and
 * `na-policy-v1.test.ts` independently cross-checks this function against the
 * signed constant.
 */
describe("autoSendCeiling — na-policy-v1 ceiling 0", () => {
  it("draft-only → 0 (propose only)", () => expect(autoSendCeiling("draft-only")).toBe(0));
  it("auto-level-1 → 0 (legacy stored value grants no ceiling)", () =>
    expect(autoSendCeiling("auto-level-1")).toBe(0));
  it("full-auto → 0 (legacy stored value grants no ceiling)", () =>
    expect(autoSendCeiling("full-auto")).toBe(0));
});

describe("SERVER_ACCEPTED_AUTONOMY", () => {
  it("is exactly the one signed tier", () => {
    expect([...SERVER_ACCEPTED_AUTONOMY]).toEqual(["draft-only"]);
  });
});

describe("normalizeConfig", () => {
  it("fills every field from defaults for an empty object", () => {
    expect(normalizeConfig({})).toEqual(AR_AGENT_CONFIG_DEFAULTS);
  });
  it("an unknown autonomy falls back to draft-only (safest)", () => {
    expect(normalizeConfig({ autonomy: "yolo" }).autonomy).toBe("draft-only");
  });
  it("a row STORED as full-auto normalizes to draft-only on read (na-policy-v1)", () => {
    expect(normalizeConfig({ autonomy: "full-auto" }).autonomy).toBe("draft-only");
  });
  it("a row STORED as auto-level-1 normalizes to draft-only on read", () => {
    expect(normalizeConfig({ autonomy: "auto-level-1" }).autonomy).toBe("draft-only");
  });
  it("clamps a negative cap to the default (never a negative blast allowance)", () => {
    expect(normalizeConfig({ maxAutoSendsPerDay: -5 }).maxAutoSendsPerDay).toBe(10);
  });
  it("floors a fractional cap to an integer", () => {
    expect(normalizeConfig({ maxPerBrokerPerDay: 2.9 }).maxPerBrokerPerDay).toBe(2);
  });
  it("a non-number cap falls back to the default", () => {
    expect(normalizeConfig({ maxAutoSendsPerDay: "lots" }).maxAutoSendsPerDay).toBe(10);
  });
  it("preserves a valid explicit config, narrowing autonomy to the signed tier", () => {
    expect(normalizeConfig({ enabled: false, autonomy: "full-auto", maxAutoSendsPerDay: 25, maxPerBrokerPerDay: 3 })).toEqual({
      enabled: false,
      // Was "full-auto" before na-policy-v1 Decision 3. Every other field is
      // still preserved verbatim — only autonomy is narrowed.
      autonomy: "draft-only",
      maxAutoSendsPerDay: 25,
      maxPerBrokerPerDay: 3,
    });
  });
});

describe("getArAgentConfig — fail-safe read", () => {
  it("absent row → defaults", async () => {
    getOrgConfig.mockResolvedValue(null);
    expect(await getArAgentConfig("org1")).toEqual(AR_AGENT_CONFIG_DEFAULTS);
  });
  it("unparseable JSON → defaults (captured, never throws)", async () => {
    getOrgConfig.mockResolvedValue("{not json");
    expect(await getArAgentConfig("org1")).toEqual(AR_AGENT_CONFIG_DEFAULTS);
  });
  it("a stored config is normalized on read (garbage cap clamped)", async () => {
    getOrgConfig.mockResolvedValue(JSON.stringify({ enabled: true, autonomy: "full-auto", maxAutoSendsPerDay: -1, maxPerBrokerPerDay: 1 }));
    const cfg = await getArAgentConfig("org1");
    expect(cfg.maxAutoSendsPerDay).toBe(10); // clamped
    // A row stored as full-auto BEFORE the signature reads back as draft-only:
    // a legacy row is not a §4.4 gate.
    expect(cfg.autonomy).toBe("draft-only");
  });
});

describe("setArAgentConfig", () => {
  it("merges a partial patch over the current config and persists normalized (isSecret=false)", async () => {
    getOrgConfig.mockResolvedValue(JSON.stringify(AR_AGENT_CONFIG_DEFAULTS));
    const result = await setArAgentConfig("org1", { autonomy: "auto-level-1" });
    // Even a direct lib call — bypassing the route's 400 — cannot PERSIST a
    // retired tier: normalizeConfig runs before the write. The route schema is
    // the clean-400 edge, this is the enforcement (C-2).
    expect(result.autonomy).toBe("draft-only");
    expect(result.enabled).toBe(true); // unchanged from current
    // persisted with isSecret=false (operational policy, not a credential)
    const [, key, value, isSecret] = setOrgConfig.mock.calls[0];
    expect(key).toBe("ar_agent_config");
    expect(JSON.parse(value as string).autonomy).toBe("draft-only");
    expect(isSecret).toBe(false);
  });

  it("the kill switch (enabled=false) round-trips", async () => {
    getOrgConfig.mockResolvedValue(JSON.stringify(AR_AGENT_CONFIG_DEFAULTS));
    const result = await setArAgentConfig("org1", { enabled: false });
    expect(result.enabled).toBe(false);
  });
});
