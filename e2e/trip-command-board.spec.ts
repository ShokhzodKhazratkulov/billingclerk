import { expect, test } from "@playwright/test";
import type { TripListItem } from "@/lib/trips/types";

const baseTrip: Omit<TripListItem, "id" | "tripNumber" | "status" | "version" | "exceptionCount"> = {
  name: null,
  plannedStartAt: "2026-08-21T12:00:00.000Z",
  plannedEndAt: "2026-08-21T20:00:00.000Z",
  plannedMiles: 312,
  loadCount: 3,
  stopCount: 4,
  grossCents: 250625,
  driverId: "driver-1",
  truckId: "truck-1",
  trailerId: "trailer-1",
  driver: { id: "driver-1", label: "Alex Driver", status: "Active" },
  truck: { id: "truck-1", label: "T-12", status: "Active" },
  trailer: { id: "trailer-1", label: "TR-7", status: "Active", nominalVehicleCapacity: 7 },
  stops: [
    { id: "stop-1", sequence: 1, name: "Detroit auction", city: "Detroit", state: "MI", purpose: "Pickup", status: "Planned", appointmentStartAt: null, appointmentEndAt: null, plannedArrivalAt: null, actualArrivalAt: null, actualDepartureAt: null },
    { id: "stop-2", sequence: 2, name: "Cleveland dealer", city: "Cleveland", state: "OH", purpose: "Delivery", status: "Planned", appointmentStartAt: null, appointmentEndAt: null, plannedArrivalAt: null, actualArrivalAt: null, actualDepartureAt: null },
  ],
  loads: [],
  vehicleCount: 3,
  estimatedDriverPayCents: 70175,
};

test("dispatcher makes all four command-board decisions without opening Trip detail", async ({ page }) => {
  let trips: TripListItem[] = [
    { ...baseTrip, id: "trip-ready", tripNumber: "TRIP-000101", status: "Ready", version: 4, exceptionCount: 2 },
    { ...baseTrip, id: "trip-plan", tripNumber: "TRIP-000102", status: "Planning", version: 2, exceptionCount: 0 },
  ];

  await page.route("**/api/settings/trips", async (route) => route.fulfill({ json: {
    tripsEnabled: true,
    fleetAssetsEnabled: true,
    defaultOperationsView: "trips",
    capacityOverrideRoles: ["owner", "admin", "dispatcher"],
    requirePtiForRelease: false,
    driverPayEnabled: true,
    invalidKeys: [],
  } }));
  await page.route("**/api/me", async (route) => route.fulfill({ json: {
    id: "user-1", userId: "user-1", orgId: "org-a", email: "dispatcher@example.test", role: "dispatcher",
  } }));
  await page.route("**/api/drivers", async (route) => route.fulfill({ json: [
    { id: "driver-1", name: "Alex Driver", status: "Active", type: null, marginPercent: 30, phone: null, email: null, licenseNumber: null, truckNumber: null, truckId: null, trailerId: null, truck: null, trailer: null, weeklyCarCapacity: null, codSettlementPolicy: null },
    { id: "driver-2", name: "Jordan Driver", status: "Active", type: null, marginPercent: 30, phone: null, email: null, licenseNumber: null, truckNumber: null, truckId: null, trailerId: null, truck: null, trailer: null, weeklyCarCapacity: null, codSettlementPolicy: null },
  ] }));
  await page.route("**/api/fleet**", async (route) => route.fulfill({ json: { trucks: [], trailers: [] } }));
  await page.route("**/api/trips/unplanned", async (route) => route.fulfill({ json: { items: [], eligibleCount: 0 } }));
  await page.route("**/api/trips/pilot", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 201, json: { recorded: true } });
    return route.fulfill({ json: {
      status: "collecting", windowStart: "2026-08-21T12:00:00.000Z", windowEnd: "2026-09-18T12:00:00.000Z",
      observedThrough: "2026-08-21T12:00:00.000Z", daysObserved: 1, medianLoadsPerTrip: 3,
      adoption: 1, multiLoadDriverDays: 1, tripDriverDays: 1, tripBoardUserDays: 1,
      dispatchWeekUserDays: 0, revertedToWeekBoard: false, failures: [],
    } });
  });
  await page.route("**/api/trips/trip-ready/release", async (route) => {
    trips = trips.map((trip) => trip.id === "trip-ready" ? { ...trip, status: "Released", version: 5 } : trip);
    return route.fulfill({ json: { tripId: "trip-ready", tripNumber: "TRIP-000101", status: "Released", version: 5, effect: "released" } });
  });
  await page.route("**/api/trips/trip-plan/assignment", async (route) => {
    const body = route.request().postDataJSON() as { driverId: string | null };
    trips = trips.map((trip) => trip.id === "trip-plan" ? {
      ...trip,
      driverId: body.driverId,
      driver: body.driverId === "driver-2" ? { id: "driver-2", label: "Jordan Driver", status: "Active" } : null,
      version: 3,
    } : trip);
    return route.fulfill({ json: { tripId: "trip-plan", tripNumber: "TRIP-000102", status: "Planning", version: 3, effect: "resources_assigned" } });
  });
  await page.route("**/api/trips**", async (route) => {
    if (new URL(route.request().url()).pathname !== "/api/trips") return route.fallback();
    return route.fulfill({ json: trips });
  });

  await page.goto("/trips");
  const readyCard = page.locator('[data-slot="card"]').filter({ hasText: "TRIP-000101" });
  await expect(readyCard.getByText("2 exceptions")).toBeVisible();
  await expect(readyCard.getByText("$2,506.25")).toBeVisible();
  await expect(readyCard.getByText("$701.75")).toBeVisible();
  await readyCard.getByRole("button", { name: "Release to driver" }).click();
  await expect(readyCard.getByRole("button", { name: "Release to driver" })).toHaveCount(0);

  const planningCard = page.locator('[data-slot="card"]').filter({ hasText: "TRIP-000102" });
  await planningCard.getByLabel("Reassign driver for TRIP-000102").click();
  await page.getByText("Jordan Driver", { exact: true }).last().click();
  await expect(planningCard.getByText("Jordan Driver", { exact: true }).first()).toBeVisible();
  await expect(page).not.toHaveURL(/(?:\?|&)trip=/);
});

