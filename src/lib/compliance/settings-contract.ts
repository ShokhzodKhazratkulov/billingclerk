/**
 * Client-safe compliance alert lead-days settings — the FND-2 in-app half
 * (spec §0.4, §4.1, §5.3). Mirrors src/lib/trips/settings-contract.ts (156
 * LOC) exactly: fail-closed parsing, invalidKeys reported not silently
 * normalized, one strict patch schema.
 *
 * ZERO-SERVER-IMPORT MODULE. Imported by a "use client" component
 * (compliance-alerts-section.tsx), so settings-contract.zero-import.test.ts
 * asserts the whole transitive graph is free of server-only/@prisma/client/
 * @/lib/db/@/lib/with-org/pg — C-8 (docs/DEFECT_LOG.md:491) is invisible to
 * tsc/vitest and only `npm run build` catches a regression.
 *
 * ── Why the key is "<SubjectType>:<Category>", not a bare category (§0.4) ──
 * `W9` is a Driver Agreement AND an Org Agreement (catalog.ts); `Other`
 * appears under four subjects. A category-keyed map is unrepresentable for
 * the same reason COMPLIANCE_CATALOG itself is keyed by triples — see
 * catalog.ts's own header. complianceSettingKey() mirrors catalog.ts's KEY().
 */
import { z } from "zod";
import { COMPLIANCE_CATALOG, defaultLeadDays } from "./catalog";
import { EXPIRING_SOON_DAYS } from "../compliance-shared";

/** The one OrgConfig key this module owns, keyed the same shape as
 *  TRIP_SETTING_KEYS (trips/settings-contract.ts) even though there is only
 *  one entry today — settings.ts's readComplianceSettingsTx queries
 *  `key: { in: Object.values(COMPLIANCE_SETTING_KEYS) }` the same way. */
export const COMPLIANCE_SETTING_KEYS = {
  leadDaysByCategory: "compliance.leadDaysByCategory",
} as const;

export type ComplianceSettingField = keyof typeof COMPLIANCE_SETTING_KEYS;
export type ComplianceSettingKey = (typeof COMPLIANCE_SETTING_KEYS)[ComplianceSettingField];

/** "<SubjectType>:<Category>" — mirrors catalog.ts's own KEY(). Accepts a
 *  bare `string` for subjectType (not the narrow union) so a caller holding
 *  a raw DB/wire value — never validated as a ComplianceSubjectType — can
 *  still form the lookup key, matching catalog.ts's own complianceSpec()
 *  convention. */
export function complianceSettingKey(subjectType: string, category: string): string {
  return `${subjectType}:${category}`;
}

const KNOWN_SETTING_KEYS: ReadonlySet<string> = new Set(
  COMPLIANCE_CATALOG.map((spec) => complianceSettingKey(spec.subjectType, spec.category))
);

/** True only for a key a real catalog triple declares — membership is
 *  explicit, never the complement of another set (C-24/C-25). */
export function isKnownComplianceSettingKey(key: string): boolean {
  return KNOWN_SETTING_KEYS.has(key);
}

export interface ComplianceLeadDaysSettings {
  /** Every catalog triple's key, resolved: an admin override when one exists
   *  and passed strict parsing, else catalog.ts's own default. TOTAL over
   *  COMPLIANCE_CATALOG — never a partial map a caller must `?? fallback`. */
  leadDaysByKey: Readonly<Record<string, number>>;
  /** Keys that failed strict parsing (unknown category, or an out-of-range/
   *  non-integer value) or a corrupt stored blob — the effective value falls
   *  back to the catalog default and this list is surfaced to operators
   *  instead of being silently normalized (mirrors parseTripSettingsRows). */
  invalidKeys: readonly string[];
}

const leadDaysValueSchema = z.number().int().min(0).max(365);

/** PATCH body: a PARTIAL override map. `.strict()`-adjacent: every key must
 *  be a real catalog triple (an unknown "Org:Hazmat" is a 400, never a
 *  stored orphan, C-24) and every value 0..365, mirroring
 *  ComplianceAlertSent_leadDays_check. E3/L2-F4: `null` is a distinct,
 *  intentional third value — "unset this override, go back to the catalog
 *  default" — never confused with 0 (a real, valid lead-days value) or with
 *  "leave untouched" (simply omitting the key already means that). Without
 *  this, an override could be raised or lowered but never REMOVED, freezing
 *  it against every future catalog default change forever. */
