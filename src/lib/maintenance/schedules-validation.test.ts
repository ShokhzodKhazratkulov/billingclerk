import { describe, expect, it } from "vitest";
import { scheduleCreateSchema, scheduleServiceSchema, scheduleUpdateSchema } from "./schedules-validation";

describe("schedule schemas (FLT-4′)", () => {
  const base = { truckId: "t1", serviceKey: "pm.oil-change", intervalMiles: 25000 };
  it("needs exactly one unit and at least one interval; refuses an unknown service", () => {
    expect(scheduleCreateSchema.safeParse(base).success).toBe(true);
    expect(scheduleCreateSchema.safeParse({ ...base, trailerId: "tr" }).success).toBe(false);
    expect(scheduleCreateSchema.safeParse({ truckId: "t1", serviceKey: "pm.oil-change" }).success).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base, intervalMiles: null, intervalDays: 180 }).success).toBe(true);
    expect(scheduleCreateSchema.safeParse({ ...base, serviceKey: "pm.nope" }).success).toBe(false);
  });
  it("bounds intervals and the odometer; day fields are YYYY-MM-DD", () => {
    expect(scheduleCreateSchema.safeParse({ ...base, intervalMiles: 1_000_001 }).success).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base, intervalDays: 3651 }).success).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base, lastServiceOn: "09/01/2026" }).success).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base, lastServiceOn: "2026-09-01", lastServiceOdometer: 99_000 }).success).toBe(true);
  });
  it("update is partial + strict; the derived status is not a wire field", () => {
    expect(scheduleUpdateSchema.safeParse({ active: false }).success).toBe(true);
    expect(scheduleUpdateSchema.safeParse({}).success).toBe(false);
    expect(scheduleUpdateSchema.safeParse({ status: "ok" }).success).toBe(false);
  });
  it("mark serviced needs a day; odometer optional", () => {
    expect(scheduleServiceSchema.safeParse({ servicedOn: "2026-09-07" }).success).toBe(true);
    expect(scheduleServiceSchema.safeParse({ servicedOn: "2026-09-07", odometer: 120000 }).success).toBe(true);
    expect(scheduleServiceSchema.safeParse({ odometer: 1 }).success).toBe(false);
  });
});
