import {
  expect,
  type Page,
  type Request as PlaywrightRequest,
  type Route,
} from "@playwright/test";
import { addDaysUTC, toDayStringUTC } from "../src/lib/date-utils";
import {
  PHOTO_ANGLES,
  type InspectionPhase,
} from "../src/lib/inspection-shared";
import type { StatementVM } from "../src/lib/statement";
import { TMA_INIT_DATA } from "./tma-ui-harness";

export const PHOTO_DELETE_ERROR = "Fixture photo delete failed";
export const PICKUP_SIGNATURE_NAME = "Zoë Łukasz";
export const SIGNATURE_NAME_A = "Jordan A";
export const SIGNATURE_NAME_B = "Jordan B";
export const TMA_FIXTURE_NOW = "2026-07-24T12:00:00.000Z";

export interface PlacedDamageRequest {
  area: string | null;
  code: string;
  note: string | null;
  token: string;
  view: string;
  x: number;
  y: number;
}

export interface ApiRecorder {
  deletedDamageIds: string[];
  photoDeleteAttempts: number;
  placedDamageRequests: PlacedDamageRequest[];
  signRequests: Array<{
    driverSignatureBytes: number | null;
    driverSignatureType: string | null;
    partyName: string;
    partySignatureBytes: number;
    partySignatureType: string;
    phase: InspectionPhase;
    token: string;
  }>;
  vehicleScopedLoadReads: number;
}

export interface MockTmaApiOptions {
  inspectionPhase?: InspectionPhase;
}

const me = {
  role: "driver",
  driverName: "Alex Rivera",
  orgName: "Northstar Auto Transport",
};

function dayFromToday(offset: number): string {
  return toDayStringUTC(addDaysUTC(new Date(TMA_FIXTURE_NOW), offset));
}

function inspection(
  status: string,
  pickupSignedAt: string | null,
  deliverySignedAt: string | null
) {
  return { status, pickupSignedAt, deliverySignedAt };
}

function listLoad({
  id,
  loadNumber,
  status,
  promisedDeliveryDate,
  deliveryDate = null,
}: {
  id: string;
  loadNumber: string;
  status: string;
  promisedDeliveryDate: string;
  deliveryDate?: string | null;
}) {
  return {
    id,
    loadNumber,
    status,
    origin: "Atlanta, GA",
    destination: "Nashville, TN",
    pickupDate: dayFromToday(-1),
    deliveryDate,
    promisedDeliveryDate,
    vehicleInfo: "2024 Porsche Macan",
    vehicleColor: "Chalk",
    vehicleType: "SUV",
    vin: `VIN-${loadNumber}`,
    delayReason: null,
    // Money in integer cents, mirroring the real response. BC-4003 is the COD
    // fixture so the loud collect-cash treatment has live coverage; the others
    // are billed, where codAmountCents must stay null.
    driverPayCents: 84_000,
    codAmountCents: loadNumber === "BC-4003" ? 120_000 : null,
    isCod: loadNumber === "BC-4003",
    inspection:
      status === "Delivered"
        ? inspection("PickupSigned", dayFromToday(-1), null)
        : inspection("Draft", null, null),
  };
}

const loads = {
  loads: [
    listLoad({
      id: "load-today",
      loadNumber: "BC-4001",
      status: "InTransit",
      promisedDeliveryDate: dayFromToday(0),
    }),
    listLoad({
      id: "load-overdue",
      loadNumber: "BC-4002",
      status: "InTransit",
      promisedDeliveryDate: dayFromToday(-2),
    }),
    listLoad({
      id: "load-future",
      loadNumber: "BC-4003",
      status: "Pending",
      promisedDeliveryDate: dayFromToday(3),
    }),
    listLoad({
      id: "load-delivered",
      loadNumber: "BC-4004",
      status: "Delivered",
      promisedDeliveryDate: dayFromToday(-1),
      deliveryDate: dayFromToday(0),
    }),
  ],
};

