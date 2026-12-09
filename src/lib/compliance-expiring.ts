import "server-only";
import type { Prisma } from "@prisma/client";
import { addDaysUTC, daysUntilDue, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { withOrg } from "@/lib/with-org";
import {
  EXPIRING_ROW_CAP,
  type ExpiringDocumentRow,
  type ExpiringDocumentsResult,
  type ExpiringScope,
} from "@/lib/compliance-shared";
import { readComplianceSettingsTx } from "@/lib/compliance/settings";
import { resolveLeadDays, type ComplianceLeadDaysSettings } from "@/lib/compliance/settings-contract";
import { COMPLIANCE_CATALOG } from "@/lib/compliance/catalog";

interface ExpiringOptions {
  days: number;
  includeInactive: boolean;
  /** "window" (default) = options.days honoured, every row stamped with its
   *  own leadDays/due for display. "due" = options.days IGNORED; SQL groups
   *  every catalog triple by its own resolved lead days and applies each
   *  group's boundary directly (A4), so only rows already due for THEIR OWN
   *  category ever reach the fetch (spec §4.5/§5.2). */
  scope?: ExpiringScope;
  now?: Date;
}

/**
 * The row shape this query reads off ComplianceDocVersion, joined to its slot
 * and (for a Driver subject) the driver's name/status.
 */
interface ExpiringVersionRow {
  id: string;
  docId: string;
  expiresOn: Date | null;
  fileKey: string | null;
  doc: {
    subjectType: string;
    driverId: string | null;
    truckId: string | null;
    trailerId: string | null;
    category: string;
    docClass: string;
    driver: { name: string; status: string } | null;
    truck: { unitNumber: string } | null;
    trailer: { unitNumber: string } | null;
  };
}

function subjectIdFor(doc: ExpiringVersionRow["doc"]): string {
  return doc.driverId ?? doc.truckId ?? doc.trailerId ?? "";
}

/** The name the owner says out loud — never a cuid (C-63). "Company" for an
 *  Org row; "Truck 101" / "Trailer T-1" for a unit row (FLT-1 v1) — falling
 *  back to the bare subjectType only if the unit relation is somehow absent
 *  (kept total rather than throw). */
function subjectNameFor(doc: ExpiringVersionRow["doc"]): string {
  if (doc.subjectType === "Driver") return doc.driver?.name ?? "Unknown driver";
  if (doc.subjectType === "Org") return "Company";
  if (doc.subjectType === "Truck") return doc.truck ? `Truck ${doc.truck.unitNumber}` : "Truck";
  if (doc.subjectType === "Trailer") return doc.trailer ? `Trailer ${doc.trailer.unitNumber}` : "Trailer";
  return doc.subjectType;
}

function toRow(version: ExpiringVersionRow, now: Date, leadDays: number): ExpiringDocumentRow {
  const daysLeft = daysUntilDue(version.expiresOn, now)!; // expiresOn is NOT NULL by the query's own WHERE
  return {
    subjectType: version.doc.subjectType,
    subjectId: subjectIdFor(version.doc),
    subjectName: subjectNameFor(version.doc),
    category: version.doc.category,
    docClass: version.doc.docClass,
    docId: version.docId,
    versionId: version.id,
    expirationDate: toDayStringUTC(version.expiresOn!),
    daysLeft,
    hasFile: Boolean(version.fileKey),
    leadDays,
    due: daysLeft <= leadDays,
  };
}

interface LeadDaysGroup {
  leadDays: number;
  pairs: ReadonlyArray<{ subjectType: string; category: string }>;
}

/**
 * A4 (follow-up noted at the old STEP 5 comment, L4-F6): group every catalog
 * triple by its RESOLVED lead days (never the catalog default — an org
 * override must move a triple between groups). Used ONLY for scope="due" to
 * build a per-group SQL OR-clause, so the CAP+1 fetch below applies to rows
 * that are actually due for THEIR OWN category, not to a window sized to the
 * org's single widest category (the two-authority gap maxResolvedLeadDays
 * used to paper over).
 */
function groupCatalogByLeadDays(settings: ComplianceLeadDaysSettings): LeadDaysGroup[] {
  const byLeadDays = new Map<number, Array<{ subjectType: string; category: string }>>();
  for (const spec of COMPLIANCE_CATALOG) {
    const leadDays = resolveLeadDays(settings, spec.subjectType, spec.category);
    const pairs = byLeadDays.get(leadDays) ?? [];
    pairs.push({ subjectType: spec.subjectType, category: spec.category });
    byLeadDays.set(leadDays, pairs);
  }
  return [...byLeadDays.entries()].map(([leadDays, pairs]) => ({ leadDays, pairs }));
}

/** Read the org's expired and soon-expiring compliance versions, soonest-
 *  first, hard-capped at EXPIRING_ROW_CAP rows (truncated flag reports the
 *  cut). One query onto the spine — the two-authority merge this replaced
 *  (a documents query PLUS a Driver.licenseExpiration profile query) was
 *  removed in PR #430; the licenseExpiration COLUMN itself follows the
 *  release-1/2 contract (client stopped selecting it in release 1, PR #435;
 *  dropped in release 2, migration 20260829160000) -- see compliance-shared.ts
 *  and the F-2 retirement in DEFECT_LOG.md. */
export async function listExpiringDocuments(
  orgId: string,
  options: ExpiringOptions
): Promise<ExpiringDocumentsResult> {
  const now = options.now ?? new Date();
  const scope = options.scope ?? "window";

  return withOrg(orgId, async (tx) => {
    // STEP 1 (spec §5.2): resolve the settings map INSIDE this withOrg tx —
    // never from a client parameter (C-2).
    const settings = await readComplianceSettingsTx(tx, orgId);

    // STEP 2 (A4 — SQL is now the authority for scope="due"): rather than one
    // flat window sized to the org's single widest category, group every
    // catalog triple by its OWN resolved lead days and build a per-group SQL
    // boundary. scope="window" is unchanged — the operator's chosen days,
    // one flat boundary, every row stamped with its OWN leadDays for display.
    // Boundary math mirrors dq-status.ts/toRow exactly: daysUntilDue(x, now)
    // = dayNumberUTC(x) - dayNumberUTC(now); `<= L` <=> `x < startOfDayUTC(now) + (L+1) days`.
    const dueOrConditions: Prisma.ComplianceDocVersionWhereInput[] =
      scope === "due"
        ? groupCatalogByLeadDays(settings).map((group) => ({
            expiresOn: { lt: addDaysUTC(startOfDayUTC(now), group.leadDays + 1) },
            doc: { OR: group.pairs.map(({ subjectType, category }) => ({ subjectType, category })) },
          }))
        : [];

    // STEP 3: the SQL WHERE is the complete pre-filter; take CAP+1 (not CAP)
    // so `truncated` can tell "exactly CAP rows total" from "more than CAP"
    // (the +1 is what makes truncated honest — spec §5.2). For scope="due"
    // the OR above IS the due predicate — a row that fails every group's
    // boundary never reaches the fetch at all, so the CAP+1 fetch is capped
    // on DUE rows directly, not on a wider window.
    const versions = await tx.complianceDocVersion.findMany({
      where: {
        orgId,
        // D-13: this is the ONE place outside doc-current.ts/write.ts allowed
        // to spell `supersededAt` (no-inline-current-version.test.ts's
        // ALLOWED_FILES names this file explicitly) — the WHERE here also
        // needs the expiresOn date-range and the driver-active filter in the
        // SAME query for a fleet-wide, capped, soonest-first read, which does
        // not decompose through doc-current.ts's per-subject helpers without
        // an N+1 read per slot. It is still a LOOKUP (`: null`), never a
        // Prisma `{ not: null }` on this nullable column (C-1).
        supersededAt: null,
        ...(scope === "window"
          ? {
              // prisma-not-ok: undated versions cannot belong in an expiration queue.
              expiresOn: { not: null, lt: addDaysUTC(startOfDayUTC(now), options.days + 1) },
            }
          : {
              // prisma-not-ok: undated versions cannot belong in an expiration queue (the per-group OR below adds each group's own upper bound).
              expiresOn: { not: null },
              OR: dueOrConditions,
            }),
        doc: {
          archivedAt: null,
          // Always include Org rows — only Driver/Truck/Trailer subjects
          // have a retirement concept to filter on. D1/L4-F4/L2-F3: an
          // archived Truck/Trailer's registration must stop counting the
          // moment it is archived, the same way an Inactive driver's does —
          // write.ts already refuses new writes on a retired unit
          // (archivedAt: null lookups), so the reader must honour the same
          // tombstone or a badge counts fiction forever once any unit is
          // archived. `includeInactive=true` lifts BOTH the driver-status
          // and the unit-archived filters together (one "show retired
          // subjects too" switch, matching the query param's name).
          ...(options.includeInactive
            ? {}
            : {
                AND: [
                  { OR: [{ driverId: null }, { driver: { status: "Active" } }] },
                  { OR: [{ truckId: null }, { truck: { archivedAt: null } }] },
                  { OR: [{ trailerId: null }, { trailer: { archivedAt: null } }] },
                ],
              }),
        },
      },
      include: {
        doc: {
          select: {
            subjectType: true,
            driverId: true,
            truckId: true,
            trailerId: true,
            category: true,
            docClass: true,
            driver: { select: { name: true, status: true } },
            truck: { select: { unitNumber: true } },
            trailer: { select: { unitNumber: true } },
          },
        },
      },
      // Soonest-first + capped: an over-cap fleet loses the least-urgent
      // tail, never the expired/expiring head. Ties broken by id for a
      // stable page across refetches.
      orderBy: [{ expiresOn: "asc" }, { id: "asc" }],
      take: EXPIRING_ROW_CAP + 1,
    });

    // STEP 4: stamp leadDays/due per row, resolved from THIS row's own
    // (subjectType, category) — never a flat default. Still uses the SAME
    // resolveLeadDays call the STEP 2 grouping used, so the two can never
    // drift against each other for the same row.
    const stamped = versions.map((version) =>
      toRow(version, now, resolveLeadDays(settings, version.doc.subjectType, version.doc.category))
    );

    // STEP 5 (A4): FILTER — for scope="due", SQL (STEP 2/3's per-group OR) is
    // now the AUTHORITY; every row the fetch returned is already due for its
    // OWN category, so this JS filter is BELT-AND-SUSPENDERS defense-in-depth
    // only, never the primary predicate (compliance-expiring.db.test.ts
    // asserts the SQL fetch alone returns nothing but due:true rows — this
    // filter removing zero rows on top of that is the proof). scope="window"
    // is unaffected: `stamped` is returned as-is, exactly as before.
    const filtered = scope === "due" ? stamped.filter((row) => row.due) : stamped;

    // STEP 6 (A4): truncated reports whether the FETCH (STEP 3) hit its
    // CAP+1 ceiling. For scope="due" this is now honest about DUE rows
    // directly — the SQL OR already excludes not-due rows from the fetch, so
    // "the fetch hit its ceiling" and "more due rows exist beyond the cap"
    // are the same fact (the STEP 5 JS filter no longer changes the count).
    // For scope="window" it stays honest about the operator's chosen window,
    // exactly as before.
    const truncated = versions.length > EXPIRING_ROW_CAP;
    const rows = filtered.length > EXPIRING_ROW_CAP ? filtered.slice(0, EXPIRING_ROW_CAP) : filtered;
    return { rows, truncated };
  });
}
