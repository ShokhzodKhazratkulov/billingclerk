/**
 * eBOL v1 (Phase 1b) load-inspection E2E — the tokenized public capture flow
 * end-to-end: org-side mint → public state machine → save/damage writes →
 * photo + sign (storage-tolerant union) → immutability after sign → printable
 * BOL document guard → transport-survives-the-page-retirement → drawer surface.
 *
 * API-FIRST by design: the capture flow's writes are all plain routes, so the
 * bulk of the coverage drives them through request contexts (fast, flake-free)
 * and reserves the browser for what only a browser proves.
 *
 * S5 UPDATE (web-capture retirement, TMA-only pivot): the public /inspect/<token>
 * PAGE is deleted — capture now happens exclusively inside the Driver TMA, which
 * mints its own token via /api/tma/inspections and drives these SAME
 * /api/inspect/* routes. The two browser tests at the bottom now assert: (1) the
 * page is GONE (proxy no longer allowlists it — a session-less request redirects
 * to /login, matching every other authed page) while the /api/inspect/* TRANSPORT
 * stays alive and sessionless; (2) the drawer's copy-link UI is replaced by
 * [Send to driver] — with no Telegram in CI, we assert the button renders and
 * that clicking it surfaces the route's 409 "not connected" copy (the seeded
 * "Test Driver" — assigned to LOAD_A below — has no TelegramUser row).
 *
 * STORAGE ENV (driver-documents.spec.ts precedent): photo/sign uploads need
 * R2; isStorageConfigured() gates them with a 503. The photo-upload test
 * asserts the tolerant union (200 photo | 503 storage-off) and the sign-success
 * chain is SKIPPED (not faked) on the 503 branch — CI with R2 creds runs it.
 *
 * Seeding follows the invoice-document.spec.ts Prisma-7 adapter pattern
 * (pg.Pool + PrismaPg — bare `new PrismaClient()` throws in Prisma 7) against
 * the shared org from global-setup (E2E_SEEDED_ORG_ID). Runs serially (module
 * state: token/ids flow between tests) and cleans up every row it creates.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { test, expect, type APIRequestContext } from "@playwright/test";
import { PHOTO_ANGLES } from "@/lib/inspection-shared";
import { deleteLoadsWithMirrors } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = `EBOL-E2E-${Date.now()}`;
// Distinct suffixes: neither load number may be a SUBSTRING of the other, or
// the dispatch search (contains-match) resolves 2 rows instead of 1.
const LOAD_A = `${RUN}-A`; // pickup-capture load (the main flow)
const LOAD_B = `${RUN}-B`; // second load: unsigned-inspection document guard
const ORIGIN_A = "Dallas, TX";
const CONSIGNOR = "E2E Consignor";

/** A real 1x1 PNG (valid signature bytes) — photo AND signature payloads. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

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

// ── Module state threaded through the serial chain ─────────────────────────
let loadAId: string;
let loadBId: string;
let inspectionAId: string;
let inspectionBId: string;
let pickupToken: string;
/** null = not yet probed; the photo-upload test resolves it from the union. */
let storageOn: boolean | null = null;
/** Sessionless API context — proves the public routes need no cookie at all. */
let pub: APIRequestContext | null = null;

test.beforeAll(async () => {
  // seed.ts's shared "Test Driver" has NO TelegramUser row (nothing in the seed
  // or any other e2e spec creates one) — exactly the "not connected" fixture
  // the drawer's [Send to driver] 409 test needs, with no bespoke driver seed.
  const testDriver = await db().driver.findFirst({
    where: { orgId: orgId(), name: "Test Driver" },
    select: { id: true },
  });
  expect(testDriver, "seed.ts must have created the shared Test Driver").toBeTruthy();

  const a = await db().load.create({
    data: {
      orgId: orgId(),
      customerName: `${RUN} Broker`,
      loadNumber: LOAD_A,
      origin: ORIGIN_A,
      destination: "Phoenix, AZ",
      status: "InTransit",
      vehicleInfo: "2021 Honda Accord",
      vehicleColor: "Blue",
      vin: "1HGCV1F34MA123456",
      driverId: testDriver!.id,
    },
  });
  loadAId = a.id;
  // Direct signing reauthorizes the current driver workflow. Prepare the
  // actual prerequisite; an InTransit display status alone grants no custody.
  await db().loadWorkflow.create({ data: {
    orgId: orgId(), loadId: a.id, driverId: testDriver!.id,
    state: "VinVerified", vinVerifiedAt: new Date(),
  } });
  const b = await db().load.create({
    data: {
      orgId: orgId(),
      customerName: `${RUN} Broker`,
      loadNumber: LOAD_B,
      origin: "Reno, NV",
      destination: "Boise, ID",
      status: "InTransit",
      vehicleInfo: "2019 Ford F-150",
      vin: "1FTEW1EP5KFA00001",
      // A BOL is a legal doc that must name the driver — the mint route 409s
      // "Assign a driver..." for a driverless load (src/app/api/loads/
      // inspections/route.ts), so this test's later mint (for the "unsigned
      // inspection's document is guarded" case) needs one too, same as LOAD_A.
      driverId: testDriver!.id,
    },
  });
  loadBId = b.id;
});