const loadDetail = {
  load: {
    id: "load-delivered",
    loadNumber: "BC-4004",
    status: "Delivered",
    origin: "Atlanta Vehicle Exchange",
    destination: "Nashville Motor Center",
    originAddress: "1230 Fulton Industrial Blvd, Atlanta, GA 30336",
    destinationAddress: "840 Freightliner Dr, Nashville, TN 37210",
    pickupDate: dayFromToday(-1),
    deliveryDate: dayFromToday(0),
    promisedDeliveryDate: dayFromToday(0),
    vehicleInfo: "2024 Porsche Macan",
    vehicleColor: "Chalk",
    vehicleType: "SUV",
    vin: "WP1AA2A50RLB40040",
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: null,
    customerName: "Apex Remarketing",
    delayReason: null,
    delayedAt: null,
  },
  vehicles: [
    {
      id: "vehicle-4004",
      position: 1,
      vehicleInfo: "2024 Porsche Macan",
      rawVin: "WP1AA2A50RLB40040",
      vehicleColor: "Chalk",
    },
  ],
  inspection: {
    id: "inspection-4004",
    status: "PickupSigned",
    pickupSignedAt: `${dayFromToday(-1)}T14:25:00.000Z`,
    deliverySignedAt: null,
    photoCounts: { Pickup: 8, Delivery: 0 },
    damageCounts: { Pickup: 1, Delivery: 2 },
  },
  latestCheckinAt: null,
};

const inspectionPhotos = PHOTO_ANGLES.map((angle, index) => ({
  id: `photo-${index + 1}`,
  caption: `Fixture ${angle} photo`,
  angle,
}));

const inspectionState = {
  state: "active",
  phase: "Delivery",
  orgName: "Northstar Auto Transport",
  load: {
    loadNumber: "BC-4004",
    vehicleInfo: "2024 Porsche Macan",
    vehicleColor: "Chalk",
    vehicleType: "SUV",
    vin: "WP1AA2A50RLB40040",
    driverName: "Alex Rivera",
    stopAddress: "840 Freightliner Dr, Nashville, TN 37210",
  },
  fields: {
    odometer: 18_402,
    conditions: [],
    comments: null,
    partyName: null,
    partyPhone: null,
    keysCount: 2,
    remotesCount: 1,
    headrestsCount: 5,
  },
  photos: inspectionPhotos,
  damages: [
    {
      id: "damage-1",
      code: "S",
      area: "Driver rear",
      note: null,
      view: "front",
      x: 0.45,
      y: 0.5,
    },
    {
      id: "damage-2",
      code: "D",
      area: "Driver door",
      note: null,
      view: "front",
      x: 0.65,
      y: 0.55,
    },
  ],
  photoCap: 30,
  otherPhaseSigned: true,
};

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function expectRequestMethod(
  request: PlaywrightRequest,
  expected: "DELETE" | "GET" | "POST"
): void {
  expect(
    request.method(),
    `${request.url()} must use ${expected}`
  ).toBe(expected);
}

function expectNoBody(request: PlaywrightRequest): void {
  expect(request.postData(), `${request.url()} must not send a body`).toBeNull();
}

function expectTmaCredential(request: PlaywrightRequest): void {
  expect(
    request.headers()["x-telegram-init-data"],
    `${request.url()} must carry the live Telegram credential`
  ).toBe(TMA_INIT_DATA);
}

function expectJsonContentType(request: PlaywrightRequest): void {
  expect(request.headers()["content-type"]).toContain("application/json");
}

function queryEntries(url: URL): [string, string][] {
  return [...url.searchParams.entries()];
}

function requirePngPart(
  form: FormData,
  field: string,
  filename: string
): File {
  const part = form.get(field);
  expect(part, `${field} must be present`).not.toBeNull();
  expect(typeof part, `${field} must be a file`).not.toBe("string");
  if (!part || typeof part === "string") {
    throw new Error(`Expected ${field} to be a PNG file`);
  }
  expect(part.name).toBe(filename);
  expect(part.type).toBe("image/png");
  expect(part.size).toBeGreaterThan(0);
  return part;
}

