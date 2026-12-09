import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, registerRows, buildRegisterCsv } = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    registerRows: vi.fn(),
    buildRegisterCsv: vi.fn(() => "Register #\nACC-2026-0001"),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/accidents/read", () => ({ registerRows, buildRegisterCsv }));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

function request(query = "") {
  return new NextRequest(`http://local/api/safety/accidents/export${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-30T15:00:00.000Z"));
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
  registerRows.mockResolvedValue([{ id: "acc_1" }]);
  buildRegisterCsv.mockReturnValue("Register #\nACC-2026-0001");
});

afterEach(() => vi.useRealTimers());

describe("GET /api/safety/accidents/export", () => {
  it("pins the export roles, defaults to the 3-year recordable window, and returns hardened CSV headers", async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(registerRows).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      {
        from: new Date("2023-08-30T00:00:00.000Z"),
        to: new Date("2026-08-30T00:00:00.000Z"),
      },
      true
    );
    expect(buildRegisterCsv).toHaveBeenCalledWith([{ id: "acc_1" }]);
    expect(await res.text()).toBe("Register #\nACC-2026-0001");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="accident-register-2026-08-30.csv"'
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("threads an explicit window and recordableOnly=0", async () => {
    const res = await GET(
      request("?from=2025-01-01&to=2025-12-31&recordableOnly=0")
    );
    expect(res.status).toBe(200);
    expect(registerRows).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      {
        from: new Date("2025-01-01T00:00:00.000Z"),
        to: new Date("2025-12-31T00:00:00.000Z"),
      },
      false
    );
  });

  it("400s a malformed/reversed window before tenant work", async () => {
    expect((await GET(request("?from=2026-02-30"))).status).toBe(400);
    expect((await GET(request("?from=2026-02-02&to=2026-01-01"))).status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("refuses a non-export role before tenant work", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    expect((await GET(request())).status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });
});
