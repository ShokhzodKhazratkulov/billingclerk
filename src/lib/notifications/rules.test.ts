import { describe, expect, it } from "vitest";
import { activeLeadDays, channelsFor, effectiveRules } from "./rules";
import { LEAD_DAY_OPTIONS, NOTIFICATION_CHANNELS, NOTIFICATION_KINDS } from "./vocabulary";

describe("effectiveRules — defaults ON, rows override", () => {
  it("with no rows every kind fires in-app and by email at 30 and 7", () => {
    const rules = effectiveRules([]);
    expect(rules).toHaveLength(NOTIFICATION_KINDS.length * NOTIFICATION_CHANNELS.length * LEAD_DAY_OPTIONS.length);
    for (const kind of NOTIFICATION_KINDS) {
      expect(activeLeadDays(rules, kind)).toEqual([30, 7]);
      expect(channelsFor(rules, kind, 30)).toEqual(["in-app", "email"]);
      expect(channelsFor(rules, kind, 60)).toEqual([]);
    }
  });
  it("a row turns a default off or an option on, per channel", () => {
    const rules = effectiveRules([
      { kind: "insurance-expiring", channel: "email", leadDays: 7, enabled: false },
      { kind: "insurance-expiring", channel: "in-app", leadDays: 60, enabled: true },
    ]);
    expect(activeLeadDays(rules, "insurance-expiring")).toEqual([60, 30, 7]);
    expect(channelsFor(rules, "insurance-expiring", 7)).toEqual(["in-app"]);
    expect(channelsFor(rules, "insurance-expiring", 60)).toEqual(["in-app"]);
    expect(activeLeadDays(rules, "maintenance-due")).toEqual([30, 7]);
  });
});
