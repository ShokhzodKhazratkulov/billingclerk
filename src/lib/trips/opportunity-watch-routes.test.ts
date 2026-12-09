import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  withOrg: vi.fn(),
  readWatch: vi.fn(),
  putWatch: vi.fn(),
  disableWatch: vi.fn(),
  listAlerts: vi.fn(),
  viewAlert: vi.fn(),
  dismissAlert: vi.fn(),
  acceptAlert: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("./opportunity-watch-server", () => {
  class TripOpportunityWatchError extends Error {}
  return {
    TripOpportunityWatchError,
    readTripOpportunityWatchTx: mocks.readWatch,
    putTripOpportunityWatchTx: mocks.putWatch,
    disableTripOpportunityWatchTx: mocks.disableWatch,
    viewTripOpportunityAlertTx: mocks.viewAlert,
    dismissTripOpportunityAlertTx: mocks.dismissAlert,
  };
});
vi.mock("./opportunity-alert-list-server", () => ({
  listTripOpportunityAlertsTx: mocks.listAlerts,
}));
vi.mock("./opportunity-watch-accept-server", () => ({
  acceptTripOpportunityAlertTx: mocks.acceptAlert,
}));

import {
  DELETE as disableWatch,
  GET as getWatch,
  PUT as putWatch,
} from "@/app/api/trips/[id]/opportunity-watch/route";
import { GET as listAlerts } from "@/app/api/trips/opportunity-alerts/route";
import { POST as viewAlert } from "@/app/api/trips/opportunity-alerts/[id]/view/route";
import { POST as dismissAlert } from "@/app/api/trips/opportunity-alerts/[id]/dismiss/route";
import { POST as acceptAlert } from "@/app/api/trips/opportunity-alerts/[id]/accept/route";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
};
const watchInput = {
  expectedVersion: null,
  cadenceMinutes: 60,
  maxIncrementalDistanceMeters: 200_000,
  minGrossPerIncrementalMileCents: 250,
  minConfirmedGrossCents: null,
  minDeadheadReductionMeters: null,
  maxAlertsPerRun: 3,
  alertTtlMinutes: 1_440,
};
const tripContext = { params: Promise.resolve({ id: "trip-1" }) };
const alertContext = { params: Promise.resolve({ id: "alert-1" }) };

function request(url: string, method = "GET", body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.withOrg.mockImplementation(async (_orgId, work) => work({ tx: true }));
  mocks.readWatch.mockResolvedValue(null);
  mocks.putWatch.mockResolvedValue({ id: "watch-1", version: 1 });
  mocks.disableWatch.mockResolvedValue({ id: "watch-1", version: 2, enabled: false });
  mocks.listAlerts.mockResolvedValue({ alerts: [], truncated: false });
  mocks.viewAlert.mockResolvedValue({ id: "alert-1", status: "Viewed", version: 2 });
  mocks.dismissAlert.mockResolvedValue({ id: "alert-1", status: "Dismissed", version: 2 });
  mocks.acceptAlert.mockResolvedValue({
    ok: true,
    receipt: {
      trip: { tripId: "trip-1", tripNumber: "T-1", status: "Planning", version: 8, effect: "load_added" },
      alert: { id: "alert-1", status: "Accepted", version: 2 },
    },
  });
});

describe("Trip opportunity watch HTTP boundaries", () => {
  it("server-gates roles and makes refusals private", async () => {
    mocks.requireRole.mockResolvedValueOnce(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await getWatch(request("http://localhost/api/trips/trip-1/opportunity-watch"), tripContext);
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("derives tenant/actor on strict watch create and disable", async () => {
    const created = await putWatch(
      request("http://localhost/api/trips/trip-1/opportunity-watch", "PUT", watchInput),
      tripContext
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.putWatch).toHaveBeenCalledWith(
      { tx: true },
      actor,
      "trip-1",
      watchInput
    );

    await disableWatch(
      request("http://localhost/api/trips/trip-1/opportunity-watch", "DELETE", { expectedVersion: 1 }),
      tripContext
    );
    expect(mocks.disableWatch).toHaveBeenCalledWith(
      { tx: true },
      actor,
      "trip-1",
      1
    );
  });

  it("rejects caller-supplied org fields before opening a transaction", async () => {
    const response = await putWatch(
      request("http://localhost/api/trips/trip-1/opportunity-watch", "PUT", {
        ...watchInput,
        orgId: "org-other",
      }),
      tripContext
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("lists and transitions only through the actor's org-scoped transaction", async () => {
    const listed = await listAlerts(request(
      "http://localhost/api/trips/opportunity-alerts?tripId=trip-1&limit=10"
    ));
    expect(listed.status).toBe(200);
    expect(mocks.listAlerts).toHaveBeenCalledWith(
      { tx: true },
      "org-a",
      { tripId: "trip-1", limit: 10 }
    );
    expect(mocks.withOrg).toHaveBeenLastCalledWith(
      "org-a",
      expect.any(Function),
      { isolationLevel: "RepeatableRead" }
    );
    await viewAlert(request("http://localhost/view", "POST", { expectedVersion: 1 }), alertContext);
    await dismissAlert(request("http://localhost/dismiss", "POST", { expectedVersion: 1 }), alertContext);
    expect(mocks.viewAlert).toHaveBeenCalledWith({ tx: true }, actor, "alert-1", 1);
    expect(mocks.dismissAlert).toHaveBeenCalledWith({ tx: true }, actor, "alert-1", 1);
  });

  it("accepts only request id + alert version and returns the combined private receipt", async () => {
    const response = await acceptAlert(
      request("http://localhost/accept", "POST", {
        requestId: "request-1",
        expectedVersion: 1,
      }),
      alertContext
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.acceptAlert).toHaveBeenCalledWith(
      { tx: true },
      actor,
      "alert-1",
      { requestId: "request-1", expectedVersion: 1 }
    );
    expect(await response.json()).toMatchObject({
      trip: { effect: "load_added" },
      alert: { status: "Accepted" },
    });
  });
});
