import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireRole: vi.fn() }));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST } from "./route";

const actor = {
  orgId: "org1",
  userId: "u1",
  email: "admin@example.com",
  role: "admin",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
});

describe("POST /api/recon-agent/evidence", () => {
  it("retires source-less paste intake and directs authenticated callers to Gmail", async () => {
    const pasted = "SECRET REMITTANCE BODY ref 123 amount $4,500";
    const request = new NextRequest("http://x/api/recon-agent/evidence", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "vitest-agent",
        "x-forwarded-for": "203.0.113.7",
      },
      body: JSON.stringify({ text: pasted }),
    });

    const response = await POST(request);
    const body = await response.json();
    expect(response.status).toBe(410);
    expect(body).toEqual({
      error:
        "Manual payment paste is retired. Connect Gmail so every payment finding links to its source email.",
      code: "GMAIL_API_REQUIRED",
    });
    expect(JSON.stringify(body)).not.toContain(pasted);
  });
});
