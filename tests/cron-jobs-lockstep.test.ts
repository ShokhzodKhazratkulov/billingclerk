import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CRON_JOBS, crontabToSchedule, jobPayload } from "../scripts/cron/register-cron-jobs.mjs";

/** The registrar's schedule table must equal src/lib/cron-monitor.ts's declared
 *  cadences (parsed from source: the module is server-only and imports Sentry),
 *  and every cron route must appear in the table so a new route cannot be
 *  forgotten at the scheduler. */
const root = resolve(import.meta.dirname, "..");
const monitorSource = readFileSync(resolve(root, "src/lib/cron-monitor.ts"), "utf8");
const declared = Object.fromEntries(
  [...monitorSource.matchAll(/^\s+"?([a-z-]+)"?:\s*\{\s*\n\s*schedule:\s*\{\s*type:\s*"crontab",\s*value:\s*"([^"]+)"/gm)].map((m) => [m[1], m[2]])
);

describe("cron-job.org registrar — LOCKSTEP with cron-monitor.ts and the cron routes", () => {
  it("every declared monitor schedule is registered verbatim", () => {
    expect(Object.keys(declared).length).toBeGreaterThanOrEqual(8);
    for (const [key, crontab] of Object.entries(declared)) expect(CRON_JOBS[key as keyof typeof CRON_JOBS], key).toBe(crontab);
  });
  it("every route under src/app/api/cron has a row (declared, or null = register by hand)", () => {
    const routes = readdirSync(resolve(root, "src/app/api/cron"));
    for (const route of routes) expect(Object.hasOwn(CRON_JOBS, route), route).toBe(true);
    for (const key of Object.keys(CRON_JOBS)) expect(routes, key).toContain(key);
  });
  it("crontab → cron-job.org schedule: -1 means every; */15 expands; single values pass through", () => {
    expect(crontabToSchedule("30 8 * * *")).toEqual({ timezone: "UTC", expiresAt: 0, minutes: [30], hours: [8], mdays: [-1], months: [-1], wdays: [-1] });
    expect(crontabToSchedule("*/15 * * * *").minutes).toEqual([0, 15, 30, 45]);
    expect(crontabToSchedule("* * * * *")).toMatchObject({ minutes: [-1], hours: [-1] });
    expect(() => crontabToSchedule("60 8 * * *")).toThrow(/bad crontab/);
  });
  it("the payload is a GET with the bearer header only, responses never stored, title namespaced", () => {
    const p = jobPayload("notifications", "30 8 * * *", "https://haulspan.app/", "k3y");
    expect(p.job).toMatchObject({ url: "https://haulspan.app/api/cron/notifications", title: "haulspan:notifications", requestMethod: 0, saveResponses: false, enabled: true });
    expect(p.job.extendedData).toEqual({ headers: { Authorization: "Bearer k3y" }, body: "" });
    expect(p.job.url).not.toContain("k3y");
  });
});
