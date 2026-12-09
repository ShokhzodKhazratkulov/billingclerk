import { describe, expect, it } from "vitest";
import {
  daysUntil,
  nextInspectionPhase,
  pipelineStage,
  toLoadCardVM,
  toTodayVM,
  type TmaLoadSource,
} from "@/lib/tma/core/load-vm";

const TODAY = new Date("2026-07-24T15:00:00.000Z");

function source(over: Partial<TmaLoadSource> = {}): TmaLoadSource {
  return {
    id: "l1",
    loadNumber: "BC-2841",
    status: "InTransit",
    origin: "Atlanta, GA",
    destination: "Nashville, TN",
    pickupDate: "2026-07-24T00:00:00.000Z",
    deliveryDate: null,
    promisedDeliveryDate: "2026-07-24T00:00:00.000Z",
    vehicleInfo: "2024 Porsche Macan",
    vehicleColor: "Chalk",
    vin: "WP1AA2A50PLB12345",
    delayReason: null,
    driverPayCents: 84_000,
    codAmountCents: null,
    isCod: false,
    inspection: null,
    ...over,
  };
}

describe("pipelineStage", () => {
  it("maps server statuses onto the three UI stages", () => {
    expect(pipelineStage("Pending")).toBe("assigned");
    expect(pipelineStage("InTransit")).toBe("picked-up");
    expect(pipelineStage("Delivered")).toBe("delivered");
  });

  it("treats an unknown status as assigned rather than throwing", () => {
    expect(pipelineStage("Quantum")).toBe("assigned");
  });
});

describe("daysUntil", () => {
  it("compares calendar days, not elapsed hours", () => {
    // 11pm on the due date is still "due today" — an hours-based comparison
    // would flip it to overdue partway through the afternoon.
    expect(daysUntil("2026-07-24T23:00:00.000Z", TODAY)).toBe(0);
    expect(daysUntil("2026-07-24T00:30:00.000Z", TODAY)).toBe(0);
  });

  it("counts forward and backward", () => {
    expect(daysUntil("2026-07-26T00:00:00.000Z", TODAY)).toBe(2);
    expect(daysUntil("2026-07-22T00:00:00.000Z", TODAY)).toBe(-2);
  });

  it("returns null for missing or unparseable dates", () => {
    expect(daysUntil(null, TODAY)).toBeNull();
    expect(daysUntil("not-a-date", TODAY)).toBeNull();
  });
});

describe("toLoadCardVM", () => {
  it("keeps money as integer cents and never invents a zero", () => {
    const known = toLoadCardVM(source({ driverPayCents: 84_000 }), TODAY);
    expect(known.payCents).toBe(84_000);

    const unknown = toLoadCardVM(source({ driverPayCents: null }), TODAY);
    // null means UNKNOWN. Coercing to 0 would tell a driver they earn nothing.
    expect(unknown.payCents).toBeNull();
  });

  it("treats ABSENT money fields as unknown, not as zero", () => {
    // A response predating these fields omits them, so they arrive undefined.
    // `undefined === null` is false, so an unguarded check fell through to
    // formatUSD(undefined) and rendered $0.00 — telling a driver they earned
    // nothing. Caught in browser QA against the mocked API (C-5).
    const legacy = { ...source() } as Record<string, unknown>;
    delete legacy.driverPayCents;
    delete legacy.codAmountCents;
    delete legacy.isCod;

    const vm = toLoadCardVM(legacy as unknown as TmaLoadSource, TODAY);
    expect(vm.payCents).toBeNull();
    expect(vm.codCents).toBeNull();
    expect(vm.isCod).toBe(false);
  });

  it("exposes COD cash only on COD loads", () => {
    const cod = toLoadCardVM(source({ isCod: true, codAmountCents: 145_000 }), TODAY);
    expect(cod.isCod).toBe(true);
    expect(cod.codCents).toBe(145_000);

    const billed = toLoadCardVM(source({ isCod: false, codAmountCents: null }), TODAY);
    expect(billed.codCents).toBeNull();
  });

  it("builds the vehicle line from whatever is known", () => {
    expect(toLoadCardVM(source(), TODAY).vehicle).toBe("2024 Porsche Macan · Chalk");
    expect(toLoadCardVM(source({ vehicleColor: null }), TODAY).vehicle).toBe(
      "2024 Porsche Macan"
    );
    expect(
      toLoadCardVM(source({ vehicleInfo: null, vehicleColor: null }), TODAY).vehicle
    ).toBe("");
  });

  it("labels the due window", () => {
    expect(toLoadCardVM(source(), TODAY).dueLabel).toBe("Due today");
    expect(
      toLoadCardVM(source({ promisedDeliveryDate: "2026-07-26T00:00:00.000Z" }), TODAY).dueLabel
    ).toBe("Due in 2 days");
    expect(
      toLoadCardVM(source({ promisedDeliveryDate: "2026-07-23T00:00:00.000Z" }), TODAY).dueLabel
    ).toBe("Overdue by 1 day");
  });

  it("drops the due countdown once delivered", () => {
    const delivered = toLoadCardVM(
      source({ status: "Delivered", promisedDeliveryDate: "2026-07-22T00:00:00.000Z" }),
      TODAY
    );
    expect(delivered.dueLabel).toBeNull();
  });

  it("titles a load with no number without printing 'null'", () => {
    expect(toLoadCardVM(source({ loadNumber: null }), TODAY).title).toBe("Load");
  });
});

