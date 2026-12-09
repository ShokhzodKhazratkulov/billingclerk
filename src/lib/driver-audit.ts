import type { Driver, Prisma } from "@prisma/client";

/**
 * Profile fields operators can mutate through /api/drivers. Keep this list in
 * lock-step with driverCreateSchema: the audit receipt is a complete typed
 * snapshot, including server-derived equipment mirrors, not a best-effort
 * diff that silently loses ordinary (non-equipment) edits.
 */
export const driverAuditSelect = {
  name: true,
  phone: true,
  email: true,
  licenseNumber: true,
  truckId: true,
  truckNumber: true,
  trailerId: true,
  trailerType: true,
  unitCount: true,
  type: true,
  marginPercent: true,
  fuelChargebackDefault: true,
  weeklyCarCapacity: true,
  status: true,
  address: true,
  notes: true,
  operableOnly: true,
  hireDate: true,
} as const satisfies Prisma.DriverSelect;

type DriverAuditField = keyof typeof driverAuditSelect;
export type DriverAuditRow = Pick<Driver, DriverAuditField>;

export interface DriverAuditSnapshot extends Omit<DriverAuditRow, "hireDate"> {
  hireDate: string | null;
}

function isoDate(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

export function driverAuditSnapshot(driver: DriverAuditRow): DriverAuditSnapshot {
  return {
    name: driver.name,
    phone: driver.phone,
    email: driver.email,
    licenseNumber: driver.licenseNumber,
    truckId: driver.truckId,
    truckNumber: driver.truckNumber,
    trailerId: driver.trailerId,
    trailerType: driver.trailerType,
    unitCount: driver.unitCount,
    type: driver.type,
    marginPercent: driver.marginPercent,
    fuelChargebackDefault: driver.fuelChargebackDefault,
    weeklyCarCapacity: driver.weeklyCarCapacity,
    status: driver.status,
    address: driver.address,
    notes: driver.notes,
    operableOnly: driver.operableOnly,
    hireDate: isoDate(driver.hireDate),
  };
}