export async function mockTmaApis(
  page: Page,
  { inspectionPhase = "Delivery" }: MockTmaApiOptions = {}
): Promise<ApiRecorder> {
  let inspectionSigned = false;
  const expectedPartyName =
    inspectionPhase === "Pickup"
      ? PICKUP_SIGNATURE_NAME
      : SIGNATURE_NAME_B;
  const recorder: ApiRecorder = {
    deletedDamageIds: [],
    photoDeleteAttempts: 0,
    placedDamageRequests: [],
    signRequests: [],
    vehicleScopedLoadReads: 0,
  };

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    // The "**/api/**" glob also catches THIRD-PARTY ingest endpoints — Sentry's
    // is literally /api/<projectId>/security/ — which then hit the strict
    // unexpected-request throw below, blank the app, and fail every downstream
    // assertion on any machine that happens to have a DSN configured. Only
    // same-origin app routes are this mock's business; anything else is
    // aborted, which also keeps the lane from making real network calls.
    if (url.origin !== new URL(page.url() || "http://localhost").origin) {
      return route.abort();
    }

    if (url.pathname === "/api/tma/me") {
      expectRequestMethod(request, "GET");
      expectTmaCredential(request);
      expect(queryEntries(url)).toEqual([]);
      expectNoBody(request);
      return json(route, me);
    }

    // The settlement screen is only reached by the capture lane today, but it
    // is mocked here so any future assertion spec can navigate there without
    // tripping the strict unexpected-request throw.
    if (url.pathname === "/api/tma/settlement") {
      return json(route, {
        statement: {
          header: {
            driver: {
              name: "Alex Rivera",
              address: null,
              type: "Company Driver",
              contractPercent: 70,
              unitNumber: "T-14",
            },
            company: {
              name: "Northstar Auto Transport",
              address: null,
              phone: null,
              usDot: null,
              mcNumber: null,
              logoUrl: null,
            },
            ytd: { grossCents: 4_820_000, payoutCents: 3_374_000, netPayCents: 3_374_000 },
          },
          meta: {
            statementNumber: 42,
            payrollId: "2026-30",
            workPeriodLabel: "Jul 13, 2026 – Jul 19, 2026",
            totalTrips: 3,
            totalVehicles: 3,
            totalMiles: 1_412,
            milesCoverageLabel: "3 of 3 loads carry miles",
          },
          moneySummary: {
            carryAware: true,
            loadGrossCents: 412_500,
            earningCents: 288_750,
            recurringCents: 12_500,
            deductionsCents: 18_000,
            codCollectedCents: 45_000,
            otherEarningsCents: 0,
            netPayCents: 213_250,
            previousBalanceCents: 0,
            closingBalanceCents: 0,
            payoutCents: 213_250,
          },
          trips: [],
          tripRows: [],
          deductions: [],
          recurring: [],
          codCollected: [],
          otherEarnings: [],
          codPolicyLabel: "Deducted from pay",
        } satisfies StatementVM,
      });
    }

    if (url.pathname === "/api/tma/loads") {
      expectRequestMethod(request, "GET");
      expectTmaCredential(request);
      expect(queryEntries(url)).toEqual([]);
      expectNoBody(request);
      return json(route, loads);
    }

    if (url.pathname === "/api/tma/load") {
      expectRequestMethod(request, "GET");
      expectTmaCredential(request);
      const requestedLoadId = url.searchParams.get("id");
      expect(["load-delivered", "load-today"]).toContain(requestedLoadId);
      const hasVehicleId = url.searchParams.has("vehicleId");
      expect(queryEntries(url)).toEqual(
        hasVehicleId
          ? [
              ["id", String(requestedLoadId)],
              ["vehicleId", "vehicle-4004"],
            ]
          : [["id", String(requestedLoadId)]]
      );
      expectNoBody(request);
      if (hasVehicleId) recorder.vehicleScopedLoadReads += 1;
      return json(
        route,
        requestedLoadId === "load-today"
          ? {
              ...loadDetail,
              load: {
                ...loadDetail.load,
                id: "load-today",
                loadNumber: "BC-4001",
                status: "InTransit",
              },
              inspection: {
                ...loadDetail.inspection,
                status: "Draft",
                pickupSignedAt: null,
                deliverySignedAt: null,
                photoCounts: { Pickup: 0, Delivery: 0 },
                damageCounts: { Pickup: 0, Delivery: 0 },
              },
            }
          : loadDetail
      );
    }

    if (url.pathname === "/api/tma/inspections") {
      expectRequestMethod(request, "POST");
      expectTmaCredential(request);
      expect(queryEntries(url)).toEqual([]);
      expectJsonContentType(request);
      expect(request.postDataJSON()).toEqual({
        loadId:
          inspectionPhase === "Pickup" ? "load-today" : "load-delivered",
        vehicleId: "vehicle-4004",
        phase: inspectionPhase,
      });
      return json(route, {
        token: "inspection-token",
        phase: inspectionPhase,
        inspectionId: "inspection-4004",
      });
    }

    if (url.pathname === "/api/inspect/state") {
      expectRequestMethod(request, "GET");
      // CaptureScreen reaches this public-token route through tmaJson, so the
      // TMA credential must still propagate even though the server gates on token.
      expectTmaCredential(request);
      expect(queryEntries(url)).toEqual([
        ["token", "inspection-token"],
      ]);
      expectNoBody(request);
      return json(
        route,
        inspectionSigned
          ? {
              ...inspectionState,
              phase: inspectionPhase,
              state: "done",
              fields: {
                ...inspectionState.fields,
                partyName: expectedPartyName,
              },
            }
          : { ...inspectionState, phase: inspectionPhase }
      );
    }

    if (
      url.pathname === "/api/inspect/photo" &&
      request.method() === "GET"
    ) {
      // Public /api/inspect/* routes authenticate with their explicit token
      // (no web/TMA session); the <img> and mutation clients use requestJson.
      expectRequestMethod(request, "GET");
      const photoId = url.searchParams.get("id");
      expect(inspectionPhotos.map((photo) => photo.id)).toContain(photoId);
      expect(queryEntries(url)).toEqual([
        ["token", "inspection-token"],
        ["id", photoId ?? ""],
      ]);
      expectNoBody(request);
      return route.fulfill({
        status: 200,
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64"
        ),
      });
    }

    if (
      inspectionSigned &&
      url.pathname.startsWith("/api/inspect/") &&
      request.method() !== "GET"
    ) {
      return json(route, { error: "Inspection already signed" }, 409);
    }

    if (
      url.pathname === "/api/inspect/photo" &&
      request.method() === "DELETE"
    ) {
      expectRequestMethod(request, "DELETE");
      expect(queryEntries(url)).toEqual([
        ["token", "inspection-token"],
        ["id", "photo-1"],
      ]);
      expectNoBody(request);
      recorder.photoDeleteAttempts += 1;
      return json(route, { error: PHOTO_DELETE_ERROR }, 500);
    }

    if (
      url.pathname === "/api/inspect/sign" &&
      request.method() === "POST"
    ) {
      expectRequestMethod(request, "POST");
      expect(queryEntries(url)).toEqual([]);
      expect(request.headers()["content-type"]).toContain(
        "multipart/form-data; boundary="
      );
      const rawBody = request.postDataBuffer();
      expect(rawBody).not.toBeNull();
      const form = await new Response(new Uint8Array(rawBody ?? []), {
        headers: {
          "content-type": request.headers()["content-type"],
        },
      }).formData();
      const token = form.get("token");
      const isPickup = inspectionPhase === "Pickup";
      const partyNameField = isPickup ? "consignorName" : "consigneeName";
      const partySignatureField = isPickup
        ? "consignorSignature"
        : "consigneeSignature";
      const partyFilename = isPickup ? "consignor.png" : "consignee.png";
      const partyName = form.get(partyNameField);
      expect(token).toBe("inspection-token");
      expect(partyName).toBe(expectedPartyName);
      const partySignature = requirePngPart(
        form,
        partySignatureField,
        partyFilename
      );
      const driverSignature = isPickup
        ? requirePngPart(form, "driverSignature", "driver.png")
        : null;
      expect(form.get(isPickup ? "consigneeName" : "consignorName")).toBeNull();
      expect(
        form.get(isPickup ? "consigneeSignature" : "consignorSignature")
      ).toBeNull();
      if (!isPickup) expect(form.get("driverSignature")).toBeNull();
      recorder.signRequests.push({
        driverSignatureBytes: driverSignature?.size ?? null,
        driverSignatureType: driverSignature?.type ?? null,
        partyName: String(partyName),
        partySignatureBytes: partySignature.size,
        partySignatureType: partySignature.type,
        phase: inspectionPhase,
        token: String(token),
      });
      inspectionSigned = true;
      return json(route, { ok: true, status: "Completed" });
    }

    if (
      url.pathname === "/api/inspect/damage" &&
      request.method() === "DELETE"
    ) {
      expectRequestMethod(request, "DELETE");
      expect(queryEntries(url)).toEqual([
        ["token", "inspection-token"],
        ["id", expect.stringMatching(/^damage-[12]$/)],
      ]);
      expectNoBody(request);
      recorder.deletedDamageIds.push(url.searchParams.get("id") ?? "");
      return json(route, { ok: true });
    }

    if (
      url.pathname === "/api/inspect/damage" &&
      request.method() === "POST"
    ) {
      expectRequestMethod(request, "POST");
      expect(queryEntries(url)).toEqual([]);
      expectJsonContentType(request);
      const body = request.postDataJSON() as PlacedDamageRequest;
      expect(body).toEqual({
        token: "inspection-token",
        code: "S",
        area: "Front",
        note: null,
        view: "front",
        x: 0.25,
        y: 0.75,
      });
      recorder.placedDamageRequests.push(body);
      return json(route, {
        damage: {
          id: `placed-${recorder.placedDamageRequests.length}`,
          code: body.code,
          area: body.area,
          note: body.note,
          view: body.view,
          x: body.x,
          y: body.y,
        },
      });
    }

    throw new Error(
      `Unexpected mocked API request: ${request.method()} ${url.pathname}`
    );
  });

  return recorder;
}
