/** Pure, defensive readers for the JSON facts stored on a Document. */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Pull identity claims without coercing malformed values into plausible text. */
export function parseDocIdentity(parsedData: unknown): {
  parsedVin: string | null;
  parsedOrigin: string | null;
  parsedDestination: string | null;
} {
  const record = asRecord(parsedData);
  const text = (value: unknown): string | null =>
    typeof value === "string" ? value : null;
  return {
    parsedVin: record ? text(record.vin) : null,
    parsedOrigin: record ? text(record.origin) : null,
    parsedDestination: record ? text(record.destination) : null,
  };
}

/** Preserve the verification tri-state: only literal booleans are findings. */
export function parseDocVerification(verification: unknown): {
  verifyGrossConfirmed: boolean | null;
  verifyVinConfirmed: boolean | null;
} {
  const record = asRecord(verification);
  const boolean = (value: unknown): boolean | null =>
    typeof value === "boolean" ? value : null;
  return {
    verifyGrossConfirmed: record ? boolean(record.grossConfirmed) : null,
    verifyVinConfirmed: record ? boolean(record.vinConfirmed) : null,
  };
}