describe("nextInspectionPhase", () => {
  it("asks for pickup on an unsigned pending load", () => {
    expect(nextInspectionPhase(source({ status: "Pending", inspection: null }))).toBe("Pickup");
  });

  it("asks for delivery once in transit", () => {
    expect(nextInspectionPhase(source({ status: "InTransit" }))).toBe("Delivery");
  });

  it("stops advertising work once delivery is signed", () => {
    expect(
      nextInspectionPhase(
        source({
          status: "Delivered",
          inspection: {
            status: "Draft",
            pickupSignedAt: "2026-07-23T00:00:00.000Z",
            deliverySignedAt: "2026-07-24T00:00:00.000Z",
          },
        })
      )
    ).toBeNull();
  });

  it("treats a closed inspection as nothing pending", () => {
    for (const status of ["Completed", "Voided"]) {
      expect(
        nextInspectionPhase(
          source({
            status: "InTransit",
            inspection: { status, pickupSignedAt: null, deliverySignedAt: null },
          })
        )
      ).toBeNull();
    }
  });
});

describe("toTodayVM", () => {
  const inTransit = source({ id: "a", status: "InTransit" });
  const dueToday = source({
    id: "b",
    status: "Pending",
    promisedDeliveryDate: "2026-07-24T00:00:00.000Z",
  });
  const later = source({
    id: "c",
    status: "Pending",
    promisedDeliveryDate: "2026-07-29T00:00:00.000Z",
  });
  const delivered = source({ id: "d", status: "Delivered" });

  it("separates active, upcoming, and recently delivered", () => {
    const vm = toTodayVM([later, delivered, inTransit, dueToday], TODAY);
    expect(vm.active.map((card) => card.id)).toEqual(["a", "b"]);
    expect(vm.upcoming.map((card) => card.id)).toEqual(["c"]);
    expect(vm.recentlyDelivered.map((card) => card.id)).toEqual(["d"]);
  });

  it("puts in-transit loads ahead of assigned ones", () => {
    // A driver already carrying a vehicle has the more urgent obligation.
    const vm = toTodayVM([dueToday, inTransit], TODAY);
    expect(vm.active[0].id).toBe("a");
  });

  it("orders by soonest promised delivery within a stage", () => {
    const soon = source({
      id: "soon",
      status: "Pending",
      promisedDeliveryDate: "2026-07-25T00:00:00.000Z",
    });
    const vm = toTodayVM([later, soon], TODAY);
    expect(vm.upcoming.map((card) => card.id)).toEqual(["soon", "c"]);
  });

  it("sums COD across active and upcoming loads only", () => {
    const codActive = source({
      id: "cod1",
      status: "InTransit",
      isCod: true,
      codAmountCents: 145_000,
    });
    const codUpcoming = source({
      id: "cod2",
      status: "Pending",
      promisedDeliveryDate: "2026-07-29T00:00:00.000Z",
      isCod: true,
      codAmountCents: 55_000,
    });
    const codDelivered = source({
      id: "cod3",
      status: "Delivered",
      isCod: true,
      codAmountCents: 999_900,
    });

    const vm = toTodayVM([codActive, codUpcoming, codDelivered], TODAY);
    // Delivered COD cash has already changed hands — counting it would tell the
    // driver they are carrying money they already handed over.
    expect(vm.codOutstandingCents).toBe(200_000);
    expect(vm.codLoadCount).toBe(2);
  });

  it("reports zero COD when no load carries it", () => {
    const vm = toTodayVM([inTransit, later], TODAY);
    expect(vm.codOutstandingCents).toBe(0);
    expect(vm.codLoadCount).toBe(0);
  });

  it("skips a COD load whose amount is unknown rather than counting it as zero", () => {
    const vm = toTodayVM(
      [source({ id: "x", status: "InTransit", isCod: true, codAmountCents: null })],
      TODAY
    );
    expect(vm.codLoadCount).toBe(0);
    expect(vm.codOutstandingCents).toBe(0);
  });

  it("handles an empty list", () => {
    const vm = toTodayVM([], TODAY);
    expect(vm.active).toEqual([]);
    expect(vm.codOutstandingCents).toBe(0);
  });
});
