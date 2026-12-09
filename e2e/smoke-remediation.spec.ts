import { test, expect, db } from "./fixtures";
import type { Load } from "@/lib/hooks/load-types";

const vehicles = [
  { vehicleInfo: "2023 Toyota Camry QA", rawVin: "1HGCM82633A004356", vehicleType: "Sedan", vehicleColor: "Black", vehicleWeight: "3,400 lb", vehicleDimensions: "193 x 72 x 57 in", vehicleLotNumber: "QA-LOT-01" },
  { vehicleInfo: "2024 Honda Accord QA", rawVin: "1HGCM82633A004357", vehicleType: "Sedan", vehicleColor: "Silver", vehicleWeight: "3,300 lb", vehicleDimensions: "196 x 73 x 57 in", vehicleLotNumber: "QA-LOT-02" },
];

test("create → scalar edits → reload preserves instructions and both complete vehicles", async ({ isolatedContext }) => {
  const api = isolatedContext.request;
  const created = await api.post("/api/loads", { data: {
    customerName: "QA preservation", loadNumber: "SMOKE-PRESERVE", origin: "Dallas, TX", destination: "Austin, TX",
    paymentMethod: "BILL", pickupDate: "2026-09-14", deliveryDate: "2026-09-15",
    specialInstructions: "QA ONLY. Gate QA-8642. Call nobody.", schemaVersion: 2,
    vehicles, declaredVehicleCount: 2, financials: { grossRate: "101.235", driverPay: 0 },
  } });
  expect(created.status(), await created.text()).toBe(200);
  const { id } = await created.json() as { id: string };
  const read = async () => {
    const response = await api.get("/api/loads");
    expect(response.status()).toBe(200);
    return (await response.json() as Load[]).find((load) => load.id === id)!;
  };
  const initial = await read();
  expect(initial.financials?.grossRate).toBe(10124);
  expect(initial.order?.vehicles).toHaveLength(2);
  initial.order?.vehicles.forEach((vehicle, index) => expect(vehicle).toMatchObject(vehicles[index]));
  for (const patch of [{ additionalNotes: "Internal only" }, { distanceMiles: 201 }, { status: "InTransit" }]) {
    const update = await api.put("/api/loads", { data: { id, ...patch } });
    expect(update.status(), await update.text()).toBe(200);
    const reloaded = await read();
    expect(reloaded.specialInstructions).toBe(initial.specialInstructions);
    expect(reloaded.order?.vehicles).toEqual(initial.order?.vehicles);
  }
  const page = await isolatedContext.newPage();
  await page.goto(`/dispatch?mode=table&view=all&q=SMOKE-PRESERVE&load=${id}`);
  await expect(page.getByText("QA ONLY. Gate QA-8642. Call nobody.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("QA ONLY. Gate QA-8642. Call nobody.", { exact: true })).toBeVisible();
});

test("server refuses duplicate VINs and inverted dates; explicit date clearing remains valid", async ({ isolatedContext, seeded }) => {
  const api = isolatedContext.request;
  const base = { customerName: "QA boundaries", origin: "Dallas, TX", destination: "Austin, TX", grossRate: 100 };
  const duplicate = await api.post("/api/loads", { data: { ...base, vehicles: [vehicles[0], vehicles[0]], declaredVehicleCount: 2 } });
  expect(duplicate.status()).toBe(400);
  const inverted = await api.post("/api/loads", { data: { ...base, pickupDate: "2026-09-20", deliveryDate: "2026-09-19" } });
  expect(inverted.status()).toBe(400);
  const load = await db().load.create({ data: { orgId: seeded.orgId, customerName: "QA dates", origin: "Dallas, TX", destination: "Austin, TX", status: "Pending", pickupDate: new Date("2026-09-18"), deliveryDate: new Date("2026-09-19") } });
  expect((await api.put("/api/loads", { data: { id: load.id, pickupDate: "2026-09-20" } })).status()).toBe(400);
  expect((await api.put("/api/loads", { data: { id: load.id, pickupDate: "2026-09-20", deliveryDate: null } })).status()).toBe(200);
  expect((await db().load.findUniqueOrThrow({ where: { id: load.id } })).deliveryDate).toBeNull();
});

test("search explains no matches and account control fits 320px", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.goto("/dispatch?mode=table&view=all&q=NO-SUCH-SMOKE-LOAD");
  await expect(page.getByText("No loads match your search", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  const account = page.getByRole("button", { name: "Account menu", exact: true });
  await expect(account).toBeVisible();
  const bounds = await account.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await account.click();
  await expect(page.getByRole("menu")).toBeVisible();
});

test("global driver search changes the exact profile even on the Drivers route", async ({ isolatedContext, seeded }) => {
  const driver = await db().driver.create({ data: { orgId: seeded.orgId, name: "QA Exact Driver", marginPercent: 20 } });
  const page = await isolatedContext.newPage();
  await page.goto("/drivers");
  await expect(page.getByRole("textbox", { name: "Search drivers" })).toBeVisible();
  await page.getByRole("button", { name: "Open command palette" }).click();
  await page.getByPlaceholder("Search pages, loads, brokers, drivers…").fill(driver.name);
  await page.getByRole("option").filter({ hasText: driver.name }).click();
  await expect(page).toHaveURL(new RegExp(`driver=${driver.id}`));
  await expect(page.getByRole("textbox", { name: "Search drivers" })).toHaveValue(driver.name);
  await expect(page.locator('[aria-current="true"]').filter({ hasText: driver.name })).toBeVisible();
});

test("retirement explains assignment blockers and retired units have one status", async ({ isolatedContext, seeded }) => {
  await db().orgConfig.upsert({ where: { orgId_key: { orgId: seeded.orgId, key: "fleetAssets.enabled" } }, create: { orgId: seeded.orgId, key: "fleetAssets.enabled", value: "true" }, update: { value: "true" } });
  const truck = await db().truck.create({ data: { orgId: seeded.orgId, unitNumber: "QA-RETIRE" } });
  const driver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: "Test Driver" } });
  await db().driver.update({ where: { id: driver.id }, data: { truckId: truck.id } });
  const page = await isolatedContext.newPage();
  await page.goto(`/fleet/truck/${truck.id}`);
  await expect(page.getByText("No expiry alerts", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retire", exact: true }).click();
  await page.getByRole("button", { name: "Retire unit", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Unassign the drivers" })).toBeVisible();
  expect((await db().truck.findUniqueOrThrow({ where: { id: truck.id } })).archivedAt).toBeNull();
  await db().driver.update({ where: { id: driver.id }, data: { truckId: null } });
  await page.getByRole("button", { name: "Retire", exact: true }).click();
  await page.getByRole("button", { name: "Retire unit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await expect(page.getByText("Active", { exact: true })).toHaveCount(0);
});
