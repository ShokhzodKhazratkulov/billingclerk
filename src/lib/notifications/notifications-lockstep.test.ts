import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripSqlComments } from "../sql-comment-strip";
import { EMAIL_STATUSES, LEAD_DAY_OPTIONS, NOTIFICATION_CHANNELS, NOTIFICATION_KINDS } from "./vocabulary";

const DIR = join(process.cwd(), "prisma/migrations");
function body(name: string): string {
  let found: string | null = null;
  for (const f of readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    let sql: string;
    try { sql = readFileSync(join(DIR, f, "migration.sql"), "utf8"); } catch { continue; }
    if (new RegExp(`CONSTRAINT\\s+"${name}"[\\s\\S]{0,40}?CHECK`).test(sql)) found = sql;
  }
  if (!found) throw new Error(`No migration defines ${name}`);
  const s = stripSqlComments(found);
  let start = s.lastIndexOf(`ADD CONSTRAINT "${name}"`);
  if (start === -1) start = s.lastIndexOf(`CONSTRAINT "${name}"`);
  return s.slice(start, s.indexOf(";", start));
}
const inSet = (name: string) => Array.from(/\bIN\s*\(([^)]*)\)/.exec(body(name))![1].matchAll(/'([^']*)'/g)).map((m) => m[1]);
const inNums = (name: string) => Array.from(/\bIN\s*\(([^)]*)\)/.exec(body(name))![1].matchAll(/\d+/g)).map((m) => Number(m[0]));

describe("notification vocabulary — LOCKSTEP with the DB CHECKs", () => {
  it("kinds (both tables), channels, lead-day options, email statuses", () => {
    expect(new Set(inSet("NotificationRule_kind_check"))).toEqual(new Set(NOTIFICATION_KINDS));
    expect(new Set(inSet("NotificationDelivery_kind_check"))).toEqual(new Set(NOTIFICATION_KINDS));
    expect(new Set(inSet("NotificationRule_channel_check"))).toEqual(new Set(NOTIFICATION_CHANNELS));
    expect(new Set(inNums("NotificationRule_leadDays_check"))).toEqual(new Set(LEAD_DAY_OPTIONS));
    expect(new Set(inSet("NotificationDelivery_emailStatus_check"))).toEqual(new Set(EMAIL_STATUSES));
  });
});