test.afterAll(async () => {
  const loadIds = [loadAId, loadBId].filter(Boolean);
  if (loadIds.length > 0) {
    const inspections = await db().loadInspection.findMany({
      where: { orgId: orgId(), loadId: { in: loadIds } },
      select: { id: true },
    });
    const ids = inspections.map((i) => i.id);
    await db().inspectionToken.deleteMany({ where: { inspectionId: { in: ids } } });
    // Condition capture links InspectionDamage and InspectionPhoto to EACH
    // OTHER (anchorPhotoId / damageId, both ON DELETE NO ACTION), so once a
    // fixture creates a link there is no per-table delete order that works —
    // whichever goes first is still referenced by the other. Clear both link
    // columns and the order stops mattering.
    await db().inspectionDamage.updateMany({
      where: { inspectionId: { in: ids } },
      data: { anchorPhotoId: null },
    });
    await db().inspectionPhoto.updateMany({
      where: { inspectionId: { in: ids } },
      data: { damageId: null },
    });
    await db().inspectionDamage.deleteMany({ where: { inspectionId: { in: ids } } });
    await db().inspectionPhoto.deleteMany({ where: { inspectionId: { in: ids } } });
    await db().loadInspection.deleteMany({ where: { id: { in: ids } } });
    // P6 mirrors every Load into an Order + Vehicle rows — see
    // deleteLoadsWithMirrors (e2e/fixtures.ts) for the dependency-safe order.
    await deleteLoadsWithMirrors(loadIds, orgId());
  }
  await pub?.dispose();
  await prisma?.$disconnect();
  await pool?.end();
  prisma = null;
  pool = null;
});

