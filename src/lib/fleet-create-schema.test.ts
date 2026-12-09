import { describe, it, expect } from "vitest";
import { fleetCreateSchema } from "./fleet-create-schema";

/**
 * PR 1.2 wire schema.
 *
 * The assertion that earns this file: a trailer CANNOT be created without
 * `nominalVehicleCapacity`. That field is plan item P-1, it is NOT NULL in the
 * column, and it is the single input the Phase-4 capacity engine reads. A
 * trailer that reaches the database without one would make the Ready gate
 * either skip capacity forever or throw at read time — and the whole reason
 * this endpoint exists is to be the surface that finally supplies it.
 */
const truck = { kind: "truck", unitNumber: "101" };
const trailer = {
  kind: "trailer",
  unitNumber: "T-4",
  trailerType: "CarHauler",
  nominalVehicleCapacity: 7,
};

describe("fleetCreateSchema", () => {
  it("accepts a minimal truck and defaults its status to Active", () => {
    const parsed = fleetCreateSchema.parse(truck);
    expect(parsed).toMatchObject({ kind: "truck", unitNumber: "101", status: "Active" });
  });

  it("accepts a minimal trailer carrying its capacity", () => {
    const parsed = fleetCreateSchema.parse(trailer);
    expect(parsed).toMatchObject({
      kind: "trailer",
      trailerType: "CarHauler",
      nominalVehicleCapacity: 7,
      enclosed: false,
      inoperableCapable: false,
      status: "Active",
    });
  });

  it("REFUSES a trailer with no nominalVehicleCapacity — this is P-1's enforcement point", () => {
    const { nominalVehicleCapacity: _omitted, ...withoutCapacity } = trailer;
    const result = fleetCreateSchema.safeParse(withoutCapacity);
    expect(result.success).toBe(false);
  });

  it("REFUSES a zero or negative capacity", () => {
    // Zero would make the capacity engine treat the trailer as unable to carry
    // anything and block every trip on it, rather than raising.
    expect(fleetCreateSchema.safeParse({ ...trailer, nominalVehicleCapacity: 0 }).success).toBe(false);
    expect(fleetCreateSchema.safeParse({ ...trailer, nominalVehicleCapacity: -1 }).success).toBe(false);
  });

  it("REFUSES a fractional capacity — a trailer carries whole vehicles", () => {
    expect(fleetCreateSchema.safeParse({ ...trailer, nominalVehicleCapacity: 7.5 }).success).toBe(false);
  });

  it("REFUSES a trailerType outside the confirmed vocabulary", () => {
    // The four members were confirmed by the owner and ship as a DB CHECK.
    // Widening is a DROP-and-re-ADD migration, never a quiet edit here.
    expect(fleetCreateSchema.safeParse({ ...trailer, trailerType: "Enclosed" }).success).toBe(false);
  });

  it("REFUSES a truck that smuggles trailer-only fields past the discriminator", () => {
    // A single loose schema would have let this through and then failed at the
    // column. The discriminated union refuses it at the edge.
    const parsed = fleetCreateSchema.safeParse({ ...truck, nominalVehicleCapacity: 7 });
    // zod strips unknown keys rather than erroring, so assert the field did NOT
    // survive into the parsed truck rather than that parsing failed.
    if (parsed.success) {
      expect(parsed.data).not.toHaveProperty("nominalVehicleCapacity");
    }
  });

  it("REFUSES an unknown kind", () => {
    expect(fleetCreateSchema.safeParse({ ...truck, kind: "forklift" }).success).toBe(false);
  });

  it("REFUSES a blank or whitespace-only unit number", () => {
    // The partial unique indexes key on unitNumber; a whitespace-only value
    // looks distinct to Postgres while reading as blank in the UI.
    expect(fleetCreateSchema.safeParse({ ...truck, unitNumber: "   " }).success).toBe(false);
    expect(fleetCreateSchema.safeParse({ ...truck, unitNumber: "" }).success).toBe(false);
  });

  it("trims a padded unit number rather than storing the padding", () => {
    const parsed = fleetCreateSchema.parse({ ...truck, unitNumber: "  101  " });
    expect(parsed.unitNumber).toBe("101");
  });
});
