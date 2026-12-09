import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { TripRoutePlan } from "@/lib/trips/route-plan";
import type {
  TripBuilderCandidatesResponse,
  TripDetail,
  TripListItem,
  UnplannedFreightItem,
} from "@/lib/trips/types";

const trip: TripListItem = {
  id: "trip-responsive",
  tripNumber: "TRIP-000201",
  name: "Monday dealer run",
  status: "Ready",
  version: 3,
  driverId: "driver-1",
  truckId: "truck-1",
  trailerId: "trailer-1",
  plannedStartAt: "2026-08-24T00:00:00.000Z",
  plannedEndAt: "2026-08-24T23:59:59.000Z",
  plannedMiles: 286,
  loadCount: 2,
  stopCount: 3,
  grossCents: 185_000,
  driver: { id: "driver-1", label: "Alex Driver", status: "Active" },
  truck: { id: "truck-1", label: "T-12", status: "Active" },
  trailer: {
    id: "trailer-1",
    label: "TR-7",
    status: "Active",
    nominalVehicleCapacity: 7,
  },
  stops: [
    {
      id: "stop-1",
      sequence: 1,
      name: "Detroit auction",
      city: "Detroit",
      state: "MI",
      purpose: "Pickup",
      status: "Planned",
      appointmentStartAt: null,
      appointmentEndAt: null,
      plannedArrivalAt: null,
      actualArrivalAt: null,
      actualDepartureAt: null,
    },
    {
      id: "stop-2",
      sequence: 2,
      name: "Cleveland dealer",
      city: "Cleveland",
      state: "OH",
      purpose: "Delivery",
      status: "Planned",
      appointmentStartAt: null,
      appointmentEndAt: null,
      plannedArrivalAt: null,
      actualArrivalAt: null,
      actualDepartureAt: null,
    },
  ],
  loads: [],
  vehicleCount: 3,
  exceptionCount: 1,
  estimatedDriverPayCents: 55_500,
};

const emptyCapacity: TripDetail["capacity"] = {
  timeline: [],
  activeMovementCount: 0,
  peakOnboard: 0,
  finalOnboard: 0,
  nominalCapacity: 7,
  capacityStatus: "within",
  issues: [],
};

const tripDetail: TripDetail = {
  ...trip,
  routeSourceFingerprint: "a".repeat(64),
  startAnchor: null,
  endAnchor: null,
  actualStartAt: null,
  actualEndAt: null,
  releasedAt: null,
  driverAcknowledgedAt: null,
  allDeliveredAt: null,
  completedAt: null,
  cancelledAt: null,
  cancellationReason: null,
  movements: [],
  documents: [],
  activity: [],
  closeout: {
    hardBlockers: [],
    warnings: [],
    actualMiles: null,
    cod: { requiredCount: 0, reportedCount: 0, reportedCents: null },
    missingDocumentLoadIds: [],
  },
  capacity: emptyCapacity,
  readiness: {
    ready: true,
    checks: [],
    blockers: [],
    capacity: emptyCapacity,
    capacityOverride: "none",
    capacityPlanDigest: "e2e-fixture-digest",
    capacityOverrideStale: false,
    capacityOverrideUnauthorized: false,
  },
};

const incompleteRoute: TripRoutePlan = {
  status: "incomplete",
  tripId: trip.id,
  tripVersion: trip.version,
  sourceFingerprint: tripDetail.routeSourceFingerprint,
  points: [],
  missingPoints: [],
  reason: "not_enough_points",
  map: { publicToken: null, styleUrl: "mapbox://styles/mapbox/streets-v12" },
};

const emptyBuilderCandidates = {
  driver: {
    id: "driver-1",
    name: "Alex Driver",
    status: "Active",
    availabilityStatus: "Available",
    truckId: "truck-1",
    trailerId: "trailer-1",
  },
  pickupDate: "2026-08-24",
  loads: [],
  eligibleLoadIds: [],
  preview: {
    stops: [],
    loadCount: 0,
    vehicleCount: 0,
    capacity: emptyCapacity,
  },
  resourceConflicts: [],
} satisfies TripBuilderCandidatesResponse;

