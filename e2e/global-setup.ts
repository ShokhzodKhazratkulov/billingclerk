/**
 * Playwright global setup.
 *
 * Runs ONCE before the suite. It:
 *   1. Enforces the safety gate (assertE2EAllowed) — no DB writes happen unless
 *      E2E_TEST_MODE=1, NODE_ENV!=production, and DATABASE_URL is a test DB.
 *   2. Seeds one shared tenant + a signed session cookie.
 *   3. Writes a Playwright storageState file so every test starts already
 *      authenticated, without re-seeding per test (fast). Individual specs that
 *      need an isolated tenant can still call the fixture in e2e/fixtures.ts.
 *
 * The storageState file holds a real, signed session cookie. Treat it like a
 * credential: it is written under e2e/.auth/ which should be gitignored. We
 * never print the cookie value to the console.
 */
import { chromium, type FullConfig } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { assertE2EAllowed } from "./env-guard";
import { seedSession } from "./seed";

export const STORAGE_STATE = "e2e/.auth/user.json";

async function globalSetup(config: FullConfig) {
  assertE2EAllowed();

  const baseURL = config.projects[0]?.use?.baseURL ?? "http://localhost:3000";
  const secret = process.env.BETTER_AUTH_SECRET as string;

  // Prisma 7 requires a driver adapter — bare `new PrismaClient()` throws. Match
  // the app's construction (src/lib/db.ts): pg.Pool + PrismaPg adapter.
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const seeded = await seedSession(prisma, secret, { role: "owner", withSampleData: true });

    // Attach the signed cookie to a fresh context and persist storageState. We
    // set the cookie directly (not via a login UI) because Google OAuth can't be
    // driven headlessly — this is the whole reason for the seed/sign approach.
    const browser = await chromium.launch();
    const context = await browser.newContext();
    const { hostname } = new URL(baseURL);
    await context.addCookies([
      {
        name: seeded.cookieName,
        value: seeded.cookieValue,
        domain: hostname, // "localhost"
        path: "/",
        httpOnly: true,
        secure: false, // http://localhost
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
      },
    ]);

    mkdirSync(dirname(STORAGE_STATE), { recursive: true });
    await context.storageState({ path: STORAGE_STATE });
    await browser.close();

    // Stash the seeded orgId for any spec that wants it (avoid logging the cookie).
    process.env.E2E_SEEDED_ORG_ID = seeded.orgId;
    console.log(`[e2e] seeded tenant org=${seeded.orgId} (storageState → ${STORAGE_STATE})`);
  } finally {
    await prisma.$disconnect();
  }
}

export default globalSetup;
