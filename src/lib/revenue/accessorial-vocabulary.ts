/** Client-safe ACC-6 vocabulary. This module deliberately has zero imports. */
export const ACCESSORIAL_KINDS = [
  "detention",
  "storage",
  "extra-stop",
  "inop-winch",
  "enclosed",
  "lumper",
  "toll",
  "other",
] as const;

export type AccessorialKind = (typeof ACCESSORIAL_KINDS)[number];

export const ACCESSORIAL_KIND_LABELS: Record<AccessorialKind, string> = {
  detention: "Detention",
  storage: "Storage",
  "extra-stop": "Extra stop",
  "inop-winch": "Inoperable / winch",
  enclosed: "Enclosed transport",
  lumper: "Lumper",
  toll: "Toll",
  other: "Other",
};

export function isAccessorialKind(value: unknown): value is AccessorialKind {
  return typeof value === "string" &&
    (ACCESSORIAL_KINDS as readonly string[]).includes(value);
}
