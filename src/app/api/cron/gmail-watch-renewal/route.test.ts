import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sweep: vi.fn(),
  monitor: vi.fn(),
}));

vi.mock("@/lib/gmail/watch-renewal", () => ({
  runGmailWatchRenewalSweep: mocks.sweep,
}));
vi.mock("@/lib/cron-monitor", () => ({
  monitorCron: async (
    slug: string,
    execute: () => Promise<{
      result: Response;
      summary: Record<string, unknown>;
      failed?: boolean;
    }>
  ) => {
    const result = await execute();
    mocks.monitor(slug, result.summary, result.failed);
    return result.result;
  },
}));

import { NextRequest } from "next/server";
import { GET } from "./route";

const savedSecret = process.env.CRON_SECRET;
const savedJobKey = process.env.CRON_JOB_KEY;

const request = (authorization?: string, query = "") =>
  new NextRequest(
    `https://app.test/api/cron/gmail-watch-renewal${query}`,
    { headers: authorization ? { authorization } : undefined }
  );

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.CRON_SECRET;
  delete process.env.CRON_JOB_KEY;
  mocks.sweep.mockResolvedValue({
    results: [
      {
        orgId: "org-a",
        connectionId: "conn-a",
        ok: true,
        watchExpiresAt: "2026-07-25T00:00:00.000Z",
      },
    ],
    catchUps: [
      {
        orgId: "org-a",
        connectionId: "conn-a",
        targetSource: "watch",
        status: "noop",
      },
    ],
    summary: {
      orgs: 1,
      candidates: 1,
      connections: 1,
      renewed: 1,
      failed: 0,
      catchUps: 1,
      caughtUp: 1,
    },
    failed: false,
  });
});

afterEach(() => {
  if (savedSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedSecret;
  if (savedJobKey === undefined) delete process.env.CRON_JOB_KEY;
  else process.env.CRON_JOB_KEY = savedJobKey;
});

describe("GET /api/cron/gmail-watch-renewal", () => {
  it("requires a configured secret in the Bearer header", async () => {
    process.env.CRON_SECRET = "retired-secret";
    process.env.CRON_JOB_KEY = "expected";

    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect((await GET(request("Bearer retired-secret"))).status).toBe(401);
    expect((await GET(request(undefined, "?cron_secret=expected"))).status).toBe(
      401
    );
    expect(mocks.sweep).not.toHaveBeenCalled();
  });

  it("runs the thin monitored renewal service for a matching Bearer secret", async () => {
    process.env.CRON_JOB_KEY = "job-key";

    const response = await GET(request("Bearer job-key"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      results: [{ connectionId: "conn-a", ok: true }],
      catchUps: [{ connectionId: "conn-a", status: "noop" }],
    });
    expect(mocks.sweep).toHaveBeenCalledTimes(1);
    expect(mocks.monitor).toHaveBeenCalledWith(
      "gmail-watch-renewal",
      expect.objectContaining({ renewed: 1, failed: 0 }),
      false
    );
  });
});
