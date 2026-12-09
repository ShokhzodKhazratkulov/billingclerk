import { describe, expect, it } from "vitest";
import type { TripMovementDetail } from "@/lib/trips/types";
import { departConfirmation, unrecordedStopWork } from "./trip-depart-confirmation";

function movement(
  overrides: Partial<TripMovementDetail> & Pick<TripMovementDetail, "id" | "status">
): TripMovementDetail {
  return {
    loadId: "load-1",
    vehicleId: `vehicle-${overrides.id}`,
    vehicleLabel: `2021 Kia ${overrides.id}`,
    pickupStopId: "stop-1",
    deliveryStopId: "stop-2",
    capacityUnits: 1,
    ...overrides,
  };
}

describe("unrecordedStopWork", () => {
  it("counts freight this stop still owes", () => {
    const movements = [
      movement({ id: "a", status: "Planned" }),
      movement({ id: "b", status: "ReadyForPickup" }),
      movement({ id: "c", status: "PickedUp" }),
      movement({ id: "d", status: "Removed" }),
    ];
    expect(unrecordedStopWork("stop-1", movements)).toEqual({
      pickups: 2,
      deliveries: 0,
      total: 2,
    });
  });

  it("counts undelivered freight at the delivery stop", () => {
    const movements = [
      movement({ id: "a", status: "PickedUp" }),
      movement({ id: "b", status: "Delivered" }),
      movement({ id: "c", status: "DeliveryException" }),
    ];
    expect(unrecordedStopWork("stop-2", movements)).toEqual({
      pickups: 0,
      deliveries: 2,
      total: 2,
    });
  });

  it("counts both directions when one stop does pickup and delivery", () => {
    const movements = [
      movement({ id: "a", status: "Planned", pickupStopId: "stop-3" }),
      movement({ id: "b", status: "PickedUp", deliveryStopId: "stop-3" }),
    ];
    expect(unrecordedStopWork("stop-3", movements)).toEqual({
      pickups: 1,
      deliveries: 1,
      total: 2,
    });
  });

  it("is silent for a fully recorded stop and for a dwell-skip stop", () => {
    expect(
      unrecordedStopWork("stop-1", [movement({ id: "a", status: "Delivered" })])
    ).toEqual({ pickups: 0, deliveries: 0, total: 0 });
    expect(unrecordedStopWork("stop-9", [movement({ id: "a", status: "Planned" })]))
      .toEqual({ pickups: 0, deliveries: 0, total: 0 });
  });
});

describe("departConfirmation", () => {
  it("does not prompt when nothing is unrecorded (dwell-skip stays legal)", () => {
    expect(departConfirmation({ pickups: 0, deliveries: 0, total: 0 }, "Manheim")).toBeNull();
  });

  it("names the count of unrecorded pickups", () => {
    const prompt = departConfirmation({ pickups: 2, deliveries: 0, total: 2 }, "Manheim");
    expect(prompt?.body).toContain("2 pickups at Manheim are not recorded");
    expect(prompt?.confirmLabel).toBe("Depart anyway");
  });

  it("uses singular copy for one movement", () => {
    const prompt = departConfirmation({ pickups: 0, deliveries: 1, total: 1 }, "Dealer row");
    expect(prompt?.body).toContain("1 delivery at Dealer row is not recorded");
  });

  it("names both directions together", () => {
    const prompt = departConfirmation({ pickups: 2, deliveries: 1, total: 3 }, "Copart");
    expect(prompt?.body).toContain("2 pickups and 1 delivery at Copart are not recorded");
  });
});
