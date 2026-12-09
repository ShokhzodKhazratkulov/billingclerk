import "server-only";
/**
 * THE current-version resolver. Every reader that needs "which version of this
 * slot is live" goes through here — a LOOKUP on the partial unique
 * `ComplianceDocVersion_doc_current_key` (`supersededAt IS NULL`), never a sort.
 * A second place spelling that predicate is exactly how two surfaces come to
 * disagree about which med card is current (C-17) — see
 * no-inline-current-version.test.ts, which scans the whole tree for a second
 * `supersededAt` site.
 *
 * Selection is ALWAYS `supersededAt: null`, never `{ not: null }` — a Prisma
 * `{ not: }` on a nullable column drops every NULL row, i.e. every current
 * version (C-1, docs/DEFECT_LOG.md:24).
 */
import type { Prisma } from "@prisma/client";
import { toDayStringUTC } from "@/lib/date-utils";
import { subjectWhere, type ComplianceSubject } from "./subject";

export interface ComplianceVersionRow {
  id: string;
  issuedOn: Date | null;
  expiresOn: Date | null;
  signedOn: Date | null;
  fileKey: string | null;
  filename: string | null;
  documentNumber: string | null;
  issuingAuthority: string | null;
  cdlClass: string | null;
  cdlEndorsements: string[];
  notes: string | null;
  supersededAt: Date | null;
  recordedByEmail: string | null;
  createdAt: Date;
}

export interface ComplianceSlotWithCurrentVersion {
  id: string;
  orgId: string;
  subjectType: string;
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  docClass: string;
  category: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  currentVersion: ComplianceVersionRow | null;
}

const CURRENT_VERSION_SELECT = {
  id: true,
  issuedOn: true,
  expiresOn: true,
  signedOn: true,
  fileKey: true,
  filename: true,
  documentNumber: true,
  issuingAuthority: true,
  cdlClass: true,
  cdlEndorsements: true,
  notes: true,
  supersededAt: true,
  recordedByEmail: true,
  createdAt: true,
} satisfies Prisma.ComplianceDocVersionSelect;

/**
 * Every slot for a subject, each with its current version embedded (null
 * when the slot has never had one). Backs the GET /api/compliance/documents
 * list and the driver/company slots table. ACTIVE-only by default; the
 * caller opts INTO archived rows with `includeArchived` (L4-F4/G1) — the
 * export and expiring readers never pass it, so they stay active-only.
 */
export async function listSlotsWithCurrentVersion(
  tx: Prisma.TransactionClient,
  orgId: string,
  subject: ComplianceSubject,
  options?: { includeArchived?: boolean }
): Promise<ComplianceSlotWithCurrentVersion[]> {
  const docs = await tx.complianceDoc.findMany({
    where: {
      orgId,
      ...(options?.includeArchived ? {} : { archivedAt: null }),
      ...subjectWhere(subject),
    },
    include: {
      versions: {
        where: { supersededAt: null }, // LOOKUP, never `{ not: null }` (C-1)
        select: CURRENT_VERSION_SELECT,
        take: 1,
      },
    },
    orderBy: [{ category: "asc" }],
  });

  return docs.map((doc) => {
    const [currentVersion] = doc.versions;
    return {
      id: doc.id,
      orgId: doc.orgId,
      subjectType: doc.subjectType,
      driverId: doc.driverId,
      truckId: doc.truckId,
      trailerId: doc.trailerId,
      docClass: doc.docClass,
      category: doc.category,
      archivedAt: doc.archivedAt,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      currentVersion: currentVersion ?? null,
    };
  });
}

/**
 * A1 (tree-1 follow-up X-1): DISPLAY-ONLY projection of the UTC day a version
 * was superseded — never a current-ness DECISION. Current-ness is owned
 * exclusively by currentVersionFor/listSlotsWithCurrentVersion/
 * currentVersionByCategory above (the drawer badges "Current" vs "Superseded"
 * by comparing a version's id to THAT resolver's own answer, never by reading
 * this field — see document-version-drawer.tsx). null for the current version
 * (supersededAt is null).
 */
export function supersededOnFor(version: { supersededAt: Date | null }): string | null {
  return version.supersededAt ? toDayStringUTC(version.supersededAt) : null;
}

/** The current version of one specific slot by its docId, or null. */
export async function currentVersionFor(
  tx: Prisma.TransactionClient,
  orgId: string,
  docId: string
): Promise<ComplianceVersionRow | null> {
  return tx.complianceDocVersion.findFirst({
    where: { orgId, docId, supersededAt: null }, // LOOKUP (C-1)
    select: CURRENT_VERSION_SELECT,
  });
}

/**
 * Current versions for several categories of one subject in a single query —
 * the shape the consent gate needs (the requested category's own current
 * version is irrelevant to it; the CONSENT category's is what it checks).
 * Every requested category is present in the returned Map, with `null` when
 * that slot doesn't exist or has no current version, so a caller never
 * mistakes "absent key" for "no consent" via an optional-chaining bug.
 */
export async function currentVersionByCategory(
  tx: Prisma.TransactionClient,
  orgId: string,
  subject: ComplianceSubject,
  categories: readonly string[]
): Promise<Map<string, ComplianceVersionRow | null>> {
  const result = new Map<string, ComplianceVersionRow | null>();
  for (const category of categories) result.set(category, null);
  if (categories.length === 0) return result;

  const docs = await tx.complianceDoc.findMany({
    where: {
      orgId,
      archivedAt: null,
      category: { in: [...categories] },
      ...subjectWhere(subject),
    },
    include: {
      versions: {
        where: { supersededAt: null }, // LOOKUP (C-1)
        select: CURRENT_VERSION_SELECT,
        take: 1,
      },
    },
  });

  for (const doc of docs) {
    const [version] = doc.versions;
    result.set(doc.category, version ?? null);
  }
  return result;
}
