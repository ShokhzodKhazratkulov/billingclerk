/**
 * Helpers for e2e/claims-journey.spec.ts (kept separate for the LOC ceiling
 * and so tree 3's seed-cargo-claim journey can reuse the SAME signed-
 * inspection + marks seed — coordinator addendum 2, C-17 for fixtures).
 *
 * Seeding goes through the Playwright process's OWNER Prisma client (db()
 * from e2e/fixtures.ts), the load-inspection.spec.ts idiom in reverse: the
 * app never lets a test create a signed inspection through a route, so the
 * fixture stamps pickupSignedAt/deliverySignedAt + status directly.
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";

export interface SeededClaimEvidence {
  loadId: string;
  loadNumber: string;
  orderId: string;
  vehicleId: string;
  vin: string;
  inspectionId: string;
  pickupMarkIds: [string, string];
  deliveryMarkId: string;
}

/** A load with its own Order + Vehicle and a fully signed inspection carrying
 *  two Pickup marks and one Delivery mark. */
export async function seedSignedInspectionWithMarks(
  prisma: PrismaClient,
  orgId: string,
  run: string,
  options: { driverId: string; customerName?: string }
): Promise<SeededClaimEvidence> {
  const vin = "1HGCM82633A004352";
  const loadNumber = `CLM-E2E-${run}`;
  const order = await prisma.order.create({
    data: { orgId, externalOrderId: `EXT-${run}`, customerName: options.customerName ?? `${run} Broker`, origin: "Dallas, TX", destination: "Austin, TX" },
  });
  const load = await prisma.load.create({
    data: {
      orgId,
      orderId: order.id,
      customerName: options.customerName ?? `${run} Broker`,
      loadNumber,
      origin: "Dallas, TX",
      destination: "Austin, TX",
      status: "Delivered",
      vehicleInfo: "2021 Honda Accord",
      vin,
      driverId: options.driverId,
    },
  });
  const vehicle = await prisma.vehicle.create({
    data: { orgId, orderId: order.id, assignedLoadId: load.id, position: 1, rawVin: vin, normalizedVin: vin, vehicleInfo: "2021 Honda Accord", source: "manual" },
  });
  const inspection = await prisma.loadInspection.create({
    data: {
      orgId,
      loadId: load.id,
      orderId: order.id,
      vehicleId: vehicle.id,
      status: "Completed",
      pickupSignedAt: new Date("2026-08-20T10:00:00.000Z"),
      deliverySignedAt: new Date("2026-08-22T15:00:00.000Z"),
      consignorName: "E2E Consignor",
      consigneeName: "E2E Consignee",
    },
  });
  const [p1, p2, d1] = await Promise.all([
    prisma.inspectionDamage.create({ data: { orgId, inspectionId: inspection.id, phase: "Pickup", code: "S", area: "Hood", view: "left", x: 0.3, y: 0.4 } }),
    prisma.inspectionDamage.create({ data: { orgId, inspectionId: inspection.id, phase: "Pickup", code: "D", area: "Rear panel", view: "left", x: 0.8, y: 0.5 } }),
    prisma.inspectionDamage.create({ data: { orgId, inspectionId: inspection.id, phase: "Delivery", code: "MD", area: "Left front door", view: "left", x: 0.45, y: 0.55 } }),
  ]);
  return { loadId: load.id, loadNumber, orderId: order.id, vehicleId: vehicle.id, vin, inspectionId: inspection.id, pickupMarkIds: [p1.id, p2.id], deliveryMarkId: d1.id };
}

/** SAF-6's canonical fixture name. It deliberately delegates to the exact
 * claim-journey seed instead of growing a second, subtly different signed
 * inspection shape (C-17 fixture drift). */
export const seedSignedInspectionWithDeliveryDamage =
  seedSignedInspectionWithMarks;

/** Children-first teardown of everything a claims journey creates for `orgId`
 *  — the claim FKs RESTRICT Load/Vehicle/LoadInspection, so this must run
 *  BEFORE the seeded-fixture org teardown (the compliance journey's lesson). */
export async function teardownClaimRows(prisma: PrismaClient, orgId: string): Promise<void> {
  await prisma.$executeRaw`DELETE FROM "ClaimCost" WHERE "orgId" = ${orgId}`;
  await prisma.$executeRaw`DELETE FROM "ClaimDamageLink" WHERE "orgId" = ${orgId}`;
  await prisma.$executeRaw`DELETE FROM "Claim" WHERE "orgId" = ${orgId}`;
  await prisma.$executeRaw`DELETE FROM "AppConfig" WHERE key LIKE ${`claim_seq:%:${orgId}`}`;
}

export async function teardownSeededInspection(prisma: PrismaClient, seeded: SeededClaimEvidence): Promise<void> {
  await prisma.inspectionToken.deleteMany({ where: { inspectionId: seeded.inspectionId } });
  await prisma.inspectionDamage.deleteMany({ where: { inspectionId: seeded.inspectionId } });
  await prisma.inspectionPhoto.deleteMany({ where: { inspectionId: seeded.inspectionId } });
  await prisma.loadInspection.deleteMany({ where: { id: seeded.inspectionId } });
}

export function selectKitOption(page: Page, trigger: Locator, optionText: RegExp | string): Promise<void> {
  return (async () => {
    await trigger.click();
    await page.locator(".ant-select-dropdown:visible .ant-select-item-option, [role=option]:visible").filter({ hasText: optionText }).first().click();
  })();
}

export async function expectToast(page: Page, text: string | RegExp): Promise<void> {
  await expect(page.getByText(text).first()).toBeVisible({ timeout: 10_000 });
}