function freight(
  id: string,
  eligible: boolean,
  code: UnplannedFreightItem["eligibility"]["code"]
): UnplannedFreightItem {
  return {
    id,
    loadNumber: `LOAD-${id.toUpperCase()}`,
    customerName: "Northline Auto",
    origin: "Detroit, MI",
    destination: "Cleveland, OH",
    pickupDate: "2026-08-24T00:00:00.000Z",
    status: "Pending",
    vehicleCount: 1,
    grossCents: 72_500,
    billingHref: `/billing?load=${id}`,
    eligibility: {
      eligible,
      code,
      message: eligible
        ? "Ready to add to a Trip."
        : "This load already belongs to an active Trip.",
      moveRequired: false,
    },
  };
}

const readyFreight = freight("ready", true, "eligible");
const excludedFreight = freight("owned", false, "already_in_trip");

async function mockTripBoard(page: Page): Promise<{ analyticsRequestCount: () => number }> {
  let analyticsRequests = 0;
  await page.route("**/api/settings/trips", async (route) => route.fulfill({
    json: {
      tripsEnabled: true,
      fleetAssetsEnabled: true,
      defaultOperationsView: "trips",
      capacityOverrideRoles: ["owner", "admin", "dispatcher"],
      requirePtiForRelease: false,
      driverPayEnabled: true,
      invalidKeys: [],
    },
  }));
  await page.route("**/api/me", async (route) => route.fulfill({
    json: {
      id: "user-1",
      userId: "user-1",
      orgId: "org-a",
      email: "dispatcher@example.test",
      role: "dispatcher",
    },
  }));
  await page.route("**/api/drivers", async (route) => route.fulfill({
    json: [{
      id: "driver-1",
      name: "Alex Driver",
      status: "Active",
      type: null,
      marginPercent: 30,
      phone: null,
      email: null,
      licenseNumber: null,
      truckNumber: null,
      truckId: "truck-1",
      trailerId: "trailer-1",
      truck: null,
      trailer: null,
      weeklyCarCapacity: null,
      codSettlementPolicy: null,
    }],
  }));
  await page.route("**/api/fleet**", async (route) => route.fulfill({
    json: {
      trucks: [{ id: "truck-1", label: "T-12", status: "Active" }],
      trailers: [{ id: "trailer-1", label: "TR-7", status: "Active" }],
    },
  }));
  await page.route("**/api/trips/unplanned", async (route) => route.fulfill({
    json: { items: [readyFreight, excludedFreight], eligibleCount: 1 },
  }));
  await page.route("**/api/trips/pilot", async (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, json: { recorded: true } });
    }
    return route.fulfill({
      json: {
        status: "collecting",
        windowStart: "2026-08-24T00:00:00.000Z",
        windowEnd: "2026-09-21T00:00:00.000Z",
        observedThrough: "2026-08-24T00:00:00.000Z",
        daysObserved: 1,
        medianLoadsPerTrip: 2,
        adoption: 1,
        multiLoadDriverDays: 1,
        tripDriverDays: 1,
        tripBoardUserDays: 1,
        dispatchWeekUserDays: 0,
        revertedToWeekBoard: false,
        failures: [],
      },
    });
  });
  await page.route("**/api/trips/analytics**", async (route) => {
    analyticsRequests += 1;
    return route.fulfill({ json: {
      scope: {
        tripCount: 1,
        activeTripCount: 1,
        completedTripCount: 0,
        confirmedTripCount: 1,
        loadCount: 2,
        vehicleCount: 3,
        vehicleEligibleTripCount: 1,
        vehicleCoveredTripCount: 1,
      },
      money: {
        tripGrossCents: 185_000,
        confirmedTripPayCents: 55_500,
        confirmedContributionCents: 129_500,
        grossPerLoadCents: 92_500,
        grossPerVehicleCents: 61_667,
      },
      service: {
        averageDwellMinutes: null,
        dwellMeasuredStopCount: 0,
        departedStopCount: 0,
        pickup: { rateBps: null, measuredCount: 0, commitmentCount: 0 },
        delivery: { rateBps: null, measuredCount: 0, commitmentCount: 0 },
      },
      workflow: { awaitingCloseCount: 0, awaitingSettlementCount: 0 },
      equipment: { trucks: [], trailers: [] },
    } });
  });
  await page.route("**/api/trips**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/trips/builder" && route.request().method() === "GET") {
      return route.fulfill({ json: emptyBuilderCandidates });
    }
    if (pathname === "/api/trips/trip-responsive") {
      return route.fulfill({ json: tripDetail });
    }
    if (pathname === "/api/trips/trip-responsive/route-plan") {
      return route.fulfill({ json: incompleteRoute });
    }
    if (pathname !== "/api/trips") {
      return route.fallback();
    }
    return route.fulfill({ json: [trip] });
  });
  return { analyticsRequestCount: () => analyticsRequests };
}

