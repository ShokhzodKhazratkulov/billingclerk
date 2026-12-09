import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requestJson: vi.fn() }));
vi.mock("./request-json", () => ({ requestJson: mocks.requestJson }));

import {
  prepareTripExperienceBatch,
  sendTripExperienceBatch,
  tripExperienceSessionId,
} from "./use-trip-experience-events";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const EVENT_ID_1 = "00000000-0000-4000-8000-000000000002";
const EVENT_ID_2 = "00000000-0000-4000-8000-000000000003";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
  };
}

function uuidSequence(values: string[]): () => string {
  return () => {
    const next = values.shift();
    if (!next) throw new Error("UUID fixture exhausted");
    return next;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Trip experience browser helper", () => {
  it("reuses one opaque session id while minting retry-stable event ids", () => {
    const storage = memoryStorage();
    const randomUUID = uuidSequence([SESSION_ID, EVENT_ID_1, EVENT_ID_2]);
    const first = prepareTripExperienceBatch(
      [{ eventName: "workspace_opened", resultCode: "shown" }],
      { storage, randomUUID }
    );
    const second = prepareTripExperienceBatch(
      [{ eventName: "scenario_started", resultCode: "started" }],
      { storage, randomUUID }
    );

    expect(first.events[0]).toMatchObject({
      eventId: EVENT_ID_1,
      sessionId: SESSION_ID,
    });
    expect(second.events[0]).toMatchObject({
      eventId: EVENT_ID_2,
      sessionId: SESSION_ID,
    });
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("honors unavailable storage without creating a hidden in-memory identity", () => {
    const randomUUID = vi.fn().mockReturnValue(EVENT_ID_1);
    const batch = prepareTripExperienceBatch(
      [{ eventName: "workspace_opened", resultCode: "shown" }],
      { storage: null, randomUUID }
    );

    expect(batch.events[0].sessionId).toBeNull();
    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(tripExperienceSessionId(null, randomUUID)).toBeNull();
  });

  it("cannot attach actor identity or business payloads", () => {
    const batch = prepareTripExperienceBatch(
      [{
        eventName: "scenario_preview_completed",
        resultCode: "succeeded",
        tripId: "trip-1",
        durationMs: 42,
        loadCount: 1,
      }],
      { sessionId: null, randomUUID: () => EVENT_ID_1 }
    );
    const serialized = JSON.stringify(batch);

    expect(serialized).not.toContain("orgId");
    expect(serialized).not.toContain("userId");
    expect(serialized).not.toContain("address");
    expect(Object.keys(batch.events[0])).toEqual([
      "eventId",
      "sessionId",
      "tripId",
      "eventName",
      "resultCode",
      "durationMs",
      "loadCount",
      "candidateCount",
      "stopCount",
    ]);
  });

  it("validates the closed result vocabulary before any network call", () => {
    expect(() =>
      prepareTripExperienceBatch(
        [{ eventName: "workspace_opened", resultCode: "failed" }],
        { sessionId: null, randomUUID: () => EVENT_ID_1 }
      )
    ).toThrow();
    expect(mocks.requestJson).not.toHaveBeenCalled();
  });

  it("sends a private endpoint request with keepalive and an abort signal", async () => {
    const batch = prepareTripExperienceBatch(
      [{ eventName: "workspace_opened", resultCode: "shown" }],
      { sessionId: null, randomUUID: () => EVENT_ID_1 }
    );
    const controller = new AbortController();
    mocks.requestJson.mockResolvedValue({
      acceptedCount: 1,
      recordedCount: 1,
      duplicateCount: 0,
    });

    await sendTripExperienceBatch(batch, controller.signal);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/experience-events",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(batch),
        keepalive: true,
        signal: controller.signal,
      }
    );
  });
});
