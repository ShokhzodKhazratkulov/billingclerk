import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * Audit #3 — the POST /api/settings write gate. Two independent guards:
 *  (1) active and retired provider secrets are env-only → 403, no setAppConfig;
 *  (2) platform-global keys require a platform admin → 403 for a
 *      non-allowlisted admin, and setAppConfig gets the SERVER-derived isSecret
 *      (never the client's) for an allowlisted admin.
 * requireRole is mocked to return a fixed OrgSession (mirrors A2: the real
 * session needs a DB/cookie; the route logic under test is the guard ordering).
 */
const session = { orgId: "org_default", role: "admin", email: "admin@tenant.com", userId: "u1" };

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    setAppConfig: vi.fn(async () => ({})),
    getAppConfig: vi.fn(async () => null),
    getAllConfigs: vi.fn(async () => []),
  };
});
vi.mock("@/lib/platform-admin", () => ({ isPlatformAdmin: vi.fn(() => false) }));
vi.mock("@/lib/audit", () => ({ logAction: vi.fn(async () => {}) }));
vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn({})) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/db", () => ({ default: { appConfig: { findUnique: vi.fn() } } }));

import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { setAppConfig } from "@/lib/config";
import { isPlatformAdmin } from "@/lib/platform-admin";

const setCfg = setAppConfig as unknown as ReturnType<typeof vi.fn>;
const isAdmin = isPlatformAdmin as unknown as ReturnType<typeof vi.fn>;

function post(body: unknown) {
  return new NextRequest("http://x/api/settings", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/settings", () => {
  it.each([
    "BEDROCK_REGION",
    "BEDROCK_ACCESS_KEY_ID",
    "BEDROCK_SECRET_ACCESS_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
  ])(
    "env-only key %s → 403 and never calls setAppConfig",
    async (key) => {
      isAdmin.mockReturnValue(true); // even a platform admin can't write env-only keys
      const res = await POST(post({ key, value: "attacker" }));
      expect(res.status).toBe(403);
      expect(setCfg).not.toHaveBeenCalled();
    }
  );

  it("a platform-global key by a non-platform-admin → 403, no write", async () => {
    isAdmin.mockReturnValue(false);
    const res = await POST(post({ key: "EXAMPLE_PLATFORM_CONFIG", value: "enabled" }));
    expect(res.status).toBe(403);
    expect(setCfg).not.toHaveBeenCalled();
  });

  it("a platform-global key by a platform admin uses the server-derived secret flag", async () => {
    isAdmin.mockReturnValue(true);
    const res = await POST(post({
      key: "EXAMPLE_PLATFORM_CONFIG",
      value: "enabled",
      isSecret: false,
    }));
    expect(res.status).toBe(200);
    expect(setCfg).toHaveBeenCalledWith("EXAMPLE_PLATFORM_CONFIG", "enabled", true);
  });

  it("MODEL_TIER is retired and cannot be recreated", async () => {
    isAdmin.mockReturnValue(true);
    const res = await POST(post({ key: "MODEL_TIER", value: "Haiku" }));
    expect(res.status).toBe(410);
    expect(setCfg).not.toHaveBeenCalled();
  });
});

describe("GET /api/settings", () => {
  it.each([
    "BEDROCK_REGION",
    "BEDROCK_ACCESS_KEY_ID",
    "BEDROCK_SECRET_ACCESS_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
  ])(
    "reports only isSet for %s and never returns the credential value",
    async (key) => {
      const previous = process.env[key];
      process.env[key] = "must-not-leak";
      try {
        const res = await GET(new NextRequest(`http://x/api/settings?key=${key}`));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ key, isSecret: true, isSet: true });
      } finally {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    }
  );
});
