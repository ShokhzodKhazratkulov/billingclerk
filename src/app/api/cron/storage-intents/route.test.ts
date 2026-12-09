import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const { sweepStorageWriteIntents, monitorCron, captureError } = vi.hoisted(() => ({
  sweepStorageWriteIntents: vi.fn(),
  monitorCron: vi.fn(async (_slug: string, execute: () => Promise<{ result: unknown }>) =>
    (await execute()).result
  ),
  captureError: vi.fn(),
}));

vi.mock("@/lib/storage-intent-sweep", () => ({ sweepStorageWriteIntents }));
vi.mock("@/lib/cron-monitor", () => ({ monitorCron }));
vi.mock("@/lib/observe", () => ({ captureError }));

import { NextRequest } from "next/server";
import {
  GET,
  maxDuration,
} from "./route";
import { STORAGE_INTENT_ROUTE_WORK_BUDGET_MS } from "./work-budget";

const savedJobKey = process.env.CRON_JOB_KEY;
const savedCronSecret = process.env.CRON_SECRET;
const sweep = {
  orgsExamined: 1,
  summary: {
    scanned: 2,
    cleaned: 1,
    receipted: 1,
    failed: 0,
    deadlineReached: false,
  },
  perOrg: [{ orgId: "org-private", storageIntents: {} }],
};

function request(authorization?: string, query = ""): NextRequest {
  return new NextRequest(`https://billingclerk.com/api/cron/storage-intents${query}`, {
    headers: authorization ? { authorization } : undefined,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_JOB_KEY = "cron-job-org-secret";
  process.env.CRON_SECRET = "vercel-cron-secret";
  sweepStorageWriteIntents.mockResolvedValue(sweep);
  monitorCron.mockImplementation(
    async (_slug: string, execute: () => Promise<{ result: unknown }>) =>
      (await execute()).result
  );
});

afterAll(() => {
  if (savedJobKey === undefined) delete process.env.CRON_JOB_KEY;
  else process.env.CRON_JOB_KEY = savedJobKey;
  if (savedCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedCronSecret;
});

describe("GET /api/cron/storage-intents", () => {
  it("accepts only the cron-job.org Bearer secret", async () => {
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect((await GET(request("Bearer vercel-cron-secret"))).status).toBe(401);
    expect((await GET(request(undefined, "?cron_secret=cron-job-org-secret"))).status).toBe(401);
    expect(sweepStorageWriteIntents).not.toHaveBeenCalled();

    const response = await GET(request("Bearer cron-job-org-secret"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      ok: true,
      orgsExamined: 1,
      scanned: 2,
      cleaned: 1,
      receipted: 1,
      failed: 0,
      deadlineReached: false,
    });
    expect(JSON.stringify(body)).not.toContain("org-private");
    expect(body).not.toHaveProperty("perOrg");
    expect(body).not.toHaveProperty("orgId");
    expect(monitorCron).toHaveBeenCalledWith(
      "storage-intents",
      expect.any(Function)
    );
    expect(sweepStorageWriteIntents).toHaveBeenCalledWith(
      expect.any(Date),
      { deadlineAt: expect.any(Number) }
    );
  });

  it("fails closed when CRON_JOB_KEY is absent", async () => {
    delete process.env.CRON_JOB_KEY;
    expect((await GET(request("Bearer vercel-cron-secret"))).status).toBe(401);
    expect(sweepStorageWriteIntents).not.toHaveBeenCalled();
  });

  it("captures a whole-sweep failure and returns 500", async () => {
    sweepStorageWriteIntents.mockRejectedValue(new Error("enumeration failed"));

    const response = await GET(request("Bearer cron-job-org-secret"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "storage intent sweep failed" });
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      { scope: "cron.storage-intents" }
    );
  });

  it.each([
    ["deadline-truncated", { deadlineReached: true }],
    ["tenant-failed", { failed: 1 }],
  ])("reports a %s run as aggregate-only HTTP failure", async (_case, summaryPatch) => {
    sweepStorageWriteIntents.mockResolvedValue({
      ...sweep,
      summary: { ...sweep.summary, ...summaryPatch },
    });
    let markedFailed: boolean | undefined;
    monitorCron.mockImplementationOnce(
      async (_slug: string, execute: () => Promise<{
        result: unknown;
        failed?: boolean;
      }>) => {
        const execution = await execute();
        markedFailed = execution.failed;
        return execution.result;
      }
    );

    const response = await GET(request("Bearer cron-job-org-secret"));
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body).toMatchObject({ ok: false, ...summaryPatch });
    expect(markedFailed).toBe(true);
  });

  it("finishes application work inside cron-job.org's default 30-second window", () => {
    expect(maxDuration).toBe(30);
    expect(STORAGE_INTENT_ROUTE_WORK_BUDGET_MS).toBeLessThan(30_000);
  });

  it("registers no Vercel-managed cron", () => {
    const jsonPath = resolve(process.cwd(), "vercel.json");
    if (existsSync(jsonPath)) {
      const config = JSON.parse(readFileSync(jsonPath, "utf8")) as {
        crons?: unknown[];
      };
      expect(config.crons ?? []).toHaveLength(0);
    }

    const tsPath = resolve(process.cwd(), "vercel.ts");
    if (existsSync(tsPath)) {
      expect(readFileSync(tsPath, "utf8")).not.toMatch(/\bcrons\s*:/u);
    }
  });
});
