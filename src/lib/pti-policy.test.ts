import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PTI_POLICY, ptiLocationQualifies, ptiPolicyPeriod } from "./pti-policy-contract";
import { parsePtiSettingsRows } from "./pti-settings-contract";
import { ptiOccurrenceKey, readPtiOccurrence } from "./pti-policy";
import { submitPti } from "./pti";
import { ACTOR, baseInput, fakeTx } from "./pti-fake-tx.fixture";

vi.mock("server-only", () => ({}));
describe("PTI occurrence policy", () => {
  it("starts optional with a stable carrier timezone", () => {
    expect(parsePtiSettingsRows([]).policy).toEqual(DEFAULT_PTI_POLICY);
  });
  it("keeps corrupt persisted policy required and visible", () => {
    expect(parsePtiSettingsRows([{ key: "pti.policy", value: "garbage" }])).toMatchObject({ policy: { requirement: "required" }, invalidKeys: ["pti.policy"] });
  });
  it("uses carrier calendar midnight across daylight-saving boundaries", () => {
    const policy = { ...DEFAULT_PTI_POLICY, timeZone: "America/New_York" };
    expect(ptiPolicyPeriod(policy, new Date("2026-11-01T04:30:00Z"))).toEqual({ day: "2026-11-01", start: "2026-11-01", end: "2026-11-02" });
    expect(ptiPolicyPeriod(policy, new Date("2026-11-02T04:30:00Z"))).toEqual({ day: "2026-11-01", start: "2026-11-01", end: "2026-11-02" });
  });
  it("anchors two-day periods and explicit weekly boundaries", () => {
    expect(ptiPolicyPeriod({ ...DEFAULT_PTI_POLICY, frequency: "every2days", effectiveDate: "2026-09-11" }, new Date("2026-09-12T15:00:00Z"))).toMatchObject({ start: "2026-09-11", end: "2026-09-13" });
    expect(ptiPolicyPeriod({ ...DEFAULT_PTI_POLICY, frequency: "weekly", weekStartsOn: 1 }, new Date("2026-09-13T15:00:00Z"))).toMatchObject({ start: "2026-09-07", end: "2026-09-14" });
  });
  it("policy version changes do not manufacture another occurrence", () => {
    const at = new Date("2026-09-11T12:00:00Z");
    const rig = { truckId: "truck", trailerId: null };
    expect(ptiOccurrenceKey("driver", rig, DEFAULT_PTI_POLICY, at, { purpose: "routine" })).toBe(ptiOccurrenceKey("driver", rig, { ...DEFAULT_PTI_POLICY, version: 6 }, at, { purpose: "routine" }));
    expect(ptiOccurrenceKey("driver", rig, DEFAULT_PTI_POLICY, at, { purpose: "routine" })).not.toBe(ptiOccurrenceKey("driver", { ...rig, trailerId: "new" }, DEFAULT_PTI_POLICY, at, { purpose: "routine" }));
  });
  it("refuses a new request ID for an already completed occurrence without writing evidence", async () => {
    const { tx, create } = fakeTx({ occurrence: { id: "accepted-report", completedAt: new Date(), locationStatus: "captured" } });
    expect(await submitPti(ACTOR, baseInput(), tx)).toEqual({ ok: false, reason: "occurrence_completed", inspectionId: "accepted-report" });
    expect(create).not.toHaveBeenCalled();
  });
  it("new-defect purpose cannot bypass the cap without an actual failed check", async () => {
    const { tx } = fakeTx();
    expect(await submitPti(ACTOR, baseInput({ reportContext: { purpose: "newDefect" } }), tx)).toEqual({ ok: false, reason: "invalid_report_context" });
  });
  it("reuses the event report's location exception when that report also satisfies routine cadence", async () => {
    const { tx } = fakeTx({ occurrence: { id: "event-report", occurrenceKey: "event-key", completedAt: new Date(), locationStatus: "denied" } });
    const findUnique = vi.fn().mockResolvedValue({ id: "exception" });
    Object.assign(tx, { ptiPolicyException: { findUnique } });
    const occurrence = await readPtiOccurrence(ACTOR, { truckId: "truck", trailerId: null }, DEFAULT_PTI_POLICY, new Date(), { purpose: "routine" }, tx);
    expect(occurrence.locationRequired).toBe(false);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId_occurrenceKey: { orgId: ACTOR.orgId, occurrenceKey: "event-key" } } }));
  });
  it("projects only rig identity when Today passes an equipment option with extra fields", async () => {
    const { tx } = fakeTx();
    const option = { id: "direct:truck:none", truckId: "truck", trailerId: null, truckUnitNumber: "T-1", templateId: "template", label: "Your rig" };
    await readPtiOccurrence(ACTOR, option, DEFAULT_PTI_POLICY, new Date(), { purpose: "routine" }, tx);
    const call = vi.mocked(tx.ptiInspection.findFirst).mock.calls[0]?.[0];
    expect(call?.where).toMatchObject({ truckId: "truck", trailerId: null });
    expect(call?.where).not.toHaveProperty("id");
    expect(call?.where).not.toHaveProperty("truckUnitNumber");
    expect(call?.where).not.toHaveProperty("label");
  });
});
describe("PTI location evidence", () => {
  const signedAt = new Date("2026-09-11T12:00:00Z");
  const input = { lat: 40, lng: -73, signedAt, receivedAt: new Date("2026-09-11T16:00:00Z"), evidence: { status: "captured" as const, capturedAt: signedAt.toISOString(), accuracy: 25 } };
  it("keeps an offline signing fix valid when receipt is later", () => expect(ptiLocationQualifies(input)).toBe(true));
  it("does not count stale, missing or inaccurate coordinates as a geostamp", () => {
    expect(ptiLocationQualifies({ ...input, lat: null })).toBe(false);
    expect(ptiLocationQualifies({ ...input, evidence: { ...input.evidence, accuracy: 101 } })).toBe(false);
    expect(ptiLocationQualifies({ ...input, evidence: { ...input.evidence, capturedAt: "2026-09-11T11:00:00Z" } })).toBe(false);
    expect(ptiLocationQualifies({ ...input, evidence: null })).toBe(false);
  });
});