test.describe("Load inspection (eBOL) — public capture flow", () => {
  test("org mint returns a one-time capture URL (POST /api/loads/inspections)", async ({
    request,
    playwright,
    baseURL,
  }) => {
    // Authenticated org-side mint (the `request` fixture carries the seeded
    // session's storageState). The POST response is the ONLY place the token
    // URL ever exists.
    const res = await request.post("/api/loads/inspections", {
      data: { loadId: loadAId, phase: "Pickup" },
    });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { inspection: { id: string; status: string }; url: string };
    expect(body.inspection.status).toBe("Draft");
    inspectionAId = body.inspection.id;
    const match = body.url.match(/\/inspect\/([A-Za-z0-9_-]+)$/);
    expect(match, `mint URL should end in /inspect/<token>: ${body.url}`).toBeTruthy();
    pickupToken = match![1];

    // All PUBLIC calls below run on a context with NO storageState — the
    // 32-byte token must be the entire credential.
    pub = await playwright.request.newContext({ baseURL: baseURL ?? "http://localhost:3000" });
  });

  test("public state resolves the token to an active VM with the load summary", async () => {
    const res = await pub!.get(`/api/inspect/state?token=${pickupToken}`);
    expect(res.status()).toBe(200);
    const vm = (await res.json()) as {
      state: string;
      phase: string;
      load: { loadNumber: string; vehicleInfo: string; vin: string; stopAddress: string };
    };
    expect(vm.state).toBe("active");
    expect(vm.phase).toBe("Pickup");
    expect(vm.load.loadNumber).toBe(LOAD_A);
    expect(vm.load.vehicleInfo).toBe("2021 Honda Accord");
    expect(vm.load.vin).toBe("1HGCV1F34MA123456");
    // A Pickup link captures the ORIGIN stop.
    expect(vm.load.stopAddress).toBe(ORIGIN_A);
  });

  test("a bogus token resolves invalid and carries zero tenant data", async () => {
    const res = await pub!.get(`/api/inspect/state?token=definitely-not-a-real-token`);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.state).toBe("invalid");
    expect(body).not.toHaveProperty("load");
    expect(body).not.toHaveProperty("fields");
  });

  test("save → state roundtrip persists odometer and conditions", async () => {
    const save = await pub!.post("/api/inspect/save", {
      data: { token: pickupToken, odometer: 12345, conditions: ["Rain"] },
    });
    expect(save.status()).toBe(200);
    expect(((await save.json()) as { ok: boolean }).ok).toBe(true);

    const state = await pub!.get(`/api/inspect/state?token=${pickupToken}`);
    const vm = (await state.json()) as {
      fields: { odometer: number | null; conditions: string[] };
    };
    expect(vm.fields.odometer).toBe(12345);
    expect(vm.fields.conditions).toEqual(["Rain"]);
  });

  test("damage entry is recorded against the token's phase", async () => {
    const res = await pub!.post("/api/inspect/damage", {
      data: { token: pickupToken, code: "S", area: "left door" },
    });
    expect(res.status()).toBe(200);
    const { damage } = (await res.json()) as { damage: { id: string; code: string } };
    expect(damage.id).toBeTruthy();
    expect(damage.code).toBe("S");

    const state = await pub!.get(`/api/inspect/state?token=${pickupToken}`);
    const vm = (await state.json()) as {
      damages: { code: string; area: string | null }[];
    };
    expect(vm.damages).toEqual([expect.objectContaining({ code: "S", area: "left door" })]);

    // C-20 guard (D-2026-0805-1): this is the ONE spec that runs the
    // clientMutationId advisory-lock branch against REAL Postgres in CI —
    // the damage route has no storage gate and no pre-transaction replay
    // check, so both requests reach takeAdvisoryXactLock + the in-tx replay.
    // The branch shipped broken (void deserialization through $queryRaw)
    // precisely because nothing sent the gating field on a real database.
    const mutationId = `e2e-damage-${Date.now().toString(36)}`;
    const dm1 = await pub!.post("/api/inspect/damage", {
      data: { token: pickupToken, code: "CR", clientMutationId: mutationId },
    });
    expect(dm1.status()).toBe(200);
    const dm1Body = (await dm1.json()) as { damage: { id: string } };
    const dm2 = await pub!.post("/api/inspect/damage", {
      data: { token: pickupToken, code: "CR", clientMutationId: mutationId },
    });
    expect(dm2.status()).toBe(200);
    const dm2Body = (await dm2.json()) as { damage: { id: string }; replayed?: boolean };
    expect(dm2Body.replayed).toBe(true);
    expect(dm2Body.damage.id).toBe(dm1Body.damage.id);
    // Same mutation id, different payload = collision, refused visibly.
    const dmColl = await pub!.post("/api/inspect/damage", {
      data: { token: pickupToken, code: "BR", clientMutationId: mutationId },
    });
    expect(dmColl.status()).toBe(409);
  });

  test("sign without required photos is refused (422 evidence guard; 503 when storage is off)", async () => {
    // The route checks isStorageConfigured() BEFORE the evidence guard, so the
    // storage-off branch answers 503 before it ever reaches the 422.
    const res = await pub!.post("/api/inspect/sign", {
      multipart: {
        token: pickupToken,
        consignorName: CONSIGNOR,
        consignorSignature: { name: "consignor.png", mimeType: "image/png", buffer: PNG_1X1 },
        driverSignature: { name: "driver.png", mimeType: "image/png", buffer: PNG_1X1 },
      },
    });
    expect([422, 503]).toContain(res.status());
    if (res.status() === 422) {
      expect((await res.json()) as { error: string; missingAngles: string[] }).toEqual({
        error: "Capture every required photo angle before signing.",
        missingAngles: [...PHOTO_ANGLES],
      });
    }
  });

  test("required photo uploads (union) → pickup sign → replay 409 → post-sign writes 409", async () => {
    const upload = await pub!.post("/api/inspect/photo", {
      multipart: {
        token: pickupToken,
        file: { name: "evidence.png", mimeType: "image/png", buffer: PNG_1X1 },
        caption: "Pickup · e2e evidence",
        angle: PHOTO_ANGLES[0],
      },
    });
    // Union of both env branches (driver-documents precedent): storage ON
    // persists a photo row; storage OFF answers a graceful 503.
    expect([200, 503]).toContain(upload.status());
    storageOn = upload.status() === 200;
    test.skip(
      !storageOn,
      "storage off (R2 env absent) — 503 branch verified; sign-success chain runs in a storage-on env"
    );

    const photo = (await upload.json()) as { photo: { id: string; caption: string | null } };
    expect(photo.photo.id).toBeTruthy();

    // C-20 guard: enter the clientMutationId advisory-lock branch against REAL
    // Postgres. This exact branch shipped broken (void deserialization through
    // $queryRaw, D-2026-0805-1) because no real-DB test ever sent the gating
    // field — a duplicate upload must REPLAY to the same row, not error and
    // not duplicate.
    const mutationId = `e2e-photo-${Date.now().toString(36)}`;
    const first = await pub!.post("/api/inspect/photo", {
      multipart: {
        token: pickupToken,
        clientMutationId: mutationId,
        file: { name: "evidence-2.png", mimeType: "image/png", buffer: PNG_1X1 },
        angle: PHOTO_ANGLES[1],
      },
    });
    expect(first.status()).toBe(200);
    const firstBody = (await first.json()) as { photo: { id: string } };
    const dup = await pub!.post("/api/inspect/photo", {
      multipart: {
        token: pickupToken,
        clientMutationId: mutationId,
        file: { name: "evidence-2.png", mimeType: "image/png", buffer: PNG_1X1 },
        angle: PHOTO_ANGLES[1],
      },
    });
    expect(dup.status()).toBe(200);
    const dupBody = (await dup.json()) as { photo: { id: string }; replayed?: boolean };
    expect(dupBody.photo.id).toBe(firstBody.photo.id);

    // Complete the server-enforced eight-angle evidence set. The duplicate
    // above replays the same `left` row, so each remaining angle needs its own
    // successful upload before signing can cross the legal evidence boundary.
    for (const angle of PHOTO_ANGLES.slice(2)) {
      const remaining = await pub!.post("/api/inspect/photo", {
        multipart: {
          token: pickupToken,
          file: { name: `${angle}.png`, mimeType: "image/png", buffer: PNG_1X1 },
          angle,
        },
      });
      expect(remaining.status()).toBe(200);
    }

    // Sign the pickup: Draft → PickupSigned (single-use transition).
    const sign = await pub!.post("/api/inspect/sign", {
      multipart: {
        token: pickupToken,
        consignorName: CONSIGNOR,
        consignorSignature: { name: "consignor.png", mimeType: "image/png", buffer: PNG_1X1 },
        driverSignature: { name: "driver.png", mimeType: "image/png", buffer: PNG_1X1 },
      },
    });
    expect(sign.status(), await sign.text()).toBe(200);
    const signed = (await sign.json()) as { ok: boolean; status: string };
    expect(signed.ok).toBe(true);
    expect(signed.status).toBe("PickupSigned");

    // Replay: the transition is single-use — a second sign answers 409.
    const replay = await pub!.post("/api/inspect/sign", {
      multipart: {
        token: pickupToken,
        consignorName: CONSIGNOR,
        consignorSignature: { name: "consignor.png", mimeType: "image/png", buffer: PNG_1X1 },
        driverSignature: { name: "driver.png", mimeType: "image/png", buffer: PNG_1X1 },
      },
    });
    expect(replay.status()).toBe(409);

    // Signed evidence is immutable: field saves are refused server-side (C-2).
    const saveAfter = await pub!.post("/api/inspect/save", {
      data: { token: pickupToken, odometer: 99 },
    });
    expect(saveAfter.status()).toBe(409);
    expect(((await saveAfter.json()) as { error: string }).error).toContain(
      "already been signed"
    );

    // The link's phase now resolves "done" (read-only summary).
    const state = await pub!.get(`/api/inspect/state?token=${pickupToken}`);
    expect(((await state.json()) as { state: string }).state).toBe("done");
  });

  test("signed pickup renders the BOL document VM (org session)", async ({ request }) => {
    test.skip(storageOn === false, "storage off — pickup was never signed on this run");
    const res = await request.get(`/api/inspections/document?inspectionId=${inspectionAId}`);
    expect(res.status()).toBe(200);
    const vm = (await res.json()) as {
      status: string;
      load: { loadNumber: string | null };
      pickup: { odometer: number | null; conditions: string[]; consignorName: string | null };
      damages: { code: string; area: string | null }[];
      signatures: { consignor: boolean; pickupDriver: boolean; consignee: boolean };
      photos: { id: string; phase: string }[];
    };
    expect(vm.status).toBe("PickupSigned");
    expect(vm.load.loadNumber).toBe(LOAD_A);
    expect(vm.pickup.odometer).toBe(12345);
    expect(vm.pickup.conditions).toEqual(["Rain"]);
    expect(vm.pickup.consignorName).toBe(CONSIGNOR);
    // The earlier idempotency guard deliberately creates one additional `CR`
    // row, while its replay must not create a third. Pin both evidence records
    // without depending on database return order.
    expect(vm.damages).toHaveLength(2);
    expect(vm.damages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "S", area: "left door" }),
        expect.objectContaining({ code: "CR", area: null }),
      ])
    );
    expect(vm.signatures).toEqual({ consignor: true, pickupDriver: true, consignee: false });
    expect(vm.photos.length).toBeGreaterThan(0);
  });

  test("an unsigned inspection's document is guarded (404 hasn't been signed)", async ({
    request,
  }) => {
    // Mint a Delivery link for the SECOND load → a fresh Draft inspection.
    const mint = await request.post("/api/loads/inspections", {
      data: { loadId: loadBId, phase: "Delivery" },
    });
    expect(mint.status()).toBe(200);
    inspectionBId = ((await mint.json()) as { inspection: { id: string } }).inspection.id;

    // C-2 guessable-URL guard: a Draft never renders a BOL.
    const res = await request.get(`/api/inspections/document?inspectionId=${inspectionBId}`);
    expect(res.status()).toBe(404);
    expect(((await res.json()) as { error: string }).error).toContain("hasn't been signed");
  });
});

