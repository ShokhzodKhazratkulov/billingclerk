import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordExternalInspectionAttestation } from "./attestation-server";
import { configureInspectionPolicy } from "./policy-server";
import type { MobileContext } from "@/lib/mobile/context";
import type { ExternalInspectionAttestationInput } from "./contract";

const audit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: (...args: unknown[]) => audit(...args) }));
const actor = { userId: "u1", orgId: "o1", role: "driver", driverId: "dr1", email: "driver@example.com" } as MobileContext;
const now = new Date("2026-09-11T13:00:00.000Z");
const policy = { mode: "external", version: 1, providerId: "carpool", source: "load", requiredPhases: ["Pickup", "Delivery"], externalReference: null, resolvedAt: "2026-09-11T09:00:00.000Z" };
const input: ExternalInspectionAttestationInput = {
  loadId: "l1", requestId: "external-1", providerId: "carpool", policyVersion: 1,
  response: "submitted", reason: null, occurredAt: "2026-09-11T12:59:00.000Z",
  vehicleIds: ["v1"], vehicleIdentities: [{ id: "v1", vin: "1HGCM82633A004352" }],
  location: { status: "unavailable", lat: null, lng: null, accuracyM: null, fixedAt: null },
};
const load = {
  id: "l1", orderId: "order1", driverId: "dr1", status: "Delivered", cargoInspectionPolicy: policy,
  createdAt: new Date("2026-09-11T08:00:00.000Z"), vin: "1HGCM82633A004352",
  assignedVehicles: [{ id: "v1", rawVin: "1HGCM82633A004352", normalizedVin: "1HGCM82633A004352", vehicleInfo: "Honda" }],
  operationsExceptions: [],
};
function tx(overrides: { load?: unknown; prior?: unknown } = {}) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([]), $executeRaw: vi.fn().mockResolvedValue(1),
    load: { findFirst: vi.fn().mockResolvedValue(overrides.load === undefined ? load : overrides.load), update: vi.fn() },
    externalInspectionAttestation: {
      findUnique: vi.fn().mockResolvedValue(overrides.prior ?? null),
      create: vi.fn().mockImplementation(async ({ data }) => ({ id: "a1", ...data })),
    },
  };
}
beforeEach(() => { audit.mockReset(); audit.mockResolvedValue(undefined); });
describe("external driver attestation authority", () => {
  it("records only a driver's report, with critical audit and independent received time", async () => {
    const db = tx();
    await expect(recordExternalInspectionAttestation(db as never, actor, input, now)).resolves.toEqual({
      id: "a1", response: "submitted", receivedAt: now.toISOString(), replayed: false,
    });
    expect(db.externalInspectionAttestation.create.mock.calls[0][0].data).toMatchObject({ actorUserId: "u1", driverId: "dr1", vehicleIdentities: input.vehicleIdentities, occurredAt: new Date(input.occurredAt) });
    expect(audit).toHaveBeenCalledOnce();
    expect(db.load.update).not.toHaveBeenCalled();
  });
  it("refuses office impersonation, absent assignment and premature delivery", async () => {
    await expect(recordExternalInspectionAttestation(tx() as never, { ...actor, role: "admin", driverId: null }, input, now)).rejects.toMatchObject({ code: "driver_required" });
    await expect(recordExternalInspectionAttestation(tx({ load: null }) as never, actor, input, now)).rejects.toMatchObject({ code: "not_found" });
    const db = tx({ load: { ...load, status: "InTransit" } });
    await expect(recordExternalInspectionAttestation(db as never, actor, input, now)).rejects.toMatchObject({ code: "delivery_pending" });
    expect(db.externalInspectionAttestation.create).not.toHaveBeenCalled();
  });
  it("refuses a substituted VIN even when the row ID did not change", async () => {
    const db = tx({ load: { ...load, assignedVehicles: [{ ...load.assignedVehicles[0], normalizedVin: "1HGCM82633A004353" }] } });
    await expect(recordExternalInspectionAttestation(db as never, actor, input, now)).rejects.toMatchObject({ code: "vehicle_scope_changed" });
    expect(db.externalInspectionAttestation.create).not.toHaveBeenCalled();
  });
  it("returns an exact replay without a second audit, even after reassignment", async () => {
    const prior = { ...input, id: "a1", orgId: "o1", driverId: "dr1", actorUserId: "u1", occurredAt: new Date(input.occurredAt), receivedAt: now,
      location: { lng: null, fixedAt: null, lat: null, accuracyM: null, status: "unavailable" } };
    const db = tx({ prior, load: null });
    await expect(recordExternalInspectionAttestation(db as never, actor, input, now)).resolves.toMatchObject({ replayed: true });
    expect(db.externalInspectionAttestation.create).not.toHaveBeenCalled(); expect(audit).not.toHaveBeenCalled();
    await expect(recordExternalInspectionAttestation(db as never, actor, { ...input, response: "not_yet" }, now)).rejects.toMatchObject({ code: "request_conflict" });
  });
  it("does not return success if its critical audit fails", async () => {
    audit.mockRejectedValueOnce(new Error("Audit write refused"));
    await expect(recordExternalInspectionAttestation(tx() as never, actor, input, now)).rejects.toThrow("Audit write refused");
  });
  it("does not let dispatchers change inspection exemptions", async () => {
    const db = tx();
    await expect(configureInspectionPolicy(db as never, { ...actor, role: "dispatcher" }, { scope: "customer", customerId: "c1", providerId: "carpool" })).rejects.toMatchObject({ code: "forbidden" });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