async function saveEvidence(page: Page, filename: string): Promise<void> {
  const directory = process.env.TRIP_UX_EVIDENCE;
  if (!directory) return;
  await page.screenshot({ path: `${directory}/${filename}`, fullPage: true });
}

async function measureDocumentOverflow(page: Page) {
  return page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
    offenders: Array.from(document.body.querySelectorAll<HTMLElement>("*"))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.right > document.documentElement.clientWidth + 0.5)
      .slice(0, 12)
      .map(({ element, box }) => ({
        tag: element.tagName,
        className: element.className,
        right: box.right,
        width: box.width,
        text: element.textContent?.trim().slice(0, 80),
      })),
    containers: [document.documentElement, document.body, ...Array.from(document.body.querySelectorAll<HTMLElement>("*"))]
      .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
      .slice(0, 16)
      .map((element) => ({
        tag: element.tagName,
        className: element.className,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        overflowX: getComputedStyle(element).overflowX,
        text: element.textContent?.trim().slice(0, 80),
      })),
  }));
}

function expectNoDocumentOverflow(overflow: Awaited<ReturnType<typeof measureDocumentOverflow>>): void {
  expect(
    overflow.content,
    JSON.stringify({ offenders: overflow.offenders, containers: overflow.containers }, null, 2)
  ).toBeLessThanOrEqual(overflow.viewport);
}

async function measureShortTargets(scope: Locator): Promise<Array<{
  tag: string;
  height: number;
  text: string | undefined;
}>> {
  return scope.locator(
    'button, a[href], summary, input[type="date"], [data-slot="select-trigger"], .ant-select-selector'
  ).evaluateAll((elements) => elements.flatMap((element) => {
    const node = element as HTMLElement;
    const box = node.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || getComputedStyle(node).visibility === "hidden") return [];
    if (box.height >= 43.5) return [];
    return [{ tag: node.tagName, height: box.height, text: node.textContent?.trim().slice(0, 80) }];
  }));
}

function collectRuntimeIssues(page: Page): string[] {
  const issues: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") {
      issues.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => issues.push(`pageerror: ${error.message}`));
  return issues;
}

async function expectBottomDrawerGeometry(drawer: Locator, viewportHeight: number): Promise<void> {
  const wrapper = drawer.locator(
    "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' ant-drawer-content-wrapper ')][1]"
  );
  await expect(wrapper).toBeVisible();
  await expect.poll(async () => {
    const box = await wrapper.boundingBox();
    return box ? Math.abs(box.y + box.height - viewportHeight) : Number.POSITIVE_INFINITY;
  }).toBeLessThan(1);
  const settledBox = await wrapper.boundingBox();
  expect(settledBox).not.toBeNull();
  expect(Math.abs((settledBox?.height ?? 0) - Math.min(viewportHeight * 0.82, 720))).toBeLessThan(1);
}

async function expectModalInsideViewport(modal: Locator, viewport: { width: number; height: number }): Promise<void> {
  await expect(modal).toBeVisible();
  await expect.poll(async () => {
    const box = await modal.boundingBox();
    if (!box) return null;
    return {
      left: Math.round(box.x),
      right: Math.round(box.x + box.width),
      topInside: box.y >= -0.5,
      bottomInside: box.y + box.height <= viewport.height + 0.5,
    };
  }).toEqual({
    left: 8,
    right: viewport.width - 8,
    topInside: true,
    bottomInside: true,
  });
  const action = modal.getByRole("button", { name: "Save candidate" });
  const actionBox = await action.boundingBox();
  expect(actionBox).not.toBeNull();
  expect(actionBox?.y ?? Number.POSITIVE_INFINITY).toBeGreaterThanOrEqual(0);
  expect((actionBox?.y ?? 0) + (actionBox?.height ?? 0)).toBeLessThanOrEqual(viewport.height + 0.5);
}

