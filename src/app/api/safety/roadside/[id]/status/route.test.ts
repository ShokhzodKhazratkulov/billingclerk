import { beforeEach, describe, expect, it, vi } from "vitest";

const { sessionRef, requireRole, withOrg, logAction, transitionInspection } = vi.hoisted(() => {
  const sessionRef = { current: { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" } };
  return {
    sessionRef,
    requireRole: vi.fn(async () => sessionRef.current),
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
const postRequest = (body: unknown) =>
  new NextRequest("http://local/api/safety/roadside/insp_1/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  sessionRef.current = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  requireRole.mockImplementation(async () => sessionRef.current);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
  transitionInspection.mockResolvedValue({
    ok: true,
    inspection: { id: "insp_1", status: "Closed" },
    before: { status: "CorrectionCertified", correctedAt: "2026-09-01T00:00:00.000Z", certifiedByEmail: "safety@example.com", certificationNote: "Tires replaced" },
  });
});

describe("POST /api/safety/roadside/[id]/status — BOTH role lists (§5.8, R-4)", () => {
  it("close: a dispatcher passes the coarse gate requireRole(['admin','dispatcher']) and the writer runs with action 'close'", async () => {
    const res = await POST(postRequest({ action: "close" }), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(transitionInspection).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", "close", "d@example.com");
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.close" }), expect.anything());
  });

  it("reopen: a dispatcher is refused 403 in the require-role.ts body shape { error, need:['admin'], have } and withOrg is NEVER called", async () => {
    const res = await POST(postRequest({ action: "reopen" }), ctx("insp_1"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Forbidden", need: ["admin"], have: "dispatcher" });
    expect(withOrg).not.toHaveBeenCalled();
    expect(transitionInspection).not.toHaveBeenCalled();
  });

  it("reopen: admin and owner pass, and the audit row records WHOSE stamp it cleared (panel L3-F1: before.certifiedByEmail = the prior stamp) plus after.status", async () => {
    for (const role of ["admin", "owner"]) {
      sessionRef.current = { ...sessionRef.current, role };
      transitionInspection.mockResolvedValue({
        ok: true,
        inspection: { id: "insp_1", status: "Open" },
        before: { status: "Closed", correctedAt: "2026-09-01T00:00:00.000Z", certifiedByEmail: "safety@example.com", certificationNote: "Tires replaced" },
      });
      const res = await POST(postRequest({ action: "reopen" }), ctx("insp_1"));
      expect(res.status, role).toBe(200);
      expect(transitionInspection).toHaveBeenLastCalledWith(expect.anything(), "org_1", "insp_1", "reopen", "d@example.com");
      expect(logAction).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: "roadside.reopen",
          changes: {
            before: { status: "Closed", correctedAt: "2026-09-01T00:00:00.000Z", certifiedByEmail: "safety@example.com", certificationNote: "Tires replaced" },
            after: { status: "Open" },
          },
        }),
        expect.anything()
      );
    }
  });

  it("close: the audit row carries before/after status only (the stamp is preserved by close, not destroyed)", async () => {
    await POST(postRequest({ action: "close" }), ctx("insp_1"));
    expect(logAction).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "roadside.close", changes: { before: { status: "CorrectionCertified" }, after: { status: "Closed" } } }),
      expect.anything()
    );
  });

  it("a driver/readonly/accountant session gets 403 from the coarse gate BEFORE the body is parsed, on both actions", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    for (const action of ["close", "reopen"]) {
      expect((await POST(postRequest({ action }), ctx("insp_1"))).status).toBe(403);
    }
    expect(transitionInspection).not.toHaveBeenCalled();
  });

  it("400s action 'certify' (own route) and an unknown action before the writer", async () => {
    expect((await POST(postRequest({ action: "certify" }), ctx("insp_1"))).status).toBe(400);
    expect((await POST(postRequest({ action: "Closed" }), ctx("insp_1"))).status).toBe(400);
    expect((await POST(postRequest({ action: "close", status: "Closed" }), ctx("insp_1"))).status).toBe(400);
    expect(transitionInspection).not.toHaveBeenCalled();
  });

  it("returns typed 400 for truncated JSON before the writer", async () => {
    const req = new NextRequest("http://local/api/safety/roadside/insp_1/status", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"action":',
    });
    const res = await POST(req, ctx("insp_1"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(transitionInspection).not.toHaveBeenCalled();
  });

  it.each([
    ["illegal-transition", 409],
    ["close-needs-certification", 422],
    ["not-found", 404],
  ])("a %s refusal maps to %i", async (code, status) => {
    transitionInspection.mockResolvedValue({ ok: false, refusal: { code, status, detail: { from: "Closed", action: "close" } } });
    const res = await POST(postRequest({ action: "close" }), ctx("insp_1"));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
    expect(logAction).not.toHaveBeenCalled();
  });
});
