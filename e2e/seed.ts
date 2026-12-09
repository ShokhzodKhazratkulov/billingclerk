/**
 * E2E test seeding + session minting.
 *
 * This is the SAFE auth bypass. It lives ENTIRELY in the Playwright test tree
 * (e2e/, never imported by the app) and works by:
 *
 *   1. Inserting a real tenant graph (Organization + User + active
 *      UserOrganization membership + a Session row) directly via Prisma.
 *   2. Computing the signed session-cookie value the EXACT way better-auth does,
 *      using its real BETTER_AUTH_SECRET. The minted cookie therefore passes both
 *      the proxy.ts presence check AND auth.api.getSession's HMAC-signature +
 *      DB-row verification — it exercises the REAL session path, not a stub.
 *
 * NOTHING here ships to production:
 *   - No new route, page, or server handler is added to the app bundle.
 *   - The bypass is plain DB writes + a local HMAC, run by the test runner only.
 *   - The only secret it consumes is BETTER_AUTH_SECRET, which the runner already
 *     has in its env to sign the cookie. It never logs the signed value.
 *
 * Why direct prisma.user.create is correct here: better-auth's databaseHooks
 * (auth.ts) — including the invite GATE — fire only on better-auth's own signup
 * path, not on a direct Prisma insert. So seeding bypasses the invite gate
 * cleanly, by design, and only ever against a THROWAWAY test database.
 */
import { PrismaClient } from "@prisma/client";
import { webcrypto } from "node:crypto";
import { randomBytes } from "node:crypto";

/** Cookie name better-auth uses by default (prefix "better-auth", cookie
 *  "session_token", dot separator). Verified against
 *  node_modules/better-auth/dist/cookies/index.mjs. In a secure (HTTPS) context
 *  it would be "__Secure-..."; local Playwright runs over http://localhost so it
 *  is the plain name. */
export const SESSION_COOKIE_NAME = "better-auth.session_token";

/**
 * Reproduce better-auth's cookie signature byte-for-byte.
 *
 * makeSignature(value, secret) in both better-auth/dist/crypto/index.mjs and
 * better-call/dist/crypto.mjs is:
 *
 *   key = HMAC-SHA256 key from utf8(secret)
 *   sig = HMAC-SHA256(key, utf8(value))
 *   return btoa(String.fromCharCode(...new Uint8Array(sig)))   // STANDARD base64
 *
 * NOTE: this is standard base64 (with +, /, = padding) — NOT base64url-no-pad.
 * Getting this wrong is the single most common reason a hand-rolled cookie 401s
 * at getSession, so we use the same WebCrypto primitive the library uses.
 */
async function makeSignature(value: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await webcrypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await webcrypto.subtle.sign("HMAC", key, enc.encode(value));
  // btoa-equivalent: standard base64 of the raw signature bytes.
  return Buffer.from(new Uint8Array(sig)).toString("base64");
}

/**
 * Build the cookie VALUE for a given DB session token.
 *
 * better-call's signCookieValue does `encodeURIComponent(`${value}.${sig}`)`.
 * The reader does `decode → lastIndexOf(".") → verifySignature(sig, token)`.
 * We return the URL-encoded form so it round-trips through the cookie header and
 * the +,/,= in the base64 signature can't corrupt parsing.
 */
export async function signSessionCookie(token: string, secret: string): Promise<string> {
  const sig = await makeSignature(token, secret);
  return encodeURIComponent(`${token}.${sig}`);
}

export interface SeededSession {
  cookieName: string;
  cookieValue: string;
  orgId: string;
  userId: string;
  email: string;
  sessionToken: string;
}

export interface SeedOptions {
  /** Role on the org membership. Most dashboard reads only need any active
   *  membership; writes (create/update/delete loads) need admin/dispatcher/etc.
   *  Default "owner" so the seeded user can exercise every flow. */
  role?: string;
  /** Seed a couple of loads + a driver so the dashboard table has rows to
   *  render, sort, filter, and expand. Default true. */
  withSampleData?: boolean;
}

/**
 * Build a fresh, isolated tenant in the test DB and return a signed session
 * cookie for it. Each call uses a unique email/org so parallel specs don't
 * collide. Returns everything a test/global-setup needs to set the cookie.
 */