test.describe("Load inspection (eBOL) — web-page retirement & drawer", () => {
  test("the public capture PAGE is gone; the /api/inspect/* TRANSPORT survives", async ({
    browser,
  }) => {
    // Fresh context with NO storageState — proves the retired page's route now
    // behaves EXACTLY like any other authed page: no session → redirect to
    // /login (proxy.ts no longer allowlists "/inspect/"), never a rendered
    // capture UI. This is the page-retirement guard replacing the old
    // "renders sessionless" assertion (owner decision: TMA only).
    const context = await browser.newContext({ storageState: undefined });
    const page = await context.newPage();
    try {
      await page.goto(`/inspect/${pickupToken}`);
      // Playwright follows the redirect chain automatically — landing on
      // /login (not a rendered capture screen) IS the proof the page/route is
      // gone and the proxy's session gate now applies to it like any other
      // authed page.
      await page.waitForURL(/\/login/, { timeout: 15_000 });
      expect(new URL(page.url()).pathname).toBe("/login");
    } finally {
      await context.close();
    }

    // The TRANSPORT the TMA depends on must still answer — a token resolves via
    // the API exactly as before; only the public PAGE that used to render it
    // is gone. This is the sessionless proof now (no browser needed: `pub` has
    // no storageState at all).
    const state = await pub!.get(`/api/inspect/state?token=garbage-token`);
    expect(state.status()).toBe(200);
    expect(((await state.json()) as { state: string }).state).toBe("invalid");
  });

  test("drawer: [Send to driver] renders and surfaces the not-connected 409 (S5)", async ({
    page,
  }) => {
    await page.goto("/dispatch?mode=table");
    const search = page.getByRole("textbox", { name: "Search loads" });
    await expect(search).toBeVisible({ timeout: 30_000 });
    await search.fill(LOAD_A);

    const row = page.locator("tbody tr").filter({ hasText: LOAD_A });
    await expect(row).toHaveCount(1, { timeout: 15_000 });
    // Click the first cell — a row-center click can land on inline
    // stopPropagation buttons (dashboard.spec.ts precedent).
    await row.locator("td").first().click();

    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible({ timeout: 8_000 });

    // Lazy section: the GET fires only once expanded.
    await drawer.getByRole("button", { name: "Inspections (eBOL)" }).click();

    // Scope to the Delivery phase row specifically (data-phase="Delivery" —
    // load-inspections.tsx) — it is NEVER signed by this spec (unlike Pickup,
    // whose signed-state depends on the storage-on/off branch upstream), so
    // [Send to driver] is reliably present there regardless of which branch
    // ran. The old copy-link mint UI is gone entirely; [Send to driver] is now
    // the only action per unsigned phase.
    const deliveryRow = drawer.locator('[data-phase="Delivery"]');
    const sendButton = deliveryRow.getByRole("button", { name: "Send to driver" });
    await expect(sendButton).toBeVisible({ timeout: 15_000 });
    // LOAD_A's driver (the shared seeded "Test Driver") has no TelegramUser
    // row — clicking [Send to driver] must 409 with the actionable copy the
    // route returns, rendered verbatim (C-2: enforced by the route, not drawn).
    await sendButton.click();
    await expect(
      drawer.getByText("Driver isn't connected to Telegram — send them an invite from the Drivers page")
    ).toBeVisible({ timeout: 15_000 });
  });
});
