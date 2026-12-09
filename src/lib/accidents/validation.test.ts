import { describe, expect, it } from "vitest";
import {
  accidentCreateSchema,
  accidentFactsSchema,
  accidentPatchSchema,
  stripAdjudication,
} from "./validation";

const validCreate = {
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  occurredOn: "2026-08-30",
  fatalities: 0,
  injuries: 0,
  towAway: false,
  hazmatRelease: false,
  driverCondition: "NoInjuries",
  driverReceivedMovingTrafficCitationWithin32Hours: false,
  operatedOnPublicRoadInCommerce: null,
  part382CoveredAndSafetySensitive: null,
  excludedActivityOnly: null,
};

describe("accident validation", () => {
  it.each([
    "accidentNumber",
    "cargoVinSnapshot",
    "policeReportVersionId",
    "archivedAt",
    "version",
  ])("rejects server-owned create field %s", (field) => {
    expect(
      accidentCreateSchema.safeParse({ ...validCreate, [field]: "owned" }).success
    ).toBe(false);
  });

  it("rejects semantically invalid days and invalid counts", () => {
    expect(accidentCreateSchema.safeParse({ ...validCreate, occurredOn: "2026-02-30" }).success).toBe(false);
    for (const fatalities of [-1, 1001, 1.5]) {
      expect(accidentCreateSchema.safeParse({ ...validCreate, fatalities }).success).toBe(false);
    }
  });

  it("requires the CMV-driver-specific citation fact and rejects the old ambiguous key", () => {
    const {
      driverReceivedMovingTrafficCitationWithin32Hours: _citation,
      ...withoutCitation
    } = validCreate;
    void _citation;
    expect(accidentCreateSchema.safeParse(withoutCitation).success).toBe(false);
    expect(
      accidentCreateSchema.safeParse({
        ...validCreate,
        movingTrafficCitationWithin32Hours: false,
      }).success
    ).toBe(false);
  });

  it("requires at least one update field", () => {
    expect(accidentPatchSchema.safeParse({ action: "update", expectedVersion: 0 }).success).toBe(false);
    expect(
      accidentPatchSchema.safeParse({ action: "update", expectedVersion: 0, city: "Tulsa" }).success
    ).toBe(true);
  });

  it("keeps create request identity out of reusable form facts", () => {
    const { requestId: _requestId, ...facts } = validCreate;
    void _requestId;
    expect(accidentFactsSchema.safeParse(facts).success).toBe(true);
    expect(accidentFactsSchema.safeParse(validCreate).success).toBe(false);
  });

  it.each(["dispatcher", "accountant", "readonly", "driver", undefined])(
    "strips all adjudication keys for %s",
    (role) => {
      expect(
        stripAdjudication(
          {
            city: "Tulsa",
            preventability: null,
            drugTestRequired: false,
            drugTestCompletedOn: null,
          },
          role
        )
      ).toEqual({ city: "Tulsa" });
    }
  );

  it.each(["owner", "admin"])("preserves adjudication keys for %s", (role) => {
    const input = { city: "Tulsa", preventability: "Undetermined" };
    expect(stripAdjudication(input, role)).toBe(input);
  });
});
