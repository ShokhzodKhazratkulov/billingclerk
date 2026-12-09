import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, transitionInspection } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "safety@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    transitionInspection: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/roadside/write", () => ({ transitionInspection }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const postRequest = (body?: unknown) =>
  new NextRequest("http://local/api/safety/roadside/insp_1/certify", {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("POST /api/safety/roadside/[id]/certify", () => {
  it("pins requireRole(['admin','dispatcher']) and delegates transitionInspection(tx, org, id, 'certify', SESSION EMAIL, note)", async () => {
    transitionInspection.mockResolvedValue({ ok: true, inspection: { id: "insp_1", status: "CorrectionCertified", certifiedByEmail: "safety@example.com", correctedAt: "2026-08-30T00:00:00.000Z" } });
    const res = await POST(postRequest({ certificationNote: "Tires replaced 8/30" }), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(transitionInspection).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", "certify", "safety@example.com", "Tires replaced 8/30");
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.certify", entityType: "RoadsideInspection", entityId: "insp_1" }), expect.anything());
  });

  it("an empty body certifies with a null note; a body naming status/correctedAt/certifiedByEmail is a 400", async () => {
    transitionInspection.mockResolvedValue({ ok: true, inspection: { id: "insp_1" } });
    expect((await POST(postRequest(), ctx("insp_1"))).status).toBe(200);
    expect(transitionInspection).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", "certify", "safety@example.com", null);
    transitionInspection.mockClear();
    expect((await POST(postRequest({ status: "CorrectionCertified" }), ctx("insp_1"))).status).toBe(400);
    expect((await POST(postRequest({ certifiedByEmail: "x@y" }), ctx("insp_1"))).status).toBe(400);
    expect(transitionInspection).not.toHaveBeenCalled();
  });

  it("distinguishes an allowed empty body from truncated JSON", async () => {
    const req = new NextRequest("http://local/api/safety/roadside/insp_1/certify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"certificationNote":',
    });
    const res = await POST(req, ctx("insp_1"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(transitionInspection).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing-to-certify", 422],
    ["uncorrected-violations", 422],
    ["illegal-transition", 409],
    ["archived", 409],
    ["not-found", 404],
  ])("a %s refusal maps to %i", async (code, status) => {
    transitionInspection.mockResolvedValue({ ok: false, refusal: { code, status, detail: { count: 1 } } });
    const res = await POST(postRequest({}), ctx("insp_1"));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: code, count: 1 });
    expect(logAction).not.toHaveBeenCalled();
  });

  it("a readonly session is refused 403; a 23514 stamp CHECK from the DB is 409 stamp-invariant", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    expect((await POST(postRequest({}), ctx("insp_1"))).status).toBe(403);
    expect(transitionInspection).not.toHaveBeenCalled();
    requireRole.mockResolvedValue(session);
    transitionInspection.mockRejectedValue(Object.assign(new Error('violates check constraint "RoadsideInspection_certification_stamp_check"'), { code: "23514" }));
    const res = await POST(postRequest({}), ctx("insp_1"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("stamp-invariant");
  });
});