test("mobile Trips keeps current work first, truthful, readable, and touchable", async ({ page }) => {
  const runtimeIssues = collectRuntimeIssues(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await mockTripBoard(page);
  await page.goto("/trips");

  const board = page.locator("[data-trip-command-board]");
  await expect(board).toBeVisible();

  const titleBox = await board.getByRole("heading", { level: 1, name: "Trips" }).boundingBox();
  expect(titleBox).not.toBeNull();
  expect(titleBox?.width).toBeGreaterThan(180);
  expect(titleBox?.height).toBeLessThan(70);

  const currentTripsBox = await board.getByRole("heading", { name: "Current Trips" }).boundingBox();
  const freightTrigger = board.getByRole("button", { name: /Review unplanned freight/ });
  const freightBox = await freightTrigger.boundingBox();
  expect(currentTripsBox).not.toBeNull();
  expect(freightBox).not.toBeNull();
  expect(currentTripsBox?.y).toBeLessThan(freightBox?.y ?? 0);

  const tripCard = board.locator('[data-slot="card"]').filter({ hasText: "TRIP-000201" });
  await expect(tripCard.getByText("Mon, Aug 24", { exact: true })).toBeVisible();
  await expect(board.getByText(/Aug 23/)).toHaveCount(0);

  await expect(board.locator('a[href="/billing?load=ready"]')).toHaveCount(0);
  await expect(board.getByRole("link", { name: "Open load" })).toHaveCount(0);
  await freightTrigger.click();
  const freightDrawer = page.getByRole("dialog", { name: "Unplanned freight" });
  await expect(freightDrawer).toBeVisible();
  await expectBottomDrawerGeometry(freightDrawer, 812);
  const readyLink = freightDrawer.getByRole("link", { name: "Open load" });
  await expect(readyLink).toHaveCount(1);
  await expect(readyLink).toHaveAttribute("href", "/billing?load=ready");
  await expect(freightDrawer.getByText("This load already belongs to an active Trip.")).toBeHidden();
  await freightDrawer.getByText("1 excluded from planning").click();
  await expect(freightDrawer.getByText("This load already belongs to an active Trip.")).toBeVisible();
  await expect(freightDrawer.getByRole("link", { name: "Open", exact: true })).toHaveAttribute(
    "href",
    "/billing?load=owned"
  );
  expect(await measureShortTargets(freightDrawer)).toEqual([]);
  await freightDrawer.getByRole("button", { name: "Close" }).click();
  await expect(freightDrawer).toHaveCount(0);

  const undersizedText = await board.locator("*").evaluateAll((elements) => elements.flatMap((element) => {
    const node = element as HTMLElement;
    const style = getComputedStyle(node);
    const visible = node.getClientRects().length > 0
      && style.visibility !== "hidden"
      && style.display !== "none"
      && Number(style.opacity) !== 0;
    const hasDirectText = Array.from(node.childNodes).some(
      (child) => child.nodeType === Node.TEXT_NODE && Boolean(child.textContent?.trim())
    );
    const fontSize = Number.parseFloat(style.fontSize);
    if (!visible || !hasDirectText || fontSize >= 12) return [];
    return [{ tag: node.tagName, fontSize, text: node.textContent?.trim().slice(0, 80) }];
  }));
  expect(undersizedText).toEqual([]);

  expect(await measureShortTargets(board)).toEqual([]);

  await board.getByRole("button", { name: "Plan Trip" }).click();
  const builderDrawer = page.getByRole("dialog", { name: "Build a profitable driver-day" });
  await expect(builderDrawer).toBeVisible();
  await expect.poll(async () => {
    const box = await builderDrawer.boundingBox();
    return box ? { left: Math.round(box.x), right: Math.round(box.x + box.width) } : null;
  }).toEqual({ left: 0, right: 375 });
  await builderDrawer.getByRole("button", { name: "Close Trip builder" }).click();

  await board.getByRole("button", { name: "Open Trip" }).click();
  const detailDrawer = page.getByRole("dialog", { name: trip.tripNumber });
  await expect(detailDrawer).toBeVisible();
  await expect.poll(async () => {
    const box = await detailDrawer.boundingBox();
    return box ? { left: Math.round(box.x), right: Math.round(box.x + box.width) } : null;
  }).toEqual({ left: 0, right: 375 });
  await detailDrawer.getByRole("button", { name: "Close Trip details" }).click();

  expectNoDocumentOverflow(await measureDocumentOverflow(page));
  expect(runtimeIssues).toEqual([]);
  await saveEvidence(page, "trips-mobile-after.png");
});

test("Trip workspaces stay edge-aligned at compact portrait and phone landscape sizes", async ({ page }) => {
  const runtimeIssues = collectRuntimeIssues(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await mockTripBoard(page);
  await page.goto("/trips");

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 667, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    const board = page.locator("[data-trip-command-board]");
    await expect(board).toBeVisible();

    await board.getByRole("button", { name: "Plan Trip" }).click();
    const builderDrawer = page.getByRole("dialog", { name: "Build a profitable driver-day" });
    await expect(builderDrawer).toBeVisible();
    await expect.poll(async () => {
      const box = await builderDrawer.boundingBox();
      return box ? { left: Math.round(box.x), right: Math.round(box.x + box.width) } : null;
    }).toEqual({ left: 0, right: viewport.width });
    await builderDrawer.getByRole("combobox", { name: "Driver" }).click();
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")
      .filter({ hasText: "Alex Driver" })
      .click();
    await builderDrawer.getByRole("button", { name: "Save candidate" }).click();
    const candidateModal = page.getByRole("dialog", { name: "Save outside freight" });
    await expectModalInsideViewport(candidateModal, viewport);
    await clickAntDialogButton(candidateModal, "Cancel");
    await builderDrawer.getByRole("button", { name: "Close Trip builder" }).click();

    await board.getByRole("button", { name: "Open Trip" }).first().click();
    const detailDrawer = page.getByRole("dialog", { name: trip.tripNumber });
    await expect(detailDrawer).toBeVisible();
    await expect.poll(async () => {
      const box = await detailDrawer.boundingBox();
      return box ? { left: Math.round(box.x), right: Math.round(box.x + box.width) } : null;
    }).toEqual({ left: 0, right: viewport.width });
    await detailDrawer.getByRole("button", { name: "Close Trip details" }).click();

    await board.getByRole("button", { name: /Review unplanned freight/ }).click();
    const freightDrawer = page.getByRole("dialog", { name: "Unplanned freight" });
    await expect(freightDrawer).toBeVisible();
    await expectBottomDrawerGeometry(freightDrawer, viewport.height);
    expect(await measureShortTargets(freightDrawer)).toEqual([]);
    await freightDrawer.getByRole("button", { name: "Close" }).click();

    expectNoDocumentOverflow(await measureDocumentOverflow(page));
  }

  expect(runtimeIssues).toEqual([]);
});

test("desktop Trips shows the active work in the first viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const api = await mockTripBoard(page);
  await page.goto("/trips");

  const board = page.locator("[data-trip-command-board]");
  const currentTripsBox = await board.getByRole("heading", { name: "Current Trips" }).boundingBox();
  const tripCardBox = await board.locator('[data-slot="card"]').filter({ hasText: "TRIP-000201" }).boundingBox();
  expect(currentTripsBox).not.toBeNull();
  expect(tripCardBox).not.toBeNull();
  expect(currentTripsBox?.y).toBeLessThan(720);
  expect(tripCardBox?.y).toBeLessThan(720);

  const analyticsHeading = board.getByRole("heading", { name: "Trip performance" });
  await expect(analyticsHeading).toBeHidden();
  await expect(board.getByText("View", { exact: true })).toBeVisible();
  expect(api.analyticsRequestCount()).toBe(0);
  await board.getByText("Performance and pilot", { exact: true }).click();
  await expect(analyticsHeading).toBeVisible();
  await expect(board.getByText("Hide", { exact: true })).toBeVisible();
  await expect.poll(api.analyticsRequestCount).toBe(1);
  await saveEvidence(page, "trips-desktop-after.png");
});

test("tablet Trips preserves the narrow-screen work order without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await mockTripBoard(page);
  await page.goto("/trips");

  const board = page.locator("[data-trip-command-board]");
  const currentTripsBox = await board.getByRole("heading", { name: "Current Trips" }).boundingBox();
  const freightBox = await board.getByRole("heading", { name: "Unplanned freight" }).boundingBox();
  expect(currentTripsBox).not.toBeNull();
  expect(freightBox).not.toBeNull();
  expect(currentTripsBox?.y).toBeLessThan(freightBox?.y ?? 0);

  expectNoDocumentOverflow(await measureDocumentOverflow(page));
  await saveEvidence(page, "trips-tablet-after.png");
});
