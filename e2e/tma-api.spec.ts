/**
 * Driver Telegram Mini App (TMA) API surface E2E — the header-authed JSON
 * routes under /api/tma/* (S2). No browser UI is exercised here: every route
 * is a plain fetch keyed on the `x-telegram-init-data` header (require-tma.ts),
 * so the whole surface is driven through APIRequestContext (fast, flake-free),
 * same "API-first" precedent as load-inspection.spec.ts's /api/inspect/* half.
 *
 * ENV DEPENDENCY: require-tma.ts fails closed (503) unless
 * TELEGRAM_DRIVER_BOT_TOKEN is set on the APP SERVER process. playwright.config.ts's
 * webServer.env block does NOT enumerate every var (it only overrides/adds a
 * handful — DATABASE_URL/BETTER_AUTH_SECRET/etc.) and otherwise the spawned
 * server MERGES with the inherited process.env, exactly like R2_ACCOUNT_ID/etc.
 * already do for driver-documents.spec.ts's storage-on branch (see that spec's
 * "STORAGE ENV" note — those vars aren't in the config's env block either, yet
 * `next start` picks them up). So this suite does NOT need a playwright.config.ts
 * edit: exporting TELEGRAM_DRIVER_BOT_TOKEN in the shell before `npm run
 * test:e2e` makes BOTH the Playwright test process (which signs initData below)
 * and the child `next start` server (which validates it) see the SAME value. If
 * the var is unset, every test in this file is skipped (tolerant-env pattern,
 * same shape as DARK_QA/storage-off elsewhere) rather than asserting the
 * always-503 branch, because a 503-only run would never exercise the real
 * auth/ownership/state-machine logic this spec exists to cover.
 *
 * Seeding follows the invoice-document.spec.ts / load-inspection.spec.ts
 * Prisma-7 adapter pattern (pg.Pool + PrismaPg — bare `new PrismaClient()`
 * throws in Prisma 7) against the shared org from global-setup
 * (E2E_SEEDED_ORG_ID). RUN-suffixed identifiers keep this parallel-safe
 * against other specs sharing the same tenant.
 */
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { test, expect, type APIRequestContext } from "@playwright/test";
import { deleteLoadsWithMirrors } from "./fixtures";
import { PHOTO_ANGLES, INSPECTION_PHASES } from "@/lib/inspection-shared";

test.describe.configure({ mode: "serial" });

const BOT_TOKEN = process.env.TELEGRAM_DRIVER_BOT_TOKEN ?? "";
const WRONG_BOT_TOKEN = "999999:WRONG-BOT-TOKEN-do-not-use";

const RUN = `TMA-E2E-${Date.now()}`;
const DRIVER_NAME = `${RUN} Driver`;
const OTHER_DRIVER_NAME = `${RUN} Other Driver`;
const LOAD_PENDING = `${RUN}-PENDING`;
const LOAD_INTRANSIT = `${RUN}-INTRANSIT`;
const LOAD_OTHER = `${RUN}-OTHER`;
/** Unique per RUN so parallel spec runs never collide on the @unique telegramId. */
const TELEGRAM_ID = `9${Date.now()}`;

let prisma: PrismaClient | null = null;
let pool: pg.Pool | null = null;
function db(): PrismaClient {
  if (!prisma) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  return prisma;
}

function orgId(): string {
  const id = process.env.E2E_SEEDED_ORG_ID;
  expect(id, "global-setup must expose the seeded org id").toBeTruthy();
  return id!;
}

/**
 * Build a VALID Telegram initData query string exactly as a real client would
 * (core.telegram.org/bots/webapps#validating-data), matching
 * src/lib/telegram/init-data.ts's validation byte-for-byte:
 *   secret_key        = HMAC_SHA256(key="WebAppData", message=botToken)
 *   data_check_string  = every field EXCEPT `hash`, as `key=value`, sorted by
 *                        key, joined by "\n"
 *   hash               = hex(HMAC_SHA256(key=secret_key, message=data_check_string))
 * auth_date defaults to "now" (unix seconds) so the freshness check passes.
 */