export async function seedSession(
  prisma: PrismaClient,
  secret: string,
  opts: SeedOptions = {}
): Promise<SeededSession> {
  if (!secret) {
    throw new Error(
      "seedSession: BETTER_AUTH_SECRET is required to sign the test session cookie. " +
        "Set it in the test env (same value the app uses)."
    );
  }
  const role = opts.role ?? "owner";
  const withSampleData = opts.withSampleData ?? true;

  const suffix = randomBytes(6).toString("hex");
  const email = `e2e-${suffix}@example.test`;

  const org = await prisma.organization.create({
    data: { name: `E2E Org ${suffix}` },
  });

  const user = await prisma.user.create({
    data: {
      email,
      name: "E2E Test User",
      emailVerified: true,
    },
  });

  await prisma.userOrganization.create({
    data: { userId: user.id, orgId: org.id, role, status: "active" },
  });

  // The Session row better-auth's getSession looks up by token. The cookie's
  // signature is verified first, THEN this row is fetched and its expiry checked.
  const sessionToken = randomBytes(32).toString("hex");
  await prisma.session.create({
    data: {
      token: sessionToken,
      userId: user.id,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // +1 day
    },
  });

  if (withSampleData) {
    await seedSampleLoads(prisma, org.id);
  }

  const cookieValue = await signSessionCookie(sessionToken, secret);

  return {
    cookieName: SESSION_COOKIE_NAME,
    cookieValue,
    orgId: org.id,
    userId: user.id,
    email,
    sessionToken,
  };
}

/**
 * Seed deterministic loads (money in integer cents per AGENTS.md) so the
 * dashboard table has content the specs assert on:
 *  - distinct customerName values for search filtering
 *  - distinct grossRate cents so the Ledger column sorts numerically (the
 *    "$1,000 vs $900" lexical-sort bug regression guard)
 *  - distinct pickupDate so Node Date sorts
 */
export async function seedSampleLoads(prisma: PrismaClient, orgId: string) {
  const driver = await prisma.driver.create({
    data: { orgId, name: "Test Driver", marginPercent: 10, type: "Company Driver" },
  });

  // A SECOND driver with a DIFFERENT company-cut margin so the driver-reassign
  // regression spec can flip a load's driver and assert the ledger split changes
  // (Owner Operator keeps 50% vs the first driver's 10%). Named so the spec's
  // <select> can target it by visible option text.
  await prisma.driver.create({
    data: { orgId, name: "Owner Op Driver", marginPercent: 50, type: "Owner Operator" },
  });

  // grossRate values chosen to expose lexical vs numeric sort: 90000c ($900)
  // must sort BELOW 100000c ($1,000) and 250000c ($2,500) when ascending.
  const rows = [
    { customerName: "Acme Freight", loadNumber: "L-1001", origin: "Dallas, TX", destination: "Austin, TX", grossCents: 100000, pickupDaysAgo: 1 },
    { customerName: "Beta Logistics", loadNumber: "L-1002", origin: "Reno, NV", destination: "Boise, ID", grossCents: 90000, pickupDaysAgo: 3 },
    { customerName: "Zenith Hauling", loadNumber: "L-1003", origin: "Miami, FL", destination: "Tampa, FL", grossCents: 250000, pickupDaysAgo: 2 },
  ];

  for (const r of rows) {
    const driverPay = Math.round((r.grossCents * (100 - driver.marginPercent)) / 100);
    const netProfit = r.grossCents - driverPay;
    await prisma.load.create({
      data: {
        orgId,
        customerName: r.customerName,
        loadNumber: r.loadNumber,
        origin: r.origin,
        destination: r.destination,
        status: "InTransit",
        driverId: driver.id,
        driverAssigned: driver.name,
        pickupDate: new Date(Date.now() - r.pickupDaysAgo * 24 * 60 * 60 * 1000),
        financials: {
          create: {
            orgId,
            grossRate: r.grossCents,
            driverPay,
            netProfit,
            invoiceStatus: "Pending",
          },
        },
      },
    });
  }
}

/**
 * Bulk-seed N loads for volume/perf specs (sticky-header overflow, virtualization
 * bounded-DOM count). Money in integer cents per AGENTS.md. Uses createMany for
 * both Load and LoadFinancials so 5k rows insert in two batched statements, not
 * 10k round-trips. Distinct customerName + grossRate + pickupDate so sort/filter
 * specs have something to bite on. Returns the created count.
 */
