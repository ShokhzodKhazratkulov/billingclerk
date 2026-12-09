/**
 * Audit #19 (second half) — /accept-invite is PUBLIC (no session) and renders
 * distinct pre-OAuth copy per invitation-token state, fetched client-side from
 * GET /api/invitations/validate. A "valid" invite can't complete signup in e2e
 * (real Google OAuth), so this spec asserts the PRE-OAuth RENDER per state —
 * the real regression surface named in the audit finding.
 *
 * Seeding follows the e2e/settlement-races.spec.ts Prisma-7 adapter pattern
 * (pg.Pool + PrismaPg, NOT bare `new PrismaClient()` — see seed.ts's own
 * comment on why Prisma 7 needs the adapter) against the ALREADY-seeded org
 * from global-setup (E2E_SEEDED_ORG_ID). No new seeding mechanism invented.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { test, expect } from "@playwright/test";

const RUN = `INVITE-${Date.now().toString(36)}`;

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

const tokens = {
  valid: `e2e-valid-${RUN}`,
  used: `e2e-used-${RUN}`,
  expired: `e2e-expired-${RUN}`,
};

test.describe("Accept-invite pre-OAuth render (audit #19)", () => {
  test.beforeAll(async () => {
    const future = new Date(Date.now() + 86_400_000);
    const past = new Date(Date.now() - 86_400_000);
    await db().invitation.createMany({
      data: [
        {
          email: `${RUN}-valid@example.test`,
          orgId: orgId(),
          role: "dispatcher",
          invitedBy: "e2e@example.test",
          token: tokens.valid,
          expiresAt: future,
          acceptedAt: null,
        },
        {
          email: `${RUN}-used@example.test`,
          orgId: orgId(),
          role: "dispatcher",
          invitedBy: "e2e@example.test",
          token: tokens.used,
          expiresAt: future,
          acceptedAt: new Date(),
        },
        {
          email: `${RUN}-expired@example.test`,
          orgId: orgId(),
          role: "dispatcher",
          invitedBy: "e2e@example.test",
          token: tokens.expired,
          expiresAt: past,
          acceptedAt: null,
        },
      ],
    });
  });

  test.afterAll(async () => {
    await db().invitation.deleteMany({ where: { token: { in: Object.values(tokens) } } });
    await prisma?.$disconnect();
    await pool?.end();
    prisma = null;
    pool = null;
  });

  test("valid token → 'You've been invited' + Continue with Google button", async ({ page }) => {
    await page.goto(`/accept-invite?token=${tokens.valid}`);
    await expect(page.getByRole("heading", { name: "You've been invited" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  });

  test("used token → 'Invitation already used'", async ({ page }) => {
    await page.goto(`/accept-invite?token=${tokens.used}`);
    await expect(page.getByRole("heading", { name: "Invitation already used" })).toBeVisible();
  });

  test("expired token → 'This invitation has expired'", async ({ page }) => {
    await page.goto(`/accept-invite?token=${tokens.expired}`);
    await expect(page.getByRole("heading", { name: "This invitation has expired" })).toBeVisible();
  });

  test("no token → 'Invalid invitation link' (missing copy)", async ({ page }) => {
    await page.goto("/accept-invite");
    await expect(page.getByRole("heading", { name: "Invalid invitation link" })).toBeVisible();
  });
});
