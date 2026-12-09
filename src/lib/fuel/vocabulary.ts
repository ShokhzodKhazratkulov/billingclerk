/**
 * Closed vocabularies + limits for the fuel ledger. Every array/limit MIRRORS
 * a named DB CHECK in prisma/migrations/20260907140000_fuel_ledger/
 * migration.sql (LOCKSTEP, C-24 — fuel-lockstep.test.ts parses it).
 * ZERO-SERVER-IMPORT.
 */
export const FUEL_PRODUCTS = ["Diesel", "DEF", "Gasoline", "Other"] as const;
export type FuelProduct = (typeof FUEL_PRODUCTS)[number];
export const FUEL_SOURCES = ["manual", "import"] as const;
export type FuelSource = (typeof FUEL_SOURCES)[number];

/** Gallons are stored in integer THOUSANDTHS (12.345 gal → 12345). */
export const MAX_GALLONS_THOUSANDTHS = 10_000_000; // 10,000.000 gal
export const MAX_FUEL_TOTAL_CENTS = 100_000_000; // $1,000,000.00
export const MAX_FUEL_ODOMETER = 2_000_000;
export const FUEL_TEXT_LIMITS = { vendorName: 120, location: 120, cardRef: 40, receiptRef: 60, notes: 1000, fileName: 200 } as const;
export const JURISDICTION_PATTERN = /^[A-Z]{2}$/;
export const MAX_IMPORT_ROWS = 5_000;

export const FUEL_IMPORT_DATE_FORMATS = ["YYYY-MM-DD", "MM/DD/YYYY", "DD/MM/YYYY", "M/D/YY"] as const;
export type FuelImportDateFormat = (typeof FUEL_IMPORT_DATE_FORMATS)[number];
