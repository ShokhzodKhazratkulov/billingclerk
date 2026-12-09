import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { takeAdvisoryXactLock } = vi.hoisted(() => ({
  takeAdvisoryXactLock: vi.fn(async (...args: [unknown, string]) => { void args; }),
}));
vi.mock("@/lib/advisory-lock", () => ({ takeAdvisoryXactLock }));

import { beginTripCommand, hashTripCommandIntent } from "./command-store";

describe("Trip command intent hashing", () => {
  beforeEach(() => takeAdvisoryXactLock.mockClear());

  it("is stable across object-key order but changes for business intent", () => {
    const left = hashTripCommandIntent("add_load", "trip-1", {
      loadId: "load-1",
      expectedVersion: 2,
    });
    const reordered = hashTripCommandIntent("add_load", "trip-1", {
      expectedVersion: 2,
      loadId: "load-1",
    });
    const otherLoad = hashTripCommandIntent("add_load", "trip-1", {
      expectedVersion: 2,
      loadId: "load-2",
    });
    expect(left).toBe(reordered);
    expect(left).not.toBe(otherLoad);
  });

  it("locks trip then request and replays the stored receipt exactly", async () => {
    const receipt = {
      tripId: "trip-1",
      tripNumber: "TRIP-000001",
      status: "Planning",
      version: 3,
      effect: "load_added",
      subjectId: "membership-1",
    };
    const tx = {
      tripCommand: {
        findFirst: vi.fn(async () => ({
          tripId: "trip-1",
          command: "add_load",
          payloadHash: hashTripCommandIntent("add_load", "trip-1", { loadId: "load-1" }),
          result: receipt,
        })),
      },
    };
    const result = await beginTripCommand(tx as never, {
      orgId: "org-1",
      tripId: "trip-1",
      requestId: "request-1",
      command: "add_load",
      payload: { loadId: "load-1" },
    });
    expect(takeAdvisoryXactLock.mock.calls.map((call) => call[1])).toEqual([
      "org-1:trip:trip-1",
      "org-1:request-1",
    ]);
    expect(result).toEqual({ kind: "replay", receipt });
  });

  it("treats reuse against another business intent as a collision", async () => {
    const tx = {
      tripCommand: {
        findFirst: vi.fn(async () => ({
          tripId: "trip-1",
          command: "add_load",
          payloadHash: "different",
          result: null,
        })),
      },
    };
    await expect(
      beginTripCommand(tx as never, {
        orgId: "org-1",
        tripId: "trip-1",
        requestId: "request-1",
        command: "add_load",
        payload: { loadId: "load-2" },
      })
    ).resolves.toEqual({ kind: "collision" });
  });
});