export async function seedManyLoads(
  prisma: PrismaClient,
  orgId: string,
  count: number,
): Promise<number> {
  const driver = await prisma.driver.create({
    data: { orgId, name: "Bulk Driver", marginPercent: 10, type: "Company Driver" },
  });

  const now = Date.now();
  const loadData = Array.from({ length: count }, (_, i) => ({
    orgId,
    customerName: `Bulk Broker ${String(i).padStart(5, "0")}`,
    loadNumber: `BULK-${String(i).padStart(5, "0")}`,
    origin: "Dallas, TX",
    destination: "Austin, TX",
    status: "InTransit",
    driverId: driver.id,
    driverAssigned: driver.name,
    // Distinct pickup per row (i minutes apart) so the pickup column sorts.
    pickupDate: new Date(now - i * 60 * 1000),
  }));

  await prisma.load.createMany({ data: loadData });

  // Fetch the ids back (createMany doesn't return them) to attach financials.
  const created = await prisma.load.findMany({
    where: { orgId, loadNumber: { startsWith: "BULK-" } },
    select: { id: true },
  });

  const finData = created.map((l, i) => {
    const grossCents = 100000 + i; // distinct cents so the receivables column sorts
    const driverPay = Math.round((grossCents * (100 - driver.marginPercent)) / 100);
    return {
      orgId,
      loadId: l.id,
      grossRate: grossCents,
      driverPay,
      netProfit: grossCents - driverPay,
      invoiceStatus: "Pending",
    };
  });

  await prisma.financials.createMany({ data: finData });
  return created.length;
}

/**
 * Tear down a seeded tenant. Org delete cascades to memberships, drivers,
 * sessions (via User cascade) — those FKs really are ON DELETE CASCADE with no
 * blocking trigger, so relying on the cascade for them is fine.
 *
 * Loads/Financials are different: P6 (prisma/migrations/20260716*_p6_*)
 * mirrors every Load into an Order (+ Vehicle rows via `assignedLoadId`, FK
 * `onDelete: Restrict`) and every Financials row into OrderFinancials +
 * LoadCompensation, and a BEFORE DELETE trigger on "Financials" RAISEs unless
 * those mirrors are already gone. Postgres still fires that per-row trigger
 * when the delete arrives via the Organization's ON DELETE CASCADE, so a bare
 * `organization.deleteMany` here used to throw on any tenant that had a load
 * with financials — and because this used to be wrapped in `.catch(() => {})`,
 * the failure was swallowed silently, leaking the whole org/load/financials
 * graph into the DB on every run (confirmed empirically: a torn-down test org
 * was still queryable, with its Loads/OrderFinancials rows intact, after this
 * function returned with no error). Delete the mirrored rows in
 * dependency-safe order FIRST — same order as deleteLoadsWithMirrors in
 * fixtures.ts — so the cascade has nothing left to reject.
 */
export async function cleanupSession(prisma: PrismaClient, seeded: SeededSession) {
  const loads = await prisma.load.findMany({
    where: { orgId: seeded.orgId },
    select: { id: true, orderId: true, financials: { select: { id: true } } },
  });
  const loadIds = loads.map((l) => l.id);
  const financialsIds = loads.flatMap((load) =>
    load.financials ? [load.financials.id] : []
  );
  const orderIds = [...new Set(loads.map((l) => l.orderId).filter((id): id is string => id !== null))];

  if (orderIds.length > 0) {
    // Escape hatch the allocation-conservation constraint trigger itself
    // provides: it only enforces sum-of-allocations while an Order is
    // 'Confirmed'. Not gated by any compatibility-writer marker for Order rows.
    await prisma.order.updateMany({ where: { id: { in: orderIds } }, data: { allocationStatus: "Draft" } });
  }
  if (loadIds.length > 0) {
    await prisma.loadCompensation.deleteMany({ where: { loadId: { in: loadIds } } });
  }
  if (orderIds.length > 0) {
    await prisma.orderFinancials.deleteMany({ where: { orderId: { in: orderIds } } });
  }
  if (financialsIds.length > 0) {
    // ACC-1 retains ledger rows under Financials with ON DELETE RESTRICT. E2E
    // teardown runs as the disposable database owner and removes its synthetic
    // payment history before deleting the synthetic invoice.
    await prisma.invoicePayment.deleteMany({
      where: { orgId: seeded.orgId, financialsId: { in: financialsIds } },
    });
  }
  await prisma.remittanceBatch.deleteMany({ where: { orgId: seeded.orgId } });
  if (loadIds.length > 0) {
    await prisma.financials.deleteMany({ where: { loadId: { in: loadIds } } });
  }
  if (orderIds.length > 0) {
    await prisma.vehicle.deleteMany({ where: { orderId: { in: orderIds } } });
  }

  await prisma.user.deleteMany({ where: { id: seeded.userId } }).catch(() => {});
  await prisma.organization.deleteMany({ where: { id: seeded.orgId } }).catch(() => {});
}
