import { describe, expect, it } from "vitest";
import {
  canArchiveComplianceSlot,
  canDeleteDrivers,
  canManageComplianceDocuments,
  canManageDriverTelegram,
  canViewComplianceDocuments,
  canWriteDrivers,
} from "./driver-permissions";

const EXPECTED = {
  owner: { write: true, delete: true, compliance: true, archive: true, telegram: true, view: true },
  admin: { write: true, delete: true, compliance: true, archive: true, telegram: true, view: true },
  dispatcher: { write: true, delete: false, compliance: true, archive: false, telegram: true, view: true },
  accountant: { write: false, delete: false, compliance: false, archive: false, telegram: false, view: true },
  // C2/L2-F2: driver is the one role read-gated OUT — a driver-role web
  // session must not list/download every co-worker's compliance file.
  driver: { write: false, delete: false, compliance: false, archive: false, telegram: false, view: false },
  readonly: { write: false, delete: false, compliance: false, archive: false, telegram: false, view: true },
} as const;

describe("Drivers UI permission mirrors", () => {
  for (const [role, expected] of Object.entries(EXPECTED)) {
    it(`matches the API grants for ${role}`, () => {
      expect({
        write: canWriteDrivers(role),
        delete: canDeleteDrivers(role),
        compliance: canManageComplianceDocuments(role),
        archive: canArchiveComplianceSlot(role),
        telegram: canManageDriverTelegram(role),
        view: canViewComplianceDocuments(role),
      }).toEqual(expected);
    });
  }

  it.each([undefined, null, "", "unknown", "administrator"])(
    "fails closed for %s",
    (role) => {
      expect(canWriteDrivers(role)).toBe(false);
      expect(canDeleteDrivers(role)).toBe(false);
      expect(canManageComplianceDocuments(role)).toBe(false);
      expect(canArchiveComplianceSlot(role)).toBe(false);
      expect(canManageDriverTelegram(role)).toBe(false);
      expect(canViewComplianceDocuments(role)).toBe(false);
    }
  );
});
