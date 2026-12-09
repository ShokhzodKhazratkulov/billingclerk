import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * GET/PUT /api/agent-config (Stage 4) — the Settings AR Collections Agent
 * card's read/write endpoint. Mirrors delivery-prefs/route.test.ts's shape:
 * requireRole mocked to a fixed session (guard ordering isn't under test),
 * getArAgentConfig/setArAgentConfig are spies so we assert the thin route
 * dispatches correctly and the zod schema 400s garbage BEFORE either is
 * called.
 */
const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({}) }));

const DEFAULT_CONFIG = {
  enabled: true,
  autonomy: "draft-only" as const,
  maxAutoSendsPerDay: 10,
  maxPerBrokerPerDay: 1,
};

vi.mock("@/lib/ar-agent/config", () => ({
  getArAgentConfig: vi.fn(async () => DEFAULT_CONFIG),
  setArAgentConfig: vi.fn(async (_orgId: string, patch: Record<string, unknown>) => ({ ...DEFAULT_CONFIG, ...patch })),
}));

import { NextRequest, NextResponse } from "next/server";
import { GET, PUT } from "./route";
import { requireRole } from "@/lib/require-role";
import { logAction } from "@/lib/audit";
import { getArAgentConfig, setArAgentConfig } from "@/lib/ar-agent/config";

const mockRequireRole = requireRole as unknown as ReturnType<typeof vi.fn>;
const mockGetConfig = getArAgentConfig as unknown as ReturnType<typeof vi.fn>;
const mockSetConfig = setArAgentConfig as unknown as ReturnType<typeof vi.fn>;
const mockLogAction = logAction as unknown as ReturnType<typeof vi.fn>;

function put(body: unknown) {
  return new NextRequest("http://x/api/agent-config", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireRole.mockImplementation(async () => session);
  mockGetConfig.mockResolvedValue(DEFAULT_CONFIG);
  mockSetConfig.mockImplementation(async (_orgId: string, patch: Record<string, unknown>) => ({
    ...DEFAULT_CONFIG,
    ...patch,
  }));
});

describe("GET /api/agent-config", () => {
  it("returns the org's config", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual(DEFAULT_CONFIG);
    expect(mockGetConfig).toHaveBeenCalledWith("org1");
  });

  it("403s when requireRole denies (a dispatcher/accountant may not read policy)", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockGetConfig).not.toHaveBeenCalled();
  });
});

describe("PUT /api/agent-config", () => {
  it("merges a partial patch through setArAgentConfig and returns the normalized result", async () => {
    const res = await PUT(put({ enabled: false }));
    expect(res.status).toBe(200);
    expect(mockSetConfig).toHaveBeenCalledWith("org1", { enabled: false });
    const body = await res.json();
    expect(body.enabled).toBe(false);
  });

  it("accepts every field in one PUT", async () => {
    const patch = {
      enabled: true,
      autonomy: "draft-only",
      maxAutoSendsPerDay: 25,
      maxPerBrokerPerDay: 3,
    };
    const res = await PUT(put(patch));
    expect(res.status).toBe(200);
    expect(mockSetConfig).toHaveBeenCalledWith("org1", patch);
  });

  /**
   * The autonomy ceiling close: signed `na-policy-v1` Decision 3 fixes
   * autonomy at draft-only and plan §4.4 gates any expansion. Both retired
   * tiers are refused at the edge, BEFORE the config writer is reached, and
   * the message names the policy so an operator is not left guessing.
   */
  it.each(["auto-level-1", "full-auto"])(
    "400s on autonomy=%s, citing the §4.4 gate, before calling setArAgentConfig",
    async (autonomy) => {
      const res = await PUT(put({ autonomy }));
      expect(res.status).toBe(400);
      expect(mockSetConfig).not.toHaveBeenCalled();
      const body = await res.json();
      expect(JSON.stringify(body.issues)).toMatch(/na-policy-v1/);
    }
  );

  it("audits the write with the after-state", async () => {
    await PUT(put({ enabled: false }));
    expect(mockLogAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ action: "ar_agent.config_updated", entityType: "Organization", entityId: "org1" }),
      expect.anything()
    );
  });

  it("400s on an unknown autonomy value BEFORE calling setArAgentConfig", async () => {
    const res = await PUT(put({ autonomy: "yolo-mode" }));
    expect(res.status).toBe(400);
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("400s on a negative cap", async () => {
    const res = await PUT(put({ maxAutoSendsPerDay: -1 }));
    expect(res.status).toBe(400);
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("400s on a non-integer cap", async () => {
    const res = await PUT(put({ maxPerBrokerPerDay: 1.5 }));
    expect(res.status).toBe(400);
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("400s on a non-boolean enabled", async () => {
    const res = await PUT(put({ enabled: "yes" }));
    expect(res.status).toBe(400);
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("an empty body is a valid no-op patch (every field optional)", async () => {
    const res = await PUT(put({}));
    expect(res.status).toBe(200);
    expect(mockSetConfig).toHaveBeenCalledWith("org1", {});
  });

  it("403s when requireRole denies", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const res = await PUT(put({ enabled: false }));
    expect(res.status).toBe(403);
    expect(mockSetConfig).not.toHaveBeenCalled();
  });
});
