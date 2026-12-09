import { describe, it, expect } from "vitest";
import { buildDriverActivity, type ActivityLoad } from "./driver-activity";

const load = (over: Partial<ActivityLoad>): ActivityLoad => ({
  id: "l1",
  loadNumber: "4412",
  origin: "Los Angeles, CA",
  destination: "Phoenix, AZ",
  pickupDate: null,
  deliveryDate: null,
  ...over,
});

describe("buildDriverActivity", () => {
  it("labels scheduled dates as unconfirmed even when their dates have passed", () => {
    const events = buildDriverActivity([
      load({ status: "Pending", pickupDate: "2026-06-01", deliveryDate: "2026-06-03" }),
    ], 50, Date.parse("2026-06-10"));
    expect(events.every((event) => !event.confirmed)).toBe(true);
  });
  it("uses actual driver completion evidence instead of the planned dates", () => {
    const events = buildDriverActivity([load({
      pickupDate: "2026-06-01", deliveryDate: "2026-06-03",
      driverWorkflow: { inTransitAt: "2026-06-02T14:00:00Z", completedAt: "2026-06-04T14:00:00Z" },
    })], 50, Date.parse("2026-06-10"));
    expect(events.every((event) => event.confirmed)).toBe(true);
    expect(events[0].date.getTime()).toBe(Date.parse("2026-06-04T14:00:00Z"));
  });
  it("does not turn partial trip deliveries or future timestamps into completed events", () => {
    const events = buildDriverActivity([load({
      pickupDate: "2026-06-01", deliveryDate: "2026-06-03",
      tripLoads: [{ movements: [
        { pickedUpAt: "2026-06-20", deliveredAt: "2026-06-04" },
        { pickedUpAt: "2026-06-20", deliveredAt: null },
      ] }],
    })], 50, Date.parse("2026-06-10"));
    expect(events.every((event) => !event.confirmed)).toBe(true);
  });
  it("emits two events (pickup + delivery) when both dates are present", () => {
    const events = buildDriverActivity([
      load({ pickupDate: "2026-06-01", deliveryDate: "2026-06-03" }),
    ]);
    expect(events).toHaveLength(2);
    const kinds = events.map((e) => e.kind).sort();
    expect(kinds).toEqual(["delivered", "picked_up"]);
    const pickup = events.find((e) => e.kind === "picked_up")!;
    const delivery = events.find((e) => e.kind === "delivered")!;
    // location: origin for pickup, destination for delivery
    expect(pickup.location).toBe("Los Angeles, CA");
    expect(delivery.location).toBe("Phoenix, AZ");
    expect(pickup.loadNumber).toBe("4412");
  });

  it("skips events with null dates", () => {
    const events = buildDriverActivity([
      load({ pickupDate: "2026-06-01", deliveryDate: null }),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("picked_up");
  });

  it("skips a load with neither date", () => {
    expect(buildDriverActivity([load({})])).toHaveLength(0);
  });

  it("skips unparseable dates rather than emitting Invalid Date", () => {
    const events = buildDriverActivity([
      load({ pickupDate: "not-a-date", deliveryDate: "2026-06-03" }),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe("delivered");
  });

  it("sorts newest-first across loads", () => {
    const events = buildDriverActivity([
      load({ id: "a", pickupDate: "2026-06-01", deliveryDate: null }),
      load({ id: "b", deliveryDate: "2026-06-10", pickupDate: null }),
      load({ id: "c", pickupDate: "2026-06-05", deliveryDate: null }),
    ]);
    expect(events.map((e) => e.loadId)).toEqual(["b", "c", "a"]);
  });

  it("caps at the limit AFTER sorting (newest survive)", () => {
    const loads: ActivityLoad[] = [];
    for (let day = 1; day <= 5; day++) {
      loads.push(
        load({ id: `d${day}`, pickupDate: `2026-06-0${day}`, deliveryDate: null })
      );
    }
    const events = buildDriverActivity(loads, 2);
    expect(events).toHaveLength(2);
    // newest two: 2026-06-05, 2026-06-04
    expect(events.map((e) => e.loadId)).toEqual(["d5", "d4"]);
  });

  it("defaults the cap to 50", () => {
    const loads: ActivityLoad[] = [];
    // 30 loads × 2 events = 60 events > 50
    for (let i = 0; i < 30; i++) {
      loads.push(
        load({ id: `x${i}`, pickupDate: "2026-06-01", deliveryDate: "2026-06-02" })
      );
    }
    expect(buildDriverActivity(loads)).toHaveLength(50);
  });

  it("produces a UTC day-grouping key that matches the stored calendar day", () => {
    // A date-only value parses as UTC midnight; the day key must name that same
    // calendar day (not drift a day west of UTC).
    const events = buildDriverActivity([
      load({ pickupDate: "2026-07-01", deliveryDate: null }),
    ]);
    expect(events[0].dayKey).toBe("Jul 1, 2026");
  });
});
