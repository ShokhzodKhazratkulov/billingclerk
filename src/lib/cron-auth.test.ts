import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isCronJobRequestAuthorized } from "./cron-auth";

const savedJobKey = process.env.CRON_JOB_KEY;
const savedLegacySecret = process.env.CRON_SECRET;

function request(authorization?: string, query = ""): Request {
  return new Request(`https://billing-clerk.vercel.app/api/cron/example${query}`, {
    headers: authorization ? { authorization } : undefined,
  });
}

function cronRouteFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return cronRouteFiles(path);
    return entry.name === "route.ts" ? [path] : [];
  });
}

beforeEach(() => {
  process.env.CRON_JOB_KEY = "cron-job-org-secret";
  process.env.CRON_SECRET = "retired-vercel-secret";
});

afterAll(() => {
  if (savedJobKey === undefined) delete process.env.CRON_JOB_KEY;
  else process.env.CRON_JOB_KEY = savedJobKey;
  if (savedLegacySecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedLegacySecret;
});

describe("isCronJobRequestAuthorized", () => {
  it("accepts the cron-job.org bearer key", () => {
    expect(
      isCronJobRequestAuthorized(request("Bearer cron-job-org-secret"))
    ).toBe(true);
  });

  it.each([
    ["missing header", undefined, ""],
    ["wrong bearer", "Bearer wrong", ""],
    ["retired CRON_SECRET", "Bearer retired-vercel-secret", ""],
    ["query credential", undefined, "?cron_secret=cron-job-org-secret"],
  ])("rejects %s", (_case, authorization, query) => {
    expect(isCronJobRequestAuthorized(request(authorization, query))).toBe(false);
  });

  it("fails closed when CRON_JOB_KEY is absent", () => {
    delete process.env.CRON_JOB_KEY;
    expect(
      isCronJobRequestAuthorized(request("Bearer cron-job-org-secret"))
    ).toBe(false);
  });

  it("is the only authentication boundary used by every cron route", () => {
    const routes = cronRouteFiles(
      resolve(process.cwd(), "src/app/api/cron")
    );
    expect(routes.length).toBeGreaterThan(0);

    for (const path of routes) {
      const source = readFileSync(path, "utf8");
      expect(source, path).toContain("isCronJobRequestAuthorized(request)");
      expect(source, path).not.toContain("process.env.CRON_JOB_KEY");
      expect(source, path).not.toMatch(/CRON_SECRET|cron_secret/u);
    }
  });
});
