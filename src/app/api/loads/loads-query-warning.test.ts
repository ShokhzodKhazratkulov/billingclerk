import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { deleteLoadsWithP6Mirrors } from "../../../../tests/helpers/p6-cleanup";

/**
 * Regression guard for PR-9 Defect A — the pg "already executing a query"
 * DeprecationWarning on /api/loads (321× in 3 days; a hard ERROR under pg@9).
 *
 * ── ROOT CAUSE (reproduced on a live docker Postgres) ────────────────────────
 * withOrg() runs the loads GET `findMany` inside ONE interactive $transaction
 * (a single pooled pg connection, required for the RLS set_config GUC). Prisma's
 * DEFAULT relation-load strategy issues each `include` (financials/driver/
 * customer) as a SEPARATE query and dispatches them CONCURRENTLY on that one
 * client → pg's PgTransaction.performIO calls client.query() while the client is
 * already executing → the deprecation warning. `relationLoadStrategy: "join"`
 * collapses the read into ONE SQL statement (LATERAL joins) → nothing dispatched
 * concurrently → warning gone. Proven: default emits the warning, join emits 0,
 * and the returned payload is byte-identical (see the repro scripts in the PR).
 *
 * ── TWO GUARDS, and what each HONESTLY exercises ─────────────────────────────
 * 1. STATIC INVARIANT (always runs, deterministic): the loads GET handler MUST
 *    keep `relationLoadStrategy: "join"` on its findMany. This is the guard that
 *    actually FAILS CI if someone drops the fix — it pins the source-level
 *    property that was measured to eliminate the warning. We assert it against
 *    the real GET implementation source, not a mock. The app route re-exports
 *    this handler from src/lib/loads/route-handlers.ts.
 *
 *    WHY NOT assert on the runtime warning as the primary guard: Node de-dupes a
 *    given DeprecationWarning to ONE emission per process (by code+message), and
 *    the concurrent-dispatch timing that triggers it is racy under vitest's
 *    worker/pool environment — it fired reliably in a clean standalone `node`
 *    process but not deterministically under the test runner. A guard that can't
 *    reliably fail is worthless, so the deterministic source invariant is the
 *    real guard; #2 is a best-effort live cross-check.
 *
 * 2. LIVE WARNING CROSS-CHECK (skips without DATABASE_URL; runs in CI's Postgres
 *    container and against a local disposable Postgres): runs the EXACT loads GET
 *    query shape inside a withOrg-style tx with a process "warning" listener and
 *    asserts no "already executing a query" warning surfaces. Best-effort — it
 *    can pass vacuously if Node already de-duped the warning earlier in the
 *    process — so it is NOT the load-bearing guard; #1 is.
 */

const GET_HANDLER_PATH = fileURLToPath(
  new URL("../../../lib/loads/route-handlers.ts", import.meta.url)
);
const ROUTE_WRAPPER_PATH = fileURLToPath(
  new URL("./route.ts", import.meta.url)
);

