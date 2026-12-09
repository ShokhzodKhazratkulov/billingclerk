/**
 * A3 (tree-2 panel L4, deferred follow-up): the pure DECISION behind the
 * settings-grid fold — ComplianceAlertsSection lists `docClass === "Document"`
 * specs first per subject, in catalog order, and folds Agreement + Filing
 * specs (catalog order preserved) under a "Rarely dated" disclosure. Moved
 * out of the "use client" component per METHOD §6 (vitest runs
 * environment:"node"; a .tsx screen is untestable directly) so both the
 * partition and the auto-open rule are unit-tested here.
 *
 * ZERO-SERVER-IMPORT MODULE. Imported by a "use client" component
 * (compliance-alerts-section.tsx) — it imports only ./catalog's TYPES, so
 * settings-grid.zero-import.test.ts (mirroring settings-contract's own) walks
 * the whole transitive graph and proves it stays free of server-only/
 * @prisma/client/pg/withOrg — C-8 (docs/DEFECT_LOG.md:491) is invisible to
 * tsc/vitest and only `npm run build` catches a regression.
 */
import {
  isInternalCategory,
  type ComplianceCategorySpec,
} from "./catalog";

export interface SettingsGridPartition {
  /** docClass === "Document", catalog order preserved — rendered first, never folded. */
  readonly dated: readonly ComplianceCategorySpec[];
  /** Agreement + Filing, catalog order preserved — rendered under the disclosure. */
  readonly folded: readonly ComplianceCategorySpec[];
}

/** Split one subject's catalog specs into the always-visible Document rows
 *  and the foldable Agreement/Filing rows, preserving catalog order in each
 *  half independently. */
export function partitionSettingsGrid(
  specs: readonly ComplianceCategorySpec[]
): SettingsGridPartition {
  const dated: ComplianceCategorySpec[] = [];
  const folded: ComplianceCategorySpec[] = [];
  for (const spec of specs) {
    if (isInternalCategory(spec.subjectType, spec.category)) continue;
    (spec.docClass === "Document" ? dated : folded).push(spec);
  }
  return { dated, folded };
}

/** One folded row's already-computed facts — the component owns parsing
 *  (parseLeadDays) and the override comparison (settings.leadDaysByKey vs
 *  spec.leadDays) itself; this module only combines the verdicts so the
 *  parsing rule is never duplicated (C-17). */
export interface FoldAttentionRow {
  readonly key: string;
  /** The typed value in this row fails validation (parseLeadDays === null). */
  readonly invalid: boolean;
  /** The resolved value currently differs from the catalog default. */
  readonly hasOverride: boolean;
}

/**
 * True when the fold's disclosure must render OPEN by default: at least one
 * folded row is invalid or carries an active override. An invalid or
 * overridden field must never be hidden from the user by the fold — this is
 * C-2 in the benign direction (display-only, but it must not UNDER-disclose).
 * The user may still collapse it afterward (the component's own local
 * open/closed state, seeded from this rule, is form UI state — not
 * `useState(serverList)`).
 */
export function foldNeedsAttention(rows: readonly FoldAttentionRow[]): boolean {
  return rows.some((row) => row.invalid || row.hasOverride);
}
