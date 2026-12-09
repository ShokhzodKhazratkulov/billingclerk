import { describe, expect, it } from "vitest";
import { mayConfigureLoadInspection, resolveCustomerInspectionPolicy } from "./policy";
import { transitionWorkflow, workflowView } from "@/lib/mobile/workflow-contract";
import { externalInspectionAttestationInputSchema } from "./contract";

const now = new Date("2026-09-11T12:00:00Z");
const eligible = { storedPolicy: null, customerProviderId: "central-dispatch", externalReference: "CD123",
  capableClient: true, unstarted: true, now };
describe("external inspection policy and movement", () => {
  it("requires explicit broker configuration, capable client and new work", () => {
    expect(resolveCustomerInspectionPolicy(eligible)?.providerId).toBe("central-dispatch");
    expect(resolveCustomerInspectionPolicy({ ...eligible, customerProviderId: "Ready Logistics" })).toBeNull();
    expect(resolveCustomerInspectionPolicy({ ...eligible, capableClient: false })).toBeNull();
    expect(resolveCustomerInspectionPolicy({ ...eligible, unstarted: false })).toBeNull();
  });
  it("does not let customer defaults replace a load's native override", () => {
    expect(resolveCustomerInspectionPolicy({ ...eligible, storedPolicy: { mode: "native" } })).toBeNull();
  });
  it("preserves a resolved snapshot after a broker setting changes", () => {
    const policy = resolveCustomerInspectionPolicy(eligible);
    expect(resolveCustomerInspectionPolicy({ ...eligible, storedPolicy: policy, customerProviderId: "vinlocity" })).toEqual(policy);
  });
  it("records four actual movements without inspection states", () => {
    expect(workflowView("Assigned", null, "external").nextCommand).toBe("arrive-pickup");
    expect(transitionWorkflow("Assigned", "arrive-pickup", "external")).toEqual({ ok: true, state: "PickupArrived" });
    expect(transitionWorkflow("PickupArrived", "start-transit", "external")).toEqual({ ok: true, state: "InTransit" });
    expect(transitionWorkflow("InTransit", "arrive-delivery", "external")).toEqual({ ok: true, state: "DeliveryArrived" });
    expect(transitionWorkflow("DeliveryArrived", "complete", "external")).toEqual({ ok: true, state: "Completed" });
    expect(workflowView("Completed", null, "external").completedSteps).toBe(4);
  });
  it("does not weaken the native path or permit fake external inspections", () => {
    expect(transitionWorkflow("PickupArrived", "start-transit").ok).toBe(false);
    expect(transitionWorkflow("PickupArrived", "validate-vin", "external").ok).toBe(false);
    expect(transitionWorkflow("VinVerified", "confirm-pickup-inspection", "external").ok).toBe(false);
    expect(transitionWorkflow("Assigned", "complete", "external").ok).toBe(false);
  });
  it("refuses changing a policy after work, evidence or Trip assignment", () => {
    const input = { status: "Pending", workflowState: null, commandCount: 0, inspectionCount: 0, activeTripCount: 0 };
    expect(mayConfigureLoadInspection(input)).toBe(true);
    expect(mayConfigureLoadInspection({ ...input, inspectionCount: 1 })).toBe(false);
    expect(mayConfigureLoadInspection({ ...input, commandCount: 1 })).toBe(false);
    expect(mayConfigureLoadInspection({ ...input, activeTripCount: 1 })).toBe(false);
  });
  it("requires a reason and truthful location metadata for an unavailable inspection", () => {
    const input = { requestId: "external-123", loadId: "load1", providerId: "carpool", policyVersion: 1,
      response: "could_not", reason: null, occurredAt: now.toISOString(), vehicleIds: ["v1"], vehicleIdentities: [{ id: "v1", vin: null }],
      location: { status: "unavailable", lat: null, lng: null, accuracyM: null, fixedAt: null } };
    expect(externalInspectionAttestationInputSchema.safeParse(input).success).toBe(false);
    expect(externalInspectionAttestationInputSchema.safeParse({ ...input, reason: "App would not submit" }).success).toBe(true);
    expect(externalInspectionAttestationInputSchema.safeParse({ ...input, reason: "No signal", location: { ...input.location, lat: 30 } }).success).toBe(false);
  });
});
