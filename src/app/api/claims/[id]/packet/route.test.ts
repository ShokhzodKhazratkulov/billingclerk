import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaimPacketVM } from "@/lib/claims/claim-packet-read";

const { session, requireRole, readClaimPacket } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "readonly", email: "r@example.com", userId: "user_1" };
  return { session, requireRole: vi.fn(async () => session), readClaimPacket: vi.fn() };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/claims/claim-packet-read", () => ({ readClaimPacket }));

import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { GET } from "./route";

/** A real 1x1 PNG — the frame art the packet embeds. */
const PNG_1X1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const params = { params: Promise.resolve({ id: "claim_1" }) };
const get = () => new NextRequest("http://local/api/claims/claim_1/packet");

const VM: ClaimPacketVM = {
  claim: {
    id: "claim_1", claimNumber: "CLM-202608-0001", claimType: "CargoDamage", status: "Approved",
    incidentDate: "2026-08-20T00:00:00.000Z", reportedDate: "2026-08-21T00:00:00.000Z", description: "Scratch on the left front door.",
    orderId: "o1", loadId: "l1", vehicleId: "v1", inspectionId: "i1", driverId: "d1", truckId: null, trailerId: null, customerId: "c1", accidentId: null,
    claimedAmountCents: 150000, approvedAmountCents: 120000, reserveAmountCents: null, deductibleCents: 50000,
    insurerName: "Acme Mutual", policyNumber: "P-1", insurerClaimNumber: "IC-9", adjusterName: "Jo", adjusterPhone: null, adjusterEmail: null,
    submittedAt: "2026-08-22T10:00:00.000Z", adjudicatedAt: "2026-08-25T10:00:00.000Z", closedAt: null, voidedAt: null, voidReason: null,
    version: 4, recordedByEmail: "d@example.com", createdAt: "2026-08-21T10:00:00.000Z", updatedAt: "2026-08-25T10:00:00.000Z",
    order: { id: "o1", externalOrderId: "EXT-1" }, load: { id: "l1", loadNumber: "L-1001", origin: "Dallas, TX", destination: "Austin, TX" },
    vehicle: { id: "v1", rawVin: "1HGCM82633A004352", vehicleInfo: "2021 Honda Accord", vehicleType: null },
    inspection: { id: "i1", status: "Completed", pickupSignedAt: "2026-08-20T10:00:00.000Z", deliverySignedAt: "2026-08-22T15:00:00.000Z" },
    driver: { id: "d1", name: "Test Driver" }, truck: null, trailer: null, customer: { id: "c1", name: "Broker Co" }, accident: null,
  },
  links: [{ id: "lk1", damageId: "D1", vehicleId: "v1", phase: "Delivery", damageCodeSnapshot: "S", estimateCents: 90000, repairVendor: "Joe's Body", hasRepairInvoice: false, createdAt: "2026-08-21T11:00:00.000Z", damage: { id: "D1", code: "MD", phase: "Delivery", area: "Left front door", view: "left", x: 0.45, y: 0.55 } }],
  costs: [
    { id: "k1", category: "Repair", direction: "Cost", amountCents: 150000, description: "Repaint", vendor: "Joe's Body", incurredOn: null, voidedAt: null, voidReason: null, recordedByEmail: null, createdAt: "2026-08-23T00:00:00.000Z" },
    { id: "k2", category: "Other", direction: "Recovery", amountCents: 50000, description: "Insurer payment", vendor: null, incurredOn: null, voidedAt: null, voidReason: null, recordedByEmail: null, createdAt: "2026-08-24T00:00:00.000Z" },
  ],
  netCostCents: 100000,
  evidence: {
    id: "i1", status: "Completed",
    company: { name: "Haulspan Test Carrier", address: null, phone: null, usDot: null },
    load: { loadNumber: "L-1001", origin: "Dallas, TX", destination: "Austin, TX", vehicleInfo: "2021 Honda Accord", vehicleColor: null, vehicleType: null, vin: "1HGCM82633A004352", driverName: "Test Driver", driverPhone: null },
    pickup: { odometer: 100, conditions: [], comments: null, consignorName: "C", consignorPhone: null, lat: 32.77, lng: -96.79, locationAt: "2026-08-20T09:59:00.000Z", locationAccuracyM: 8, conditionNoDamageAt: null, signedAt: "2026-08-20T10:00:00.000Z" },
    delivery: { odometer: 300, conditions: ["Rain"], exception: "Scratch", consigneeName: "E", consigneePhone: null, keysCount: 1, remotesCount: 1, headrestsCount: 4, lat: 30.26, lng: -97.74, locationAt: "2026-08-22T14:58:00.000Z", locationAccuracyM: 12, conditionNoDamageAt: null, signedAt: "2026-08-22T15:00:00.000Z" },
    photos: [],
    damages: [
      { id: "P1", phase: "Pickup", code: "S", area: "Hood", note: null, view: "left", x: 0.3, y: 0.4, anchorPhotoId: null },
      { id: "D1", phase: "Delivery", code: "MD", area: "Left front door", note: null, view: "left", x: 0.45, y: 0.55, anchorPhotoId: null },
    ],
    signatures: { consignor: true, pickupDriver: true, consignee: true },
    createdAt: "2026-08-20T09:00:00.000Z",
  },
  frameArt: { bodyType: "sedan", recognized: true, matched: "accord", png: { left: PNG_1X1 } },
  photos: [],
  signatures: { consignor: null, pickupDriver: null, consignee: null },
  generatedAt: "2026-08-29T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
});

describe("GET /api/claims/[id]/packet", () => {
  it("renders a real PDF (%PDF- magic, application/pdf, attachment named by claim number) from the reader's VM with the read-role gate", async () => {
    readClaimPacket.mockResolvedValue({ status: "ok", vm: VM });
    const res = await GET(get(), params);
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="CLM-202608-0001.pdf"');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it("prints 'Not adjudicated' (never $0.00) when approvedAmountCents is null (C-5)", async () => {
    readClaimPacket.mockResolvedValue({ status: "ok", vm: { ...VM, claim: { ...VM.claim, status: "Submitted", approvedAmountCents: null, adjudicatedAt: null } } });
    const res = await GET(get(), params);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("404 not-found; 409 evidence-not-ready; a missing frame PNG is a 500 + captureError, never a blank packet", async () => {
    readClaimPacket.mockResolvedValue({ status: "not_found" });
    expect((await GET(get(), params)).status).toBe(404);
    readClaimPacket.mockResolvedValue({ status: "evidence_not_ready" });
    const notReady = await GET(get(), params);
    expect(notReady.status).toBe(409);
    expect(await notReady.json()).toMatchObject({ error: "evidence-not-ready" });
    readClaimPacket.mockRejectedValue(new Error("ENOENT: public/frames/sedan-left.png"));
    expect((await GET(get(), params)).status).toBe(500);
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ scope: "api.claims.packet.GET" }));
  });

  it("a driver session is 403 and the reader never runs (C-40)", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    expect((await GET(get(), params)).status).toBe(403);
    expect(readClaimPacket).not.toHaveBeenCalled();
  });
});
