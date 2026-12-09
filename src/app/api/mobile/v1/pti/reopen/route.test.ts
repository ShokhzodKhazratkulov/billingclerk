import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({ context: vi.fn(), withOrg: vi.fn(), reopen: vi.fn(), capture: vi.fn() }));
vi.mock("@/lib/mobile/context", () => ({ requireMobileContext: mocks.context }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/pti-submission-fence", () => ({ reopenPtiSubmission: mocks.reopen }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.capture }));
import { POST } from "./route";

const actor = { orgId: "org_reopen", driverId: "driver_reopen", userId: "user_reopen", email: "driver@example.com", role: "driver" };
const tx = { transaction: "tenant-scoped" };
const request = (body: unknown = { clientMutationId: "old-mutation-1234" }) => new NextRequest("https://example.com/api/mobile/v1/pti/reopen", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue(actor);
  mocks.withOrg.mockImplementation(async (_orgId: string, callback: (tx: object) => unknown) => callback(tx));
  mocks.reopen.mockResolvedValue({ ok: true, inspection: null, replacementClientMutationId: "pti-new-identity", photos: [] });
});

describe("POST /api/mobile/v1/pti/reopen", () => {
  it("requires authentication before any lookup or fence", async () => {
    mocks.context.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await POST(request())).status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
  it("requires a PTI-capable role and a linked driver", async () => {
    mocks.context.mockResolvedValue({ ...actor, role: "readonly" });
    expect((await POST(request())).status).toBe(403);
    mocks.context.mockResolvedValue({ ...actor, driverId: null });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ reason: "no_driver_profile" });
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
  it.each([{}, null, { clientMutationId: "short" }, { clientMutationId: "bad/identifier" }, { clientMutationId: "x".repeat(121) }, { clientMutationId: "old-mutation-1234", orgId: "victim" }, { clientMutationId: "old-mutation-1234", replacementClientMutationId: "attacker-chosen" }])("rejects invalid or client-selected scope/replacement: %j", async (body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "invalid_input" });
    expect(mocks.reopen).not.toHaveBeenCalled();
  });
  it("rejects malformed JSON without writing a fence", async () => {
    const response = await POST(new NextRequest("https://example.com/api/mobile/v1/pti/reopen", { method: "POST", body: "{" }));
    expect(response.status).toBe(400);
    expect(mocks.reopen).not.toHaveBeenCalled();
  });
  it("uses the authenticated actor and returns the durable replacement with no caching", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, inspection: null, replacementClientMutationId: "pti-new-identity", photos: [] });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.withOrg).toHaveBeenCalledWith(actor.orgId, expect.any(Function));
    expect(mocks.reopen).toHaveBeenCalledWith(actor, "old-mutation-1234", tx);
  });
  it("returns the accepted inspection and exact photo receipts without an edit token", async () => {
    const accepted = { ok: true, inspection: { id: "accepted_report", items: [], defects: [] }, replacementClientMutationId: null, photos: [{ id: "photo_1", clientMutationId: "photo-request-1234" }] };
    mocks.reopen.mockResolvedValue(accepted);
    expect(await (await POST(request())).json()).toEqual(accepted);
  });
  it("does not authorize local editing after a failed or uncertain fence write", async () => {
    mocks.reopen.mockRejectedValue(new Error("COMMIT acknowledgement unavailable"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ reason: "reopen_unavailable" });
    expect(mocks.capture).toHaveBeenCalled();
  });
});
