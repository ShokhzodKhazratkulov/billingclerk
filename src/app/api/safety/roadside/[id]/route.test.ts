import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, readInspection, updateInspectionHeader, archiveInspection, restoreInspection } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    readInspection: vi.fn(),
    updateInspectionHeader: vi.fn(),
    archiveInspection: vi.fn(),
    restoreInspection: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/roadside/write", () => ({ updateInspectionHeader, archiveInspection, restoreInspection }));
vi.mock("@/lib/roadside/read", () => ({ readInspection }));

import { NextRequest, NextResponse } from "next/server";
import { GET, PATCH } from "./route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patchRequest = (body: unknown) =>
  new NextRequest("http://local/api/safety/roadside/insp_1", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/safety/roadside/[id]", () => {
  it("pins the four read roles and returns { inspection, violations }", async () => {
    readInspection.mockResolvedValue({
      id: "insp_1",
      status: "Open",
      reportFileKey: null,
      reportFilename: null,
      violations: [{ id: "v_1" }],
    });
    const res = await GET(new NextRequest("http://local/x"), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      inspection: {
        id: "insp_1",
        status: "Open",
        reportFilename: null,
        hasReport: false,
      },
      violations: [{ id: "v_1" }],
    });
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(readInspection).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1");
  });

  it("404s a cross-org / missing id (the reader returns null) — never a 403", async () => {
    readInspection.mockResolvedValue(null);
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_other"))).status).toBe(404);
  });

  it("a driver-role session is refused 403 before the reader", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await GET(new NextRequest("http://local/x"), ctx("insp_1"))).status).toBe(403);
    expect(readInspection).not.toHaveBeenCalled();
  });

  it("never serializes a foreign stored report capability in the detail response", async () => {
    const foreignKey =
      "documents/roadside-reports/org_2/2026/08/private.pdf";
    readInspection.mockResolvedValue({
      id: "insp_1",
      status: "Open",
      reportFileKey: foreignKey,
      reportFilename: "private.pdf",
      violations: [],
    });

    const response = await GET(
      new NextRequest("http://local/x"),
      ctx("insp_1")
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.inspection).toEqual({
      id: "insp_1",
      status: "Open",
      reportFilename: null,
      hasReport: false,
    });
    expect(JSON.stringify(body)).not.toContain(foreignKey);
    expect(body.inspection).not.toHaveProperty("reportFileKey");
  });
});

describe("PATCH /api/safety/roadside/[id] — header", () => {
  it("pins requireRole(['admin','dispatcher']) for the header branch and delegates the parsed patch", async () => {
    updateInspectionHeader.mockResolvedValue({ ok: true, inspection: { id: "insp_1", city: "Amarillo" } });
    const res = await PATCH(patchRequest({ city: "Amarillo" }), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(updateInspectionHeader).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1", { city: "Amarillo" });
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.updateHeader" }), expect.anything());
  });

  it("400s the server-owned keys — { status }, the MIXED body { city, totalFineCents } (F2/C-31), an empty patch — before the writer", async () => {
    expect((await PATCH(patchRequest({ status: "Closed" }), ctx("insp_1"))).status).toBe(400);
    expect((await PATCH(patchRequest({ city: "Amarillo", totalFineCents: 0 }), ctx("insp_1"))).status).toBe(400);
    expect((await PATCH(patchRequest({ reportFileKey: "documents/roadside-reports/other/x.pdf" }), ctx("insp_1"))).status).toBe(400);
    expect((await PATCH(patchRequest({}), ctx("insp_1"))).status).toBe(400);
    expect(updateInspectionHeader).not.toHaveBeenCalled();
  });

  it("returns typed 400 for truncated JSON before either writer runs", async () => {
    const req = new NextRequest("http://local/api/safety/roadside/insp_1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: '{"city":',
    });
    const res = await PATCH(req, ctx("insp_1"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(updateInspectionHeader).not.toHaveBeenCalled();
    expect(archiveInspection).not.toHaveBeenCalled();
    expect(restoreInspection).not.toHaveBeenCalled();
  });

  it.each([
    ["header-frozen", 409],
    ["not-found", 404],
    ["archived", 409],
    ["driver-required", 422],
    ["co-driver-equals-driver", 422],
    ["report-number-active", 409],
  ])("a %s refusal maps to %i and does not log", async (code, status) => {
    updateInspectionHeader.mockResolvedValue({ ok: false, refusal: { code, status } });
    const res = await PATCH(patchRequest({ city: "x" }), ctx("insp_1"));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
    expect(logAction).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/safety/roadside/[id] — archive/restore", () => {
  it("the archive branch calls requireRole(['admin']) and archiveInspection once", async () => {
    archiveInspection.mockResolvedValue({ ok: true, inspection: { id: "insp_1" } });
    const res = await PATCH(patchRequest({ archived: true }), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(archiveInspection).toHaveBeenCalledWith(expect.anything(), "org_1", "insp_1");
    expect(restoreInspection).not.toHaveBeenCalled();
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.archive" }), expect.anything());
  });

  it("archived:false calls restoreInspection and logs roadside.restore", async () => {
    restoreInspection.mockResolvedValue({ ok: true, inspection: { id: "insp_1" } });
    const res = await PATCH(patchRequest({ archived: false }), ctx("insp_1"));
    expect(res.status).toBe(200);
    expect(restoreInspection).toHaveBeenCalledTimes(1);
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.restore" }), expect.anything());
  });

  it("{ archived: true, city: 'x' } is a 400 (strict) and calls neither action", async () => {
    expect((await PATCH(patchRequest({ archived: true, city: "x" }), ctx("insp_1"))).status).toBe(400);
    expect(archiveInspection).not.toHaveBeenCalled();
    expect(restoreInspection).not.toHaveBeenCalled();
  });

  it("a dispatcher (non-admin) is refused 403 on the archive branch and no action runs", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await PATCH(patchRequest({ archived: true }), ctx("insp_1"))).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(archiveInspection).not.toHaveBeenCalled();
  });

  it("not-archived / archived / not-found refusals map to 409 / 409 / 404", async () => {
    restoreInspection.mockResolvedValue({ ok: false, refusal: { code: "not-archived", status: 409 } });
    expect((await PATCH(patchRequest({ archived: false }), ctx("insp_1"))).status).toBe(409);
    archiveInspection.mockResolvedValue({ ok: false, refusal: { code: "archived", status: 409 } });
    expect((await PATCH(patchRequest({ archived: true }), ctx("insp_1"))).status).toBe(409);
    archiveInspection.mockResolvedValue({ ok: false, refusal: { code: "not-found", status: 404 } });
    expect((await PATCH(patchRequest({ archived: true }), ctx("insp_x"))).status).toBe(404);
    expect(logAction).not.toHaveBeenCalled();
  });
});