function signInitData(
  user: { id: number; first_name: string },
  botToken: string,
  opts: { authDateSec?: number } = {}
): string {
  const authDateSec = opts.authDateSec ?? Math.floor(Date.now() / 1000);
  const fields: Record<string, string> = {
    query_id: "AAE2E2E2E2Query",
    user: JSON.stringify({ id: user.id, first_name: user.first_name }),
    auth_date: String(authDateSec),
  };
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  const params = new URLSearchParams({ ...fields, hash });
  return params.toString();
}

/** The header name require-tma.ts reads the raw initData from. */
const INIT_DATA_HEADER = "x-telegram-init-data";

// ── Module state threaded through the serial chain ─────────────────────────
let driverId: string;
let otherDriverId: string;
let loadPendingId: string;
let loadIntransitId: string;
let loadOtherId: string;
/** Sessionless request context — the TMA has no web session at all; only the
 *  header carries identity. Built in the first test from the `playwright`
 *  fixture (load-inspection.spec.ts precedent), since beforeAll has no fixture
 *  access. */
let api: APIRequestContext | null = null;

/** Reason string reused by every test's leading test.skip (dark-qa.helper.spec.ts
 *  precedent: the skip call lives in each test body, not in beforeAll, since
 *  Playwright resolves per-test skips there — not at the hook level). */
const SKIP_REASON =
  "TELEGRAM_DRIVER_BOT_TOKEN is unset — the TMA surface is dormant (503-only); " +
  "export a fake value (same one on the app server + this signer) to run this suite.";

test.beforeAll(async () => {
  // No test.skip() here (this repo's precedent — dark-qa.helper.spec.ts — always
  // calls it from inside a test body). Guard the seeding itself instead; every
  // test below independently skips via SKIP_REASON before touching `api`/ids.
  if (!BOT_TOKEN) return;

  const driver = await db().driver.create({
    data: { orgId: orgId(), name: DRIVER_NAME, marginPercent: 10, type: "Company Driver" },
  });
  driverId = driver.id;

  // A second, DIFFERENT driver whose load must never be visible/actionable to
  // the seeded TelegramUser above — the cross-driver scoping proof.
  const otherDriver = await db().driver.create({
    data: { orgId: orgId(), name: OTHER_DRIVER_NAME, marginPercent: 10, type: "Company Driver" },
  });
  otherDriverId = otherDriver.id;

  await db().telegramUser.create({
    data: {
      telegramId: TELEGRAM_ID,
      orgId: orgId(),
      role: "driver",
      label: DRIVER_NAME,
      driverId: driver.id,
    },
  });

  const pending = await db().load.create({
    data: {
      orgId: orgId(),
      customerName: `${RUN} Broker`,
      loadNumber: LOAD_PENDING,
      origin: "Dallas, TX",
      destination: "Austin, TX",
      status: "Pending",
      driverId: driver.id,
    },
  });
  loadPendingId = pending.id;

  const intransit = await db().load.create({
    data: {
      orgId: orgId(),
      customerName: `${RUN} Broker`,
      loadNumber: LOAD_INTRANSIT,
      origin: "Reno, NV",
      destination: "Boise, ID",
      status: "InTransit",
      driverId: driver.id,
    },
  });
  loadIntransitId = intransit.id;

  const other = await db().load.create({
    data: {
      orgId: orgId(),
      customerName: `${RUN} Broker`,
      loadNumber: LOAD_OTHER,
      origin: "Miami, FL",
      destination: "Tampa, FL",
      status: "InTransit",
      driverId: otherDriver.id,
    },
  });
  loadOtherId = other.id;
});

