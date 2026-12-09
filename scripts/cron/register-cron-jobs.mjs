#!/usr/bin/env node
/**
 * Register Haulspan's cron routes at cron-job.org — the SOLE scheduler
 * (D-2026-0901-2: no Vercel Cron; every route accepts only
 * `Authorization: Bearer CRON_JOB_KEY`).
 *
 * Idempotent by URL: a route that already has a job is REPORTED, never
 * rewritten (an operator may have tuned it); a missing one is created with
 * the schedule declared in src/lib/cron-monitor.ts (tests/cron-jobs-lockstep
 * .test.ts keeps the table below in step with that file). `--dry-run` prints
 * every payload and sends nothing; `--update` also patches an existing job's
 * schedule/headers to the declared values.
 *
 *   CRON_JOB_ORG_API_KEY=… CRON_JOB_KEY=… APP_URL=https://haulspan.app \
 *     node scripts/cron/register-cron-jobs.mjs [--dry-run] [--update]
 *
 * Responses are never stored at cron-job.org (`saveResponses: false`):
 * D-2026-0901-2 recorded their history as an external data sink.
 * API: https://docs.cron-job.org/rest-api.html (v1; bearer API key).
 */
const API = "https://api.cron-job.org";

/** route key → crontab (UTC). null = no declared cadence: register by hand
 *  and declare it in cron-monitor.ts first (never guessed here). */
export const CRON_JOBS = Object.freeze({
  billing: "0 8 * * *",
  retention: "0 4 * * *",
  "storage-intents": "*/15 * * * *",
  "gmail-watch-renewal": "0 5 * * *",
  "sync-qbo": "0 6 * * *",
  notifications: "30 8 * * *",
  "inbox-signals": "30 7 * * *",
  tick: "*/10 * * * *",
  // Header comment on the route: "~every minute".
  "process-jobs": "* * * * *",
  "recon-agent": null,
  "verify-agent": null,
});

function field(spec, max, min = 0) {
  if (spec === "*") return [-1];
  const step = /^\*\/(\d+)$/.exec(spec);
  if (step) {
    const n = Number(step[1]);
    const out = [];
    for (let v = min; v <= max; v += n) out.push(v);
    return out;
  }
  return spec.split(",").map((v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`bad crontab field ${spec}`);
    return n;
  });
}

/** 5-field crontab → cron-job.org schedule object (-1 = every). */
export function crontabToSchedule(crontab) {
  const parts = crontab.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`crontab must have 5 fields: ${crontab}`);
  const [m, h, dom, mon, dow] = parts;
  return {
    timezone: "UTC",
    expiresAt: 0,
    minutes: field(m, 59),
    hours: field(h, 23),
    mdays: field(dom, 31, 1),
    months: field(mon, 12, 1),
    wdays: field(dow, 6),
  };
}

export function jobPayload(key, crontab, appUrl, cronJobKey) {
  return {
    job: {
      url: `${appUrl.replace(/\/$/, "")}/api/cron/${key}`,
      title: `haulspan:${key}`,
      enabled: true,
      saveResponses: false,
      requestMethod: 0, // GET
      redirectSuccess: false,
      schedule: crontabToSchedule(crontab),
      extendedData: { headers: { Authorization: `Bearer ${cronJobKey}` }, body: "" },
    },
  };
}

async function api(apiKey, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const update = process.argv.includes("--update");
  const apiKey = process.env.CRON_JOB_ORG_API_KEY;
  const cronJobKey = process.env.CRON_JOB_KEY;
  const appUrl = process.env.APP_URL;
  if (!appUrl || !cronJobKey || (!dryRun && !apiKey)) {
    console.error("Need APP_URL, CRON_JOB_KEY and (unless --dry-run) CRON_JOB_ORG_API_KEY in the environment.");
    process.exit(2);
  }
  const existing = dryRun && !apiKey ? [] : (await api(apiKey, "GET", "/jobs")).jobs ?? [];
  const byUrl = new Map(existing.map((j) => [j.url, j]));
  let created = 0;
  for (const [key, crontab] of Object.entries(CRON_JOBS)) {
    const url = `${appUrl.replace(/\/$/, "")}/api/cron/${key}`;
    if (crontab === null) {
      console.log(`SKIP    ${key}: no declared schedule (declare it in src/lib/cron-monitor.ts, then re-run)${byUrl.has(url) ? " — a job exists" : ""}`);
      continue;
    }
    const payload = jobPayload(key, crontab, appUrl, cronJobKey);
    const current = byUrl.get(url);
    if (current && !update) {
      console.log(`EXISTS  ${key}: job ${current.jobId} (${current.enabled ? "enabled" : "DISABLED"}) — declared ${crontab}; left untouched (use --update to align)`);
      continue;
    }
    const redacted = JSON.stringify(payload).replace(cronJobKey, "<CRON_JOB_KEY>");
    if (dryRun) { console.log(`${current ? "PATCH  " : "CREATE "} ${key}: ${redacted}`); continue; }
    if (current) {
      await api(apiKey, "PATCH", `/jobs/${current.jobId}`, payload);
      console.log(`UPDATED ${key}: job ${current.jobId} ← ${crontab}`);
    } else {
      const res = await api(apiKey, "PUT", "/jobs", payload);
      created += 1;
      console.log(`CREATED ${key}: job ${res?.jobId ?? "?"} ← ${crontab}`);
    }
  }
  console.log(`done — ${created} created, ${existing.length} pre-existing job${existing.length === 1 ? "" : "s"} seen`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
