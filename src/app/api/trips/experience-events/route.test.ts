import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => {
  class TripExperienceWriteError extends Error {
    constructor(
      readonly code: string,
      message: string
    ) {
      super(message);
      this.name = "TripExperienceWriteError";
    }
  }
  return {
    requireRole: vi.fn(),
    withOrg: vi.fn(),
    recordTripExperienceEventsTx: vi.fn(),
    captureError: vi.fn(),
    TripExperienceWriteError,
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/trips/experience-server", () => ({
  recordTripExperienceEventsTx: mocks.recordTripExperienceEventsTx,
  TripExperienceWriteError: mocks.TripExperienceWriteError,
}));

import { POST } from "./route";

const ACTOR = { orgId: "org-a", userId: "user-1", role: "dispatcher" };
const BODY = {
  events: [
    {
      eventId: "00000000-0000-4000-8000-000000000001",
      sessionId: null,
      tripId: null,
      eventName: "workspace_opened",
      resultCode: "shown",
      durationMs: null,
      loadCount: null,
      candidateCount: null,
      stopCount: null,
    },
  ],
};

function request(body: unknown): NextRequest {
  return new NextRequest("https://app.example.test/api/trips/experience-events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(ACTOR);
  mocks.withOrg.mockImplementation(
    async (_orgId: string, run: (tx: object) => unknown) => run({})
  );
  mocks.recordTripExperienceEventsTx.mockResolvedValue({
    acceptedCount: 1,
    recordedCount: 1,
    duplicateCount: 0,
  });
});

describe("POST /api/trips/experience-events", () => {
  it("appends a private tenant-scoped batch with server-derived actor identity", async () => {
    const response = await POST(request(BODY));

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireRole).toHaveBeenCalledWith([
      "admin",
      "dispatcher",
      "accountant",
    ]);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.recordTripExperienceEventsTx).toHaveBeenCalledWith(
      {},
      ACTOR,
      BODY
    );
  });

  it("returns 200 with explicit duplicate counts for an idempotent replay", async () => {
    mocks.recordTripExperienceEventsTx.mockResolvedValue({
      acceptedCount: 1,
      recordedCount: 0,
      duplicateCount: 1,
    });

    const response = await POST(request(BODY));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      acceptedCount: 1,
      recordedCount: 0,
      duplicateCount: 1,
    });
  });

  it("rejects caller-supplied tenant or identity fields before a transaction", async () => {
    const response = await POST(
      request({
        events: [{ ...BODY.events[0], orgId: "org-b", userId: "user-2" }],
      })
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.recordTripExperienceEventsTx).not.toHaveBeenCalled();
  });

  it("keeps an authorization refusal private and performs no parsing-side write", async () => {
    mocks.requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );

    const response = await POST(request(BODY));
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("returns a typed refusal for an unavailable or cross-tenant Trip", async () => {
    mocks.recordTripExperienceEventsTx.mockRejectedValue(
      new mocks.TripExperienceWriteError(
        "trip_unavailable",
        "A referenced Trip is unavailable in this organization."
      )
    );

    const response = await POST(request(BODY));
    expect(response.status).toBe(422);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "A referenced Trip is unavailable in this organization.",
      code: "TRIP_EXPERIENCE_TRIP_UNAVAILABLE",
    });
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("captures unexpected failures without exposing details", async () => {
    const failure = new Error("database detail");
    mocks.recordTripExperienceEventsTx.mockRejectedValue(failure);

    const response = await POST(request(BODY));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "Failed to record Trip experience events",
    });
    expect(mocks.captureError).toHaveBeenCalledWith(failure, {
      scope: "api.trips.experience-events.POST",
    });
  });
});
