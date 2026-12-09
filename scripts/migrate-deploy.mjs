// Build-time prod migration + payer-alias seed runner. The runtime DATABASE_URL
// is the rls_app role (NOBYPASSRLS — cannot run DDL), so `prisma migrate deploy`
// needs its own owner-role connection: MIGRATE_DATABASE_URL (unpooled/direct
// endpoint). The payer-alias seed deliberately switches back to DATABASE_URL so
// its reads/writes prove the same RLS-governed path production serves.
//
// Behavior:
//   - MIGRATE_DATABASE_URL set   → run `prisma migrate deploy` against it and
//     FAIL THE BUILD on error (deploying code whose Prisma client expects
//     columns the schema lacks breaks prod — the Phase S incident, 2026-07-02:
//     merged schema change never reached Neon; Driver.address in the generated
//     client 500'd every driver query until rollback).
//   - VERCEL_ENV=production      → after migration, dry-run then write the
//     idempotent payer-alias seed. Either failure FAILS THE BUILD before Vercel
//     promotes it. This makes F3's required migrate → seed → promote order an
//     executable gate instead of a human runbook.
//   - unset (local dev, CI — both migrate explicitly) → no-op, say so.
//
// Secret hygiene: the URL is passed via env to the child only; never printed.
import { spawnSync } from "node:child_process";

const url = process.env.MIGRATE_DATABASE_URL;
if (!url) {
  if (process.env.VERCEL_ENV === "production") {
    console.error(
      "[migrate-deploy] FAILED — MIGRATE_DATABASE_URL is required for a production build."
    );
    process.exit(1);
  }
  console.log("[migrate-deploy] MIGRATE_DATABASE_URL not set — skipping (local/CI path).");
  process.exit(0);
}

console.log("[migrate-deploy] applying pending migrations via MIGRATE_DATABASE_URL…");
const r = spawnSync("npx", ["prisma", "migrate", "deploy"], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: url },
});
if (r.status !== 0) {
  console.error("[migrate-deploy] FAILED — refusing to build code against an unmigrated schema.");
  process.exit(r.status ?? 1);
}
console.log("[migrate-deploy] schema up to date.");

if (process.env.VERCEL_ENV !== "production") {
  console.log("[migrate-deploy] payer-alias seed skipped (not a production build).");
  process.exit(0);
}

if (!process.env.DATABASE_URL) {
  console.error(
    "[migrate-deploy] FAILED — production payer-alias seed requires the RLS-governed DATABASE_URL."
  );
  process.exit(1);
}

function runSeed(args, phase) {
  console.log(`[migrate-deploy] payer-alias seed ${phase}…`);
  const seed = spawnSync("npm", ["run", "seed:payer-aliases", ...args], {
    stdio: "inherit",
    env: process.env,
  });
  if (seed.status !== 0) {
    console.error(
      `[migrate-deploy] FAILED — payer-alias seed ${phase} did not complete; refusing promotion.`
    );
    process.exit(seed.status ?? 1);
  }
}

runSeed([], "dry run");
runSeed(["--", "--write"], "write");
console.log("[migrate-deploy] payer aliases seeded; production build may continue.");
