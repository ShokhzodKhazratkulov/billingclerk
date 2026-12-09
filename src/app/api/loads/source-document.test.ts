import { beforeEach, describe, expect, it, vi } from "vitest";
import { post, txFor } from "./route-fixtures";
const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
const auditWriter = vi.hoisted(() => vi.fn(async () => {}));
let currentTx: ReturnType<typeof txFor>;
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: auditWriter }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn(), observeWarning: vi.fn() }));
vi.mock("@/lib/customer", () => ({ resolveCustomerId: vi.fn(async () => ({ id: "cus1", status: "Active" })) }));
vi.mock("@/lib/p6/legacy-sync", () => import("@/test/p6-legacy-sync-mock"));
vi.mock("@/lib/credit-limit-server", () => ({ evaluateCustomerCreditForLoadTx: vi.fn(async () => null) }));
vi.mock("@/lib/trips/ownership", () => ({ takeLoadOwnerLock: vi.fn(async () => {}), readActiveTripOwner: vi.fn(async () => null) }));
vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn(async (_org: string, fn: (tx: unknown) => unknown) => fn(currentTx)) }));
import { POST } from "./route";
beforeEach(() => { vi.clearAllMocks(); });

/** D1 web upload → create round-trip links the unclaimed Document server-side. */
describe("POST /api/loads — D1: links the web-upload Document to the new load", () => {
  const base = { customerName: "Broker", origin: "A", destination: "B", paymentTerms: "Net 30" };
  const key = "documents/org1/2026/07/uuid-rc.pdf";

  it("rejects an unresolved source-rate conflict before creating a load", async () => {
    currentTx = txFor({ documentParsedData: { carrierRateCandidates: [{ amount: 800 }, { amount: 950 }] } });
    const res = await POST(post({ ...base, sourceDocumentKey: key, grossRate: 950 }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("SOURCE_DOCUMENT_REVIEW_REQUIRED");
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("records the operator's source resolution with the approved gross rate", async () => {
    currentTx = txFor({ documentParsedData: { carrierRateCandidates: [{ amount: 800 }, { amount: 950 }] } });
    const res = await POST(post({ ...base, sourceDocumentKey: key, financials: { grossRate: 800, driverPay: 0 }, sourceReviewReason: "Broker confirmed page 1 is authoritative." }));
    expect(res.status).toBe(200);
    expect(auditWriter).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ changes: expect.objectContaining({ after: expect.objectContaining({ sourceReviewReason: "Broker confirmed page 1 is authoritative.", approvedGrossCents: 80000 }) }) }), expect.anything());
  });

  it("refuses a review note without an explicitly approved carrier rate", async () => {
    currentTx = txFor({ documentParsedData: { carrierRateCandidates: [{ amount: 800 }, { amount: 950 }] } });
    const res = await POST(post({ ...base, sourceDocumentKey: key, sourceReviewReason: "Broker confirmed page 1." }));
    expect(res.status).toBe(409);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it.each([
    { paymentMethodCandidates: ["BILL", "COD"] },
    { paymentMethod: "BILL", paymentTerms: "COP" },
  ])("requires an explicit verified payment method instead of defaulting an ambiguous source to BILL: %j", async (documentParsedData) => {
    currentTx = txFor({ documentParsedData });
    const input = { ...base, sourceDocumentKey: key, grossRate: 950, sourceReviewReason: "Verified against signed dispatch instructions." };
    expect((await POST(post(input))).status).toBe(409);
    expect(currentTx._create).not.toHaveBeenCalled();
    expect((await POST(post({ ...input, paymentMethod: "COD" }))).status).toBe(200);
    expect(currentTx._create.mock.calls[0][0].data.paymentMethod).toBe("COD");
  });

  it("does not accept a missing-manifest placeholder even with a review note", async () => {
    currentTx = txFor({ documentParsedData: { missingVehicleManifest: true } });
    const res = await POST(post({ ...base, sourceDocumentKey: key, grossRate: 950, vehicles: [{ vehicleInfo: "See missing page 2" }], sourceReviewReason: "Reviewed the source" }));
    expect(res.status).toBe(409);
    expect(currentTx._create).not.toHaveBeenCalled();
  });

  it("updateMany scopes to (orgId, key, loadId:null) and sets loadId to the created load", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, sourceDocumentKey: key, grossRate: 1000 }));
    expect(res.status).toBe(200);
    expect(currentTx._documentUpdateMany).toHaveBeenCalledTimes(1);
    const call = currentTx._documentUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(call.where).toEqual({ orgId: "org1", key, loadId: null });
    expect(call.data).toEqual({ loadId: currentTx._create.mock.calls[0][0].data.id });
  });

  it("does NOT touch Document when no sourceDocumentKey is sent (manual load)", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, grossRate: 1000 }));
    expect(res.status).toBe(200);
    expect(currentTx._documentUpdateMany).not.toHaveBeenCalled();
  });

  it("copies a server-owned Document review flag onto the created Load", async () => {
    currentTx = txFor({ documentNeedsReview: true });
    const res = await POST(post({ ...base, sourceDocumentKey: key, grossRate: 1000 }));
    expect(res.status).toBe(200);
    const createData = currentTx._create.mock.calls[0][0].data as Record<string, unknown>;
    expect(createData.needsReview).toBe(true);
  });

  it("rejects (400) an out-of-namespace key BEFORE any create/link (IDOR guard, no Document touch)", async () => {
    currentTx = txFor({});
    const res = await POST(post({ ...base, sourceDocumentKey: "documents/other-org/2026/07/x.pdf", grossRate: 1000 }));
    expect(res.status).toBe(400);
    expect(currentTx._create).not.toHaveBeenCalled();
    expect(currentTx._documentUpdateMany).not.toHaveBeenCalled();
  });
});