test("owner can enable installed Trip pay from Company settings", async ({ page }) => {
  let settings = {
    tripsEnabled: false,
    fleetAssetsEnabled: false,
    defaultOperationsView: "dispatch" as const,
    capacityOverrideRoles: [] as string[],
    requirePtiForRelease: false,
    driverPayEnabled: false,
    invalidKeys: [] as string[],
  };
  let submittedPatch: unknown;

  await page.route("**/api/me", async (route) => route.fulfill({ json: {
    id: "user-owner", userId: "user-owner", orgId: "org-a",
    email: "owner@example.test", role: "owner",
  } }));
  await page.route("**/api/org", async (route) => route.fulfill({ json: {
    id: "org-a", name: "Haulspan Test Carrier", logoKey: null,
    usDot: null, mcNumber: null, address: null, phone: null, remitTo: null,
  } }));
  await page.route("**/api/settings/settlement-policy", async (route) => route.fulfill({ json: {
    orgPolicy: "off",
    eligibilityBasis: "pickupDate",
    drivers: [],
  } }));
  await page.route("**/api/settings/trips", async (route) => {
    if (route.request().method() === "PATCH") {
      submittedPatch = route.request().postDataJSON();
      settings = { ...settings, ...(submittedPatch as Partial<typeof settings>) };
    }
    return route.fulfill({ json: settings });
  });

  await page.goto("/settings?tab=company");
  const paySwitch = page.getByRole("switch", { name: "Trip-based driver pay" });
  await expect(paySwitch).toBeVisible();
  await expect(paySwitch).toBeEnabled();
  await expect(paySwitch).not.toBeChecked();

  await paySwitch.click();

  await expect.poll(() => submittedPatch).toEqual({ driverPayEnabled: true });
  await expect(paySwitch).toBeChecked();
});