test.afterAll(async () => {
  const loadIds = [loadPendingId, loadIntransitId, loadOtherId].filter(Boolean);
  if (loadIds.length > 0) {
    await db().loadCheckin.deleteMany({ where: { orgId: orgId(), loadId: { in: loadIds } } });
    await db().loadInspection.deleteMany({
      where: { orgId: orgId(), loadId: { in: loadIds } },
    });
    // P6 mirrors every Load into an Order + Vehicle rows, and every Financials
    // row into OrderFinancials/LoadCompensation — see deleteLoadsWithMirrors.
    await deleteLoadsWithMirrors(loadIds, orgId());
  }
  if (TELEGRAM_ID) {
    await db().telegramUser.deleteMany({ where: { telegramId: TELEGRAM_ID } });
  }
  const driverIds = [driverId, otherDriverId].filter(Boolean);
  if (driverIds.length > 0) {
    await db().driver.deleteMany({ where: { orgId: orgId(), id: { in: driverIds } } });
  }
  await api?.dispose();
  await prisma?.$disconnect();
  await pool?.end();
  prisma = null;
  pool = null;
});

test.describe("TMA API surface", () => {
  test("GET /api/tma/me: no header → 401 (and establishes the sessionless context)", async ({
    playwright,
    baseURL,
  }) => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    // All TMA calls run on a context with NO storageState — the initData header
    // is the entire credential, exactly like the public /api/inspect/* routes.
    api = await playwright.request.newContext({ baseURL: baseURL ?? "http://localhost:3000" });
    const res = await api.get("/api/tma/me");
    expect(res.status()).toBe(401);
  });

  test("GET /api/tma/me: garbage header → 401", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const res = await api!.get("/api/tma/me", {
      headers: { [INIT_DATA_HEADER]: "not-a-real-init-data-string" },
    });
    expect(res.status()).toBe(401);
  });

  test("GET /api/tma/me: valid signed header → 200 with role driver + driverName", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);
    const res = await api!.get("/api/tma/me", { headers: { [INIT_DATA_HEADER]: initData } });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { role: string; driverName: string | null };
    expect(body.role).toBe("driver");
    expect(body.driverName).toBe(DRIVER_NAME);
  });

  test("GET /api/tma/me: header signed with the WRONG bot token → 401", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, WRONG_BOT_TOKEN);
    const res = await api!.get("/api/tma/me", { headers: { [INIT_DATA_HEADER]: initData } });
    expect(res.status()).toBe(401);
  });

  test("GET /api/tma/me: auth_date older than 3600s → 401 (expired)", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const staleAuthDateSec = Math.floor(Date.now() / 1000) - 3700;
    const initData = signInitData(
      { id: Number(TELEGRAM_ID), first_name: "E2E" },
      BOT_TOKEN,
      { authDateSec: staleAuthDateSec }
    );
    const res = await api!.get("/api/tma/me", { headers: { [INIT_DATA_HEADER]: initData } });
    expect(res.status()).toBe(401);
  });

  test("GET /api/tma/loads: returns only the seeded driver's loads, InTransit before Pending", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);
    const res = await api!.get("/api/tma/loads", { headers: { [INIT_DATA_HEADER]: initData } });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { loads: { id: string; status: string }[] };

    const ids = body.loads.map((l) => l.id);
    expect(ids).toContain(loadPendingId);
    expect(ids).toContain(loadIntransitId);
    // Scoping proof: the OTHER driver's load must never appear.
    expect(ids).not.toContain(loadOtherId);

    const intransitIdx = ids.indexOf(loadIntransitId);
    const pendingIdx = ids.indexOf(loadPendingId);
    expect(intransitIdx).toBeGreaterThanOrEqual(0);
    expect(pendingIdx).toBeGreaterThanOrEqual(0);
    expect(intransitIdx).toBeLessThan(pendingIdx);
  });

  test("GET /api/tma/load: the other driver's load resolves 404 (ownership enforced server-side)", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);
    const res = await api!.get(`/api/tma/load?id=${loadOtherId}`, {
      headers: { [INIT_DATA_HEADER]: initData },
    });
    expect(res.status()).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("Load not found");
  });

  test("GET /api/tma/load: own load resolves 200 with detail", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);
    const res = await api!.get(`/api/tma/load?id=${loadIntransitId}`, {
      headers: { [INIT_DATA_HEADER]: initData },
    });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { load: { id: string; loadNumber: string } };
    expect(body.load.id).toBe(loadIntransitId);
    expect(body.load.loadNumber).toBe(LOAD_INTRANSIT);
  });

  test("POST /api/tma/checkin: on own load → 200", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);
    const res = await api!.post("/api/tma/checkin", {
      headers: { [INIT_DATA_HEADER]: initData },
      data: { loadId: loadPendingId, lat: 32.7767, lng: -96.797 },
    });
    expect(res.status()).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  test("POST /api/tma/checkin: on the other driver's load → 404 (not owned)", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);
    const res = await api!.post("/api/tma/checkin", {
      headers: { [INIT_DATA_HEADER]: initData },
      data: { loadId: loadOtherId, lat: 25.7617, lng: -80.1918 },
    });
    expect(res.status()).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("Load not found");
  });

  test("POST /api/tma/deliver: refuses unsigned evidence, then completed inspection → Delivered", async () => {
    test.skip(!BOT_TOKEN, SKIP_REASON);
    const initData = signInitData({ id: Number(TELEGRAM_ID), first_name: "E2E" }, BOT_TOKEN);

    // Completion is server-enforced: an InTransit status alone is not enough.
    // Pin the refusal before preparing the completed-inspection fixture so this
    // API test cannot accidentally turn the UI's evidence gate into C-2 display
    // only behavior.
    const unsigned = await api!.post("/api/tma/deliver", {
      headers: { [INIT_DATA_HEADER]: initData },
      data: { loadId: loadIntransitId },
    });
    expect(unsigned.status()).toBe(409);
    expect(((await unsigned.json()) as { error: string }).error).toBe(
      "Sign the complete pickup and delivery inspections before completion."
    );

    const signedAt = new Date();
    // A signed pair of timestamps alone does not clear the custody gate: this
    // load carries no `assignedVehicles` rows (legacy single-VIN path), so
    // `loadCustodyGate("Delivery", …)` falls back through
    // `assignedVehiclesInspectionGate` (inspection-gate.ts:71-74, zero-vehicle
    // branch) straight to `inspectionEvidenceGate` (inspection-gate.ts:166-194),
    // which for phase "Delivery" requires (a) `pickupSignedAt` set
    // (inspection-gate.ts:175-177), (b) `deliverySignedAt` set
    // (inspection-gate.ts:178-180), and (c) every `PHOTO_ANGLES` token present
    // among this inspection's OWN-PHASE photos via `missingRequiredPhotoAngles`
    // (inspection-gate.ts:181-186 calling inspection-shared.ts:104-109). Seed
    // all 8 angles for BOTH phases — the shape a driver who actually completed
    // pickup and delivery capture would leave behind — rather than a
    // delivery-only state the gate happens not to check today.
    await db().loadInspection.create({
      data: {
        orgId: orgId(),
        loadId: loadIntransitId,
        status: "Completed",
        pickupSignedAt: signedAt,
        deliverySignedAt: signedAt,
        photos: {
          create: INSPECTION_PHASES.flatMap((phase) =>
            PHOTO_ANGLES.map((angle) => ({
              orgId: orgId(),
              phase,
              angle,
              fileKey: `documents/inspections/${orgId()}/e2e-${phase.toLowerCase()}-${angle}.png`,
            }))
          ),
        },
      },
    });

    const res = await api!.post("/api/tma/deliver", {
      headers: { [INIT_DATA_HEADER]: initData },
      data: { loadId: loadIntransitId },
    });
    expect(res.status()).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);

    const check = await api!.get(`/api/tma/load?id=${loadIntransitId}`, {
      headers: { [INIT_DATA_HEADER]: initData },
    });
    expect(check.status()).toBe(200);
    const body = (await check.json()) as { load: { status: string } };
    expect(body.load.status).toBe("Delivered");
  });
});
