import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireOrgSession, listExpiringDocuments, captureError } = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "readonly",
    email: "viewer@example.com",
    userId: "user_1",
  };
  return {
    session,
    requireOrgSession: vi.fn(async () => session),
    listExpiringDocuments: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/compliance-expiring", () => ({ listExpiringDocuments }));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

function request(query = "") {
  return new NextRequest(`http://local/api/compliance/expiring${query}`);
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    subjectType: "Driver",
    subjectId: "drv_a",
    subjectName: "Alpha",
    category: "MedicalCard",
    docClass: "Document",
    docId: "doc_1",
    versionId: "v_1",
    expirationDate: "2026-07-14",
    daysLeft: 0,
    hasFile: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue(session);
  listExpiringDocuments.mockResolvedValue({ rows: [], truncated: false });
});

describe("GET /api/compliance/expiring", () => {
  it("forwards the parsed query to listExpiringDocuments and returns its result verbatim", async () => {
    const result = { rows: [row(), row({ subjectType: "Org", subjectId: "", subjectName: "Company" })], truncated: false };
    listExpiringDocuments.mockResolvedValue(result);

    const response = await GET(request("?days=60&includeInactive=1"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual(result);
    expect(listExpiringDocuments).toHaveBeenCalledWith("org_1", { days: 60, includeInactive: true, scope: "window" });
  });

  it.each(["?days=0", "?days=366", "?days=abc", "?includeInactive=yes"])(
    "rejects invalid query %s before touching tenant data",
    async (query) => {
      const response = await GET(request(query));
      expect(response.status).toBe(400);
      expect(listExpiringDocuments).not.toHaveBeenCalled();
    }
  );

  it("returns an auth denial without querying", async () => {
    requireOrgSession.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as never
    );
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(listExpiringDocuments).not.toHaveBeenCalled();
  });

  it("defaults days to 30 and includeInactive to false when omitted", async () => {
    await GET(request());
    expect(listExpiringDocuments).toHaveBeenCalledWith("org_1", { days: 30, includeInactive: false, scope: "window" });
  });

  it("forwards scope=due — the badge/dashboard's server-resolved mode (spec §4.5)", async () => {
    await GET(request("?scope=due"));
    expect(listExpiringDocuments).toHaveBeenCalledWith("org_1", { days: 30, includeInactive: false, scope: "due" });
  });

  it("rejects an unknown scope value", async () => {
    const response = await GET(request("?scope=bogus"));
    expect(response.status).toBe(400);
    expect(listExpiringDocuments).not.toHaveBeenCalled();
  });

  it("a client-supplied &leadDays=999 changes nothing — the param does not exist on the schema and is silently dropped, never reaching the reader (C-2)", async () => {
    const response = await GET(request("?scope=due&leadDays=999"));
    expect(response.status).toBe(200);
    expect(listExpiringDocuments).toHaveBeenCalledWith("org_1", { days: 30, includeInactive: false, scope: "due" });
  });

  it("reports truncated=true when the reader hit its cap", async () => {
    listExpiringDocuments.mockResolvedValue({
      rows: Array.from({ length: 5 }, (_, i) => row({ docId: `doc_${i}` })),
      truncated: true,
    });
    const response = await GET(request());
    const body = await response.json();
    expect(body.truncated).toBe(true);
  });

  it("500s and captures the error when the reader throws", async () => {
    listExpiringDocuments.mockRejectedValue(new Error("db exploded"));
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "api.compliance.expiring.GET" })
    );
  });
});
