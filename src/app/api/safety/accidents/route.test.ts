import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, listAccidents, readAccident, createAccident } =
  vi.hoisted(() => {
    const session = {
      orgId: "org_1",
      role: "admin",
      email: "admin@example.com",
      userId: "user_1",
    };
    return {
      session,
      requireRole: vi.fn(async () => session),
      withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({})
      ),
      listAccidents: vi.fn(),
      readAccident: vi.fn(),
      createAccident: vi.fn(),
    };
  });

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/accidents/read", () => ({ listAccidents, readAccident }));
vi.mock("@/lib/accidents/write", () => ({ createAccident }));

import { NextRequest, NextResponse } from "next/server";
import { ACCIDENT_REFUSAL_CODES } from "@/lib/accidents/vocabulary";
import { REFUSAL_STATUS } from "@/lib/accidents/refusal";
import { GET, POST } from "./route";

const createBody = {
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  occurredOn: "2026-08-30",
  fatalities: 0,
  injuries: 0,
  towAway: false,
  hazmatRelease: false,
  driverCondition: "NoInjuries",
  driverReceivedMovingTrafficCitationWithin32Hours: false,
  operatedOnPublicRoadInCommerce: null,
  part382CoveredAndSafetySensitive: null,
  excludedActivityOnly: null,
};

function get(query = "") {
  return new NextRequest(`http://local/api/safety/accidents${query}`);
}

function post(body: unknown) {
  return new NextRequest("http://local/api/safety/accidents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "admin";
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({})
  );
  readAccident.mockResolvedValue({ id: "acc_1", accidentNumber: "ACC-2026-0001" });
});

describe("GET /api/safety/accidents", () => {
  it("pins view roles and threads the validated query", async () => {
    listAccidents.mockResolvedValue({ items: [{ id: "acc_1" }], nextCursor: null });
    const res = await GET(get("?driverId=drv_1&recordable=1&includeArchived=1&take=10"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith([
      "admin",
      "dispatcher",
      "accountant",
      "readonly",
    ]);
    expect(listAccidents).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({
        driverId: "drv_1",
        recordable: true,
        includeArchived: true,
        take: 10,
      })
    );
    expect(await res.json()).toEqual({ items: [{ id: "acc_1" }], nextCursor: null });
  });

  it("400s a strict/bad query before tenant work", async () => {
    expect((await GET(get("?take=0"))).status).toBe(400);
    expect((await GET(get("?unknown=1"))).status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("refuses a driver role before tenant work", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    expect((await GET(get())).status).toBe(403);
    expect(listAccidents).not.toHaveBeenCalled();
  });
});

describe("POST /api/safety/accidents", () => {
  it("allows a dispatcher fact-only body, returns the projected row, and pins write roles", async () => {
    session.role = "dispatcher";
    createAccident.mockResolvedValue({ ok: true, accident: { id: "acc_1" } });
    const res = await POST(post(createBody));
    expect(res.status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(createAccident).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining(createBody),
      expect.objectContaining({
        session,
        route: "POST /api/safety/accidents",
      }),
      false
    );
    expect(readAccident).toHaveBeenCalledWith(expect.anything(), "org_1", "acc_1");
    expect(await res.json()).toEqual({
      accident: { id: "acc_1", accidentNumber: "ACC-2026-0001" },
    });
  });

  it("403s a dispatcher body carrying even null/false adjudication keys before withOrg (C-2/F4)", async () => {
    session.role = "dispatcher";
    for (const body of [
      { ...createBody, preventability: null },
      { ...createBody, drugTestRequired: false },
      { ...createBody, drugTestCompletedOn: null },
    ]) {
      const res = await POST(post(body));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ need: ["admin"], have: "dispatcher" });
    }
    expect(withOrg).not.toHaveBeenCalled();
    expect(createAccident).not.toHaveBeenCalled();
  });

  it("an admin may set adjudication fields and passes adjudicationAllowed=true", async () => {
    createAccident.mockResolvedValue({ ok: true, accident: { id: "acc_1" } });
    const res = await POST(
      post({ ...createBody, preventability: "Preventable", drugTestRequired: false })
    );
    expect(res.status).toBe(201);
    expect(createAccident).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.anything(),
      expect.anything(),
      true
    );
  });

  it("400s missing/unknown/server-owned fields before tenant work", async () => {
    expect((await POST(post({ ...createBody, occurredOn: undefined }))).status).toBe(400);
    expect((await POST(post({ ...createBody, accidentNumber: "ACC-X" }))).status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("maps every typed Accident refusal exhaustively", async () => {
    for (const code of ACCIDENT_REFUSAL_CODES) {
      createAccident.mockResolvedValue({
        ok: false,
        refusal: { code, status: REFUSAL_STATUS[code], detail: { marker: code } },
      });
      const res = await POST(post(createBody));
      expect(res.status, code).toBe(REFUSAL_STATUS[code]);
      expect(await res.json()).toMatchObject({ error: code, marker: code });
    }
  });

  it("classifies code-less PG18 RESTRICT, unique, CHECK and deadlock errors", async () => {
    createAccident.mockRejectedValue(
      new Error('update or delete violates RESTRICT setting of foreign key constraint "x"')
    );
    expect((await POST(post(createBody))).status).toBe(409);
    createAccident.mockRejectedValue({ code: "P2002" });
    expect((await POST(post(createBody))).status).toBe(409);
    createAccident.mockRejectedValue({ code: "23514" });
    expect((await POST(post(createBody))).status).toBe(422);
    createAccident.mockRejectedValue({ code: "40P01" });
    expect((await POST(post(createBody))).status).toBe(503);
  });
});
