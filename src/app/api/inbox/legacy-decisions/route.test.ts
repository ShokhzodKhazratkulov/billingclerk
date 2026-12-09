/**
 * GET /api/inbox/legacy-decisions — route tests.
 * Seams: requireRole (role guard), getLegacyDecisionsForEntity (the read).
 * Asserts: role gate forwards a 403 unchanged and never reads; validation 400s
 * on a missing/empty entityType or entityId; the happy path passes the
 * resolved orgId + parsed query straight through and returns the envelope
 * verbatim (C-2: this route is thin — the merge/sort logic lives in the reader
 * and is exercised by `archive-reader.db.test.ts`, not here).
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const session = { orgId: "org_test", role: "accountant", email: "a@t.com", userId: "u1" };
const requireRole = vi.fn(async () => session as unknown);
vi.mock("@/lib/require-role", () => ({ requireRole: (...a: unknown[]) => requireRole(...(a as [])) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const getLegacyDecisionsForEntity = vi.fn();
vi.mock("@/lib/inbox/archive-reader", () => ({
  getLegacyDecisionsForEntity: (...a: unknown[]) => getLegacyDecisionsForEntity(...a),
}));

import { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { GET } from "./route";

function get(qs = "") {
  return new NextRequest(`http://x/api/inbox/legacy-decisions${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session as unknown);
  getLegacyDecisionsForEntity.mockResolvedValue([]);
});

describe("role guard", () => {
  it("forwards the requireRole NextResponse (403) unchanged, and never reads", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as unknown);
    const res = await GET(get("?entityType=Financials&entityId=fin_1"));
    expect(res.status).toBe(403);
    expect(getLegacyDecisionsForEntity).not.toHaveBeenCalled();
  });

  it("gates on INBOX_VIEW_ROLES via requireRole (call-args asserted)", async () => {
    await GET(get("?entityType=Financials&entityId=fin_1"));
    expect(requireRole).toHaveBeenCalledWith(["owner", "admin", "dispatcher", "accountant"]);
  });
});

describe("validation", () => {
  it("400s when entityType is missing", async () => {
    const res = await GET(get("?entityId=fin_1"));
    expect(res.status).toBe(400);
    expect(getLegacyDecisionsForEntity).not.toHaveBeenCalled();
  });

  it("400s when entityId is missing", async () => {
    const res = await GET(get("?entityType=Financials"));
    expect(res.status).toBe(400);
    expect(getLegacyDecisionsForEntity).not.toHaveBeenCalled();
  });

  it("400s on an unknown query param (strict schema)", async () => {
    const res = await GET(get("?entityType=Financials&entityId=fin_1&extra=1"));
    expect(res.status).toBe(400);
    expect(getLegacyDecisionsForEntity).not.toHaveBeenCalled();
  });
});

describe("happy path", () => {
  it("passes the resolved orgId and parsed entityType/entityId to the reader", async () => {
    const res = await GET(get("?entityType=Financials&entityId=fin_1"));
    expect(res.status).toBe(200);
    expect(getLegacyDecisionsForEntity).toHaveBeenCalledWith("org_test", {
      entityType: "Financials",
      entityId: "fin_1",
    });
  });

  it("wraps the reader's rows in the { entityType, entityId, decisions } envelope", async () => {
    const rows = [
      {
        id: "d1",
        source: "agent-action",
        actionType: "send-dunning-email",
        status: "Approved",
        decidedBy: "user_1",
        decidedAt: "2026-01-01T00:00:00.000Z",
        outcome: null,
        payloadHighlight: "hi",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    getLegacyDecisionsForEntity.mockResolvedValue(rows);
    const res = await GET(get("?entityType=Financials&entityId=fin_1"));
    const body = await res.json();
    expect(body).toEqual({ entityType: "Financials", entityId: "fin_1", decisions: rows });
  });

  it("500s and captures the error when the reader throws", async () => {
    getLegacyDecisionsForEntity.mockRejectedValue(new Error("boom"));
    const res = await GET(get("?entityType=Financials&entityId=fin_1"));
    expect(res.status).toBe(500);
  });
});
