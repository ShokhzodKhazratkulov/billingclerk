import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  readAccident,
  updateAccident,
  setAccidentArchived,
} = vi.hoisted(() => {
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
    readAccident: vi.fn(),
    updateAccident: vi.fn(),
    setAccidentArchived: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/accidents/read", () => ({ readAccident }));
vi.mock("@/lib/accidents/write", () => ({ updateAccident, setAccidentArchived }));

import { NextRequest, NextResponse } from "next/server";
import { GET, PATCH } from "./route";

const ctx = { params: Promise.resolve({ id: "acc_1" }) };

function get() {
  return new NextRequest("http://local/api/safety/accidents/acc_1");
}

function patch(body: unknown) {
  return new NextRequest("http://local/api/safety/accidents/acc_1", {
    method: "PATCH",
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
  readAccident.mockResolvedValue({ id: "acc_1", version: 3, archivedAt: null });
});

describe("GET /api/safety/accidents/[id]", () => {
  it("pins view roles and returns archived rows by id", async () => {
    readAccident.mockResolvedValue({ id: "acc_1", archivedAt: "2026-08-30", version: 2 });
    const res = await GET(get(), ctx);
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith([
      "admin",
      "dispatcher",
      "accountant",
      "readonly",
    ]);
    expect(await res.json()).toEqual({
      accident: { id: "acc_1", archivedAt: "2026-08-30", version: 2 },
    });
  });

  it("404s a missing/cross-org id", async () => {
    readAccident.mockResolvedValue(null);
    expect((await GET(get(), ctx)).status).toBe(404);
  });

  it("refuses a driver role before tenant work", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    expect((await GET(get(), ctx)).status).toBe(403);
    expect(readAccident).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/safety/accidents/[id]", () => {
  it("allows a dispatcher fact update and passes only fact fields", async () => {
    session.role = "dispatcher";
    updateAccident.mockResolvedValue({ ok: true, accident: { id: "acc_1" } });
    const res = await PATCH(
      patch({ action: "update", expectedVersion: 2, narrative: "Corrected facts" }),
      ctx
    );
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(updateAccident).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "acc_1",
      2,
      { narrative: "Corrected facts" },
      expect.objectContaining({ route: "PATCH /api/safety/accidents/[id]" }),
      false
    );
    expect(await res.json()).toEqual({
      accident: { id: "acc_1", version: 3, archivedAt: null },
    });
  });

  it("403s dispatcher adjudication, archive and restore branches before withOrg", async () => {
    session.role = "dispatcher";
    for (const body of [
      { action: "update", expectedVersion: 2, preventability: null },
      { action: "update", expectedVersion: 2, drugTestRequired: false },
      { action: "archive", expectedVersion: 2 },
      { action: "restore", expectedVersion: 2 },
    ]) {
      const res = await PATCH(patch(body), ctx);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ need: ["admin"], have: "dispatcher" });
    }
    expect(withOrg).not.toHaveBeenCalled();
    expect(updateAccident).not.toHaveBeenCalled();
    expect(setAccidentArchived).not.toHaveBeenCalled();
  });

  it("an admin archives and restores through the same versioned writer", async () => {
    setAccidentArchived.mockResolvedValue({ ok: true, accident: { id: "acc_1" } });
    expect(
      (await PATCH(patch({ action: "archive", expectedVersion: 2 }), ctx)).status
    ).toBe(200);
    expect(setAccidentArchived).toHaveBeenLastCalledWith(
      expect.anything(),
      "org_1",
      "acc_1",
      2,
      true,
      expect.anything()
    );
    expect(
      (await PATCH(patch({ action: "restore", expectedVersion: 3 }), ctx)).status
    ).toBe(200);
    expect(setAccidentArchived).toHaveBeenLastCalledWith(
      expect.anything(),
      "org_1",
      "acc_1",
      3,
      false,
      expect.anything()
    );
  });

  it("400s strict/malformed updates before tenant work", async () => {
    expect(
      (await PATCH(patch({ action: "update", expectedVersion: 1 }), ctx)).status
    ).toBe(400);
    expect(
      (
        await PATCH(
          patch({ action: "update", expectedVersion: 1, cargoVinSnapshot: [] }),
          ctx
        )
      ).status
    ).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("preserves stale-version/live-claims refusal detail", async () => {
    for (const refusal of [
      { code: "stale-version", status: 409, detail: { currentVersion: 8 } },
      { code: "accident-has-live-claims", status: 409, detail: { liveClaims: 2 } },
      { code: "archived", status: 409 },
      { code: "not-found", status: 404 },
    ]) {
      updateAccident.mockResolvedValue({ ok: false, refusal });
      const res = await PATCH(
        patch({ action: "update", expectedVersion: 2, narrative: "x" }),
        ctx
      );
      expect(res.status, refusal.code).toBe(refusal.status);
      expect(await res.json()).toMatchObject({ error: refusal.code, ...refusal.detail });
    }
  });
});
