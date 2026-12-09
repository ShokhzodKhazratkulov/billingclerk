import { describe, expect, it } from "vitest";
import type { TripScenarioCandidateInput } from "./scenario-contract";
import {
  tripCandidateLoadPrefill,
  unchangedTripLocationReceipts,
} from "./candidate-promotion";

const candidate: TripScenarioCandidateInput = {
  candidateId: "00000000-0000-4000-8000-000000000001",
  label: "Board lead",
  pickup: {
    name: "Irving, TX",
    address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
    locationType: "address",
    latitude: 32.84,
    longitude: -96.95,
    storage: "permanent",
    receipt: "pickup-receipt",
  },
  delivery: {
    name: "Phoenix, AZ",
    address: "401 East Jefferson Street, Phoenix, Arizona 85004, United States",
    locationType: "address",
    latitude: 33.445,
    longitude: -112.067,
    storage: "permanent",
    receipt: "delivery-receipt",
  },
  vehicleCount: 2,
  provisionalGrossCents: 123_456,
};

describe("Trip candidate promotion", () => {
  it("carries the permanent receipt pair and display facts without client coordinates", () => {
    const prefill = tripCandidateLoadPrefill({
      candidate,
      driverId: "driver-1",
      pickupDate: "2026-08-24",
    });
    expect(prefill).toMatchObject({
      tripLocationReceipts: {
        pickup: "pickup-receipt",
        delivery: "delivery-receipt",
      },
      aiData: {
        origin: candidate.pickup.name,
        originAddress: candidate.pickup.address,
        destination: candidate.delivery.name,
        destinationAddress: candidate.delivery.address,
      },
    });
    expect(prefill?.aiData).not.toHaveProperty("originLat");
    expect(prefill?.aiData).not.toHaveProperty("originLng");
    expect(prefill?.aiData).not.toHaveProperty("destLat");
    expect(prefill?.aiData).not.toHaveProperty("destLng");
  });

  it("keeps temporary Search Box points planning-only", () => {
    expect(tripCandidateLoadPrefill({
      candidate: {
        ...candidate,
        pickup: { ...candidate.pickup, storage: "temporary" },
      },
      pickupDate: "2026-08-24",
    })).toBeNull();
  });

  it("drops both receipts after one route field is intentionally edited", () => {
    const receipts = { pickup: "pickup-receipt", delivery: "delivery-receipt" };
    const initial = {
      origin: candidate.pickup.name,
      originAddress: candidate.pickup.address,
      destination: candidate.delivery.name,
      destinationAddress: candidate.delivery.address,
    };
    expect(unchangedTripLocationReceipts({
      receipts,
      initial,
      submitted: initial,
    })).toBe(receipts);
    expect(unchangedTripLocationReceipts({
      receipts,
      initial,
      submitted: { ...initial, destinationAddress: "Edited by dispatcher" },
    })).toBeUndefined();
  });
});