export const complianceSettingsPatchSchema = z
  .record(z.string(), z.union([leadDaysValueSchema, z.null()]))
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one lead-days entry is required",
  })
  .refine((value) => Object.keys(value).every((key) => isKnownComplianceSettingKey(key)), {
    message: "Unknown compliance category",
  });
export type ComplianceSettingsPatch = z.infer<typeof complianceSettingsPatchSchema>;

/** Parse a stored JSON blob into a RAW override map — unknown keys and
 *  out-of-range values are dropped and reported into `invalidKeys`, never
 *  thrown. No catalog defaults are baked in here (see parseRawOverrides's own
 *  doc comment for why that separation matters to the update path). */
function parseOverridesBlob(raw: string | undefined, invalidKeys: string[]): Record<string, number> {
  if (raw === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    invalidKeys.push(COMPLIANCE_SETTING_KEYS.leadDaysByCategory);
    return {};
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    invalidKeys.push(COMPLIANCE_SETTING_KEYS.leadDaysByCategory);
    return {};
  }
  const overrides: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isKnownComplianceSettingKey(key)) {
      invalidKeys.push(key);
      continue;
    }
    const result = leadDaysValueSchema.safeParse(value);
    if (result.success) {
      overrides[key] = result.data;
    } else {
      invalidKeys.push(key);
    }
  }
  return overrides;
}

/**
 * Parse independent OrgConfig rows into the fully-resolved settings map.
 * Fail-closed and reports, exactly like parseTripSettingsRows: a corrupt
 * blob or an out-of-range value yields the catalog default for that key and
 * pushes it into invalidKeys — silently normalizing is how a stored `0`
 * becomes "we alert 30 days out" with nobody told.
 */
export function parseComplianceSettingsRows(
  rows: readonly { key: string; value: string }[]
): ComplianceLeadDaysSettings {
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const invalidKeys: string[] = [];
  const overrides = parseOverridesBlob(values.get(COMPLIANCE_SETTING_KEYS.leadDaysByCategory), invalidKeys);

  const leadDaysByKey: Record<string, number> = {};
  for (const spec of COMPLIANCE_CATALOG) {
    const key = complianceSettingKey(spec.subjectType, spec.category);
    leadDaysByKey[key] = overrides[key] ?? spec.leadDays;
  }

  return { leadDaysByKey, invalidKeys: [...new Set(invalidKeys)] };
}

/**
 * The RAW override map only (no catalog defaults baked in). settings.ts's
 * update path merges an admin's patch into THIS, never into the fully
 * resolved leadDaysByKey map — merging the resolved map would bake every
 * untouched category's CURRENT default into storage as an explicit value
 * forever, so a later catalog.ts default change (e.g. CDL 60 -> 45) would
 * silently stop reaching any org that had ever saved ANY override.
 */
export function parseRawOverrides(raw: string | null | undefined): Record<string, number> {
  const invalidKeys: string[] = [];
  return parseOverridesBlob(raw ?? undefined, invalidKeys);
}

export function encodeComplianceSettingOverrides(overrides: Readonly<Record<string, number>>): string {
  return JSON.stringify(overrides);
}

/** Resolve one triple's lead days from an already-parsed settings map.
 *  Callers (compliance-expiring.ts, write.ts's dq-status mirror) always pass
 *  a real catalog triple, so defaultLeadDays never actually returns null in
 *  practice; EXPIRING_SOON_DAYS is the same "nothing declared" fallback used
 *  everywhere else in this spine (catalog.ts's own leadDays doc comment). */
export function resolveLeadDays(
  settings: ComplianceLeadDaysSettings,
  subjectType: string,
  category: string
): number {
  const key = complianceSettingKey(subjectType, category);
  const resolved = settings.leadDaysByKey[key];
  if (resolved !== undefined) return resolved;
  return defaultLeadDays(subjectType, category) ?? EXPIRING_SOON_DAYS;
}
