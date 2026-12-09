/**
 * Settlements HISTORY search + Status filter (P-BILLING.filters) — the history
 * table's search was previously the DataTable's built-in (non-URL-synced)
 * showSearch; it's now a controlled `?hq=` input + a `?hstatus=` Status chip
 * (settlement-filters.ts / settlements-section.tsx). This spec proves the two
 * regressions that mattered:
 *   1. the search box actually narrows the table (not dead chrome), and
 *   2. the search SURVIVES a reload (the whole point of moving it to the URL —
 *      the old showSearch box reset to empty on every reload/remount).
 *
 * Self-seeding (settlement-statement.spec.ts model): creates its own driver +
 * a real Draft statement via the API's required preview → save handshake,
 * tagged with a per-run unique token so a persistent shared DB across runs
 * never collides. Runs against the shared seeded tenant (global-setup's signed
 * cookie), same pattern as settlement-statement.spec.ts.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import {
  test,
  expect,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";

const RUN = `E2E-HIST-${Date.now().toString(36)}`;
const DRIVER_NAME = `${RUN} Driver`;

let prisma: PrismaClient | null = null;
let pool: pg.Pool | null = null;
function db(): PrismaClient {
  if (!prisma) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  }
  return prisma;
}

async function createDraftFromPreview(
  request: APIRequestContext,
  input: { driverId: string; periodStart: string; periodEnd: string }
): Promise<APIResponse> {
  const previewResponse = await request.post("/api/settlements", {
    data: { ...input, preview: true },
  });
  expect(previewResponse.status(), await previewResponse.text()).toBe(200);
  const preview = (await previewResponse.json()) as {
    eligibilityBasis: "deliveryDate" | "pickupDate";
    previewDigest: string;
  };
  expect(preview.eligibilityBasis).toMatch(/^(deliveryDate|pickupDate)$/);
  expect(preview.previewDigest).toMatch(/^v1:[a-f0-9]{64}$/);

  return request.post("/api/settlements", {
    data: {
      ...input,
      preview: false,
      expectedEligibilityBasis: preview.eligibilityBasis,
      expectedPreviewDigest: preview.previewDigest,
    },
  });
}

test.afterAll(async () => {
  await prisma?.$disconnect();
  await pool?.end();
  prisma = null;
  pool = null;
});

test.describe("Settlements history search + Status filter", () => {
  test("search narrows the history table and survives a reload", async ({ page, request }) => {
    const orgId = process.env.E2E_SEEDED_ORG_ID;
    expect(orgId, "global-setup must expose the seeded org id").toBeTruthy();

    // A dedicated driver + Draft statement so this run's row is unambiguous —
    // a fresh driver has no delivered loads in period, so the create call
    // persists a deductions-only Draft statement (0 lines, 0 payable) with a
    // name unique to this run.
    const driver = await db().driver.create({
      data: { orgId: orgId!, name: DRIVER_NAME, marginPercent: 20, type: "Company Driver" },
    });
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const res = await createDraftFromPreview(request, {
      driverId: driver.id,
      periodStart: day(-3),
      periodEnd: day(3),
    });
    expect(res.status(), await res.text()).toBe(200);

    await page.goto("/settlements");
    await expect(page.getByRole("heading", { name: "Settlements", exact: true })).toBeVisible({ timeout: 30_000 });

    const historyRow = page.getByRole("row", { name: new RegExp(DRIVER_NAME) });
    await expect(historyRow.first()).toBeVisible({ timeout: 15_000 });

    // Search narrows to just this run's row (a per-run unique token, so no
    // other statement in a persistent shared DB can match it).
    const search = page.getByRole("textbox", { name: "Search statement history" });
    await search.fill(RUN);
    await expect(page).toHaveURL(new RegExp(`hq=${RUN}`));
    await expect(historyRow.first()).toBeVisible();

    // A query that matches nothing empties the table with the filter-aware
    // empty state (not a false "No statements yet.").
    await search.fill("zzz-no-such-driver-zzz");
    await expect(page.getByText(/No statements match your search\/filters/)).toBeVisible();

    // THE regression: restore the real query, then reload — the search must
    // SURVIVE (pre-fix, the old built-in showSearch box reset to empty on
    // every remount because it was never URL-synced).
    await search.fill(RUN);
    await expect(historyRow.first()).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Settlements", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("textbox", { name: "Search statement history" })).toHaveValue(RUN);
    await expect(page.getByRole("row", { name: new RegExp(DRIVER_NAME) }).first()).toBeVisible({ timeout: 15_000 });
  });

  test("Status filter narrows the history table via ?hstatus=", async ({ page, request }) => {
    const orgId = process.env.E2E_SEEDED_ORG_ID;
    expect(orgId, "global-setup must expose the seeded org id").toBeTruthy();

    const driver = await db().driver.create({
      data: { orgId: orgId!, name: `${RUN} Status Driver`, marginPercent: 20, type: "Company Driver" },
    });
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const res = await createDraftFromPreview(request, {
      driverId: driver.id,
      periodStart: day(-3),
      periodEnd: day(3),
    });
    expect(res.status(), await res.text()).toBe(200);

    // Deep-link straight to the URL-synced search + a Status selection that
    // EXCLUDES Draft — the freshly-created statement is a Draft, so it must
    // NOT appear once "Finalized" is the only selected status.
    await page.goto(`/settlements?hq=${encodeURIComponent(`${RUN} Status`)}&hstatus=Finalized`);
    await expect(page.getByRole("heading", { name: "Settlements", exact: true })).toBeVisible({ timeout: 30_000 });

    // The Status chip reflects the restored selection from the deep link.
    await expect(page.getByRole("group", { name: "Filters" }).getByRole("button", { name: /Status/ })).toContainText("1");
    // The Draft row for this run is filtered OUT (query matches, status doesn't).
    await expect(page.getByText(/No statements match your search\/filters/)).toBeVisible({ timeout: 15_000 });
  });
});