describe("loads GET uses relationLoadStrategy:join (Defect A source invariant)", () => {
  it("the loads findMany keeps relationLoadStrategy: \"join\"", () => {
    const src = readFileSync(GET_HANDLER_PATH, "utf8");
    // The include-heavy findMany in GET must carry the join strategy. If someone
    // removes it, the default per-relation fan-out returns and the pg
    // "already executing a query" warning (→ pg@9 hard error) comes back.
    expect(src).toMatch(/relationLoadStrategy:\s*["']join["']/);
    // And the include shape that makes the strategy necessary is still present
    // (financials + driver + customer relations on the same read).
    expect(src).toMatch(/financials:\s*true/);
    expect(src).toMatch(/driver:\s*\{\s*select/);
    expect(src).toMatch(/customer:\s*\{\s*select/);
  });

  it("reads invoice evidence in sequential sets, never per-load lateral relations", () => {
    const src = readFileSync(GET_HANDLER_PATH, "utf8");
    expect(src).toContain("await tx.document.findMany");
    expect(src).toContain("await tx.loadInspection.findMany");
    expect(src).toContain('kind: "ratecon"');
    expect(src).toContain('status: "Completed"');

    // The main join closes before the set reads begin. Reintroducing either
    // relation before relationLoadStrategy recreates the measured ~67x penalty.
    const mainRead = src.slice(src.indexOf("const rows = await tx.load.findMany"), src.indexOf("relationLoadStrategy: \"join\"") + 29);
    expect(mainRead).not.toMatch(/\n\s+documents:\s*\{/);
    expect(mainRead).not.toMatch(/\n\s+inspections:\s*\{/);
  });

  // D-2026-0714-1 blind spot: the guard above only proves the property holds in
  // src/lib/loads/route-handlers.ts. It says nothing about whether that file is
  // actually what serves GET /api/loads — if someone re-inlines a local GET into
  // route.ts (bypassing the lib re-export, same mistake shape as D-2026-0714-1
  // but in the OTHER direction), this guard would keep reading the now-stale lib
  // file and keep passing while the live handler silently lost the join strategy.
  // Pin the coupling itself: route.ts must import GET from the lib module and
  // re-export it verbatim, and must NOT shadow it with a locally defined GET.
  it("route.ts re-exports GET from the lib handler and does not define its own", () => {
    const routeSrc = readFileSync(ROUTE_WRAPPER_PATH, "utf8");

    // (a) GET is imported from the lib module (member order inside the braces is
    // not load-bearing — DELETE/GET/POST/etc. may appear in any order).
    const importsFromLib = /import\s*\{[^}]*\bGET\b[^}]*\}\s*from\s*["']@\/lib\/loads\/route-handlers["']/.test(
      routeSrc
    );
    expect(importsFromLib).toBe(true);

    // ...and is re-exported (again, order-tolerant).
    const reExportsGet = /export\s*\{[^}]*\bGET\b[^}]*\}/.test(routeSrc);
    expect(reExportsGet).toBe(true);

    // (b) No local GET declaration shadows the imported one. A local `function
    // GET`, `const GET =`, or `async function GET` would silently become the
    // real handler (later declarations/exports win), stranding the invariant
    // above on dead code while the live route serves an un-audited GET.
    const definesLocalGet = /\b(?:export\s+)?(?:async\s+)?function\s+GET\s*\(|(?:export\s+)?const\s+GET\s*=/.test(
      routeSrc
    );
    expect(definesLocalGet).toBe(false);
  });
});

const DB_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

let pool: pg.Pool | null = null;
let prisma: PrismaClient | null = null;

afterAll(async () => {
  await prisma?.$disconnect();
  await pool?.end();
});

describe.skipIf(!DB_URL)("loads GET query — live no-warning cross-check", () => {
  it("running the loads include shape inside a withOrg tx emits no 'already executing' warning", async () => {
    pool = new pg.Pool({ connectionString: DB_URL, max: 10 });
    const prismaClient = new PrismaClient({ adapter: new PrismaPg(pool) });
    prisma = prismaClient;

    const orgId = "orgwarn" + Date.now().toString(36);
    await prismaClient.organization.create({ data: { id: orgId, name: "Warn Guard Org" } });
    try {
      const driver = await prismaClient.driver.create({
        data: { orgId, name: "Guard Driver", marginPercent: 12 },
      });
      const customer = await prismaClient.customer.create({
        data: { orgId, name: "Guard Broker" },
      });
      for (let i = 0; i < 20; i++) {
        await prismaClient.load.create({
          data: {
            orgId,
            customerName: "Guard Broker",
            origin: "A",
            destination: "B",
            loadNumber: `WG-${orgId}-${i}`,
            driverId: driver.id,
            customerId: customer.id,
            financials: {
              create: { orgId, grossRate: 100000, driverPay: 12000, netProfit: 88000 },
            },
          },
        });
      }

      const warnings: string[] = [];
      const onWarning = (w: Error) => warnings.push(w.message);
      process.on("warning", onWarning);
      try {
        for (let round = 0; round < 5; round++) {
          await prismaClient.$transaction(
            async (tx) => {
              await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
              // Byte-for-byte the /api/loads GET shape (src/app/api/loads/route.ts).
              await tx.load.findMany({
                where: { orgId },
                include: {
                  financials: true,
                  driver: { select: { id: true, name: true } },
                  customer: {
                    select: {
                      id: true, name: true, contactName: true, email: true,
                      phone: true, mcNumber: true, address: true, status: true,
                    },
                  },
                },
                orderBy: { createdAt: "desc" },
                relationLoadStrategy: "join",
              });
            },
            { timeout: 15_000, maxWait: 5_000 }
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 50));

        const alreadyExecuting = warnings.filter((message) =>
          /already executing a query/i.test(message)
        );
        expect(alreadyExecuting).toEqual([]);
      } finally {
        process.off("warning", onWarning);
      }
    } finally {
      await prismaClient.$transaction((tx) => deleteLoadsWithP6Mirrors(tx, orgId));
      await prismaClient.customer.deleteMany({ where: { orgId } });
      await prismaClient.driver.deleteMany({ where: { orgId } });
      await prismaClient.organization.delete({ where: { id: orgId } });
    }
  });
});
