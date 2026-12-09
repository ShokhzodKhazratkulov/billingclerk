"use client";

/**
 * FND-1 — the compliance slots list for one subject (a driver or the
 * company). One row per catalog category: Documents first, then Agreements
 * (docClass split, §10). A row shows the category label, the current
 * version's expiry (if any), and a DQ state badge computed by the pure
 * dq-status.ts mirror — never the enforcement (C-2; write.ts's consent gate
 * is what actually blocks an unauthorized write). Clicking a row opens
 * DocumentVersionDrawer, which owns both "no slot yet" (create) and
 * "slot exists" (history + add version + archive).
 *
 * L4-F4/G1: archived slots (fetched via includeArchived — the export and
 * expiring readers never do) render as a separate, collapsed "Archived"
 * section below the active categories; clicking one opens the SAME drawer in
 * its read-only archived mode (history + Restore, never a write form).
 */
import { useState } from "react";
import { Warning } from "@/components/kit/icons";
import { Badge, type BadgeVariant } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { QueryError } from "@/components/kit/query-state";
import { Skeleton } from "@/components/kit/skeleton";
import { formatDateUTC } from "@/lib/date-utils";
import {
  categoriesForSubject,
  isInternalCategory,
  type ComplianceCategorySpec,
} from "@/lib/compliance/catalog";
import { dqCategoryState, type DqStateKind } from "@/lib/compliance/dq-status";
import { resolveLeadDays } from "@/lib/compliance/settings-contract";
import { canManageComplianceDocuments } from "@/lib/driver-permissions";
import {
  useComplianceDocs,
  type ComplianceSlot,
  type ComplianceSubject,
} from "@/lib/hooks/use-compliance-docs";
import { useComplianceSettings } from "@/lib/hooks/use-compliance-settings";
import { useMe } from "@/lib/hooks/use-me";
import { DocumentVersionDrawer } from "./document-version-drawer";

const STATE_BADGE: Record<DqStateKind, { variant: BadgeVariant; label: string; warn?: boolean }> = {
  missingConsent: { variant: "error", label: "Missing consent" },
  missingDocument: { variant: "neutral", label: "Not on file" },
  expired: { variant: "error", label: "Expired", warn: true },
  expiringSoon: { variant: "warning", label: "Expiring soon", warn: true },
  current: { variant: "success", label: "Current" },
};

function StateBadge({ state }: { state: DqStateKind }) {
  const { variant, label, warn } = STATE_BADGE[state];
  return (
    <Badge variant={variant}>
      {warn ? <Warning weight="fill" aria-hidden /> : null} {label}
    </Badge>
  );
}

interface SlotRow {
  spec: ComplianceCategorySpec;
  slot: ComplianceSlot | null;
  /** The CONSENT category's own current version (for a gated category like
   *  MVR) — needed by dqCategoryState, resolved once by the parent. */
  consentVersion: ComplianceSlot["currentVersion"] | null;
}

interface Selected {
  category: string;
  docId: string | null;
  archived: boolean;
}

function CategoryRow({
  row,
  leadDays,
  onOpen,
}: {
  row: SlotRow;
  /** Resolved (org-settings) lead days for row.spec, or null while settings
   *  are still loading — StateBadgeFor renders a skeleton pill until this
   *  resolves rather than guessing with the catalog default (C1/C2/L4-F1). */
  leadDays: number | null;
  onOpen: () => void;
}) {
  const { spec, slot } = row;
  return (
    <Button
      variant="ghost"
      onClick={onOpen}
      className="flex h-auto w-full items-center justify-between gap-3 rounded-lg border border-border p-3 text-left font-normal hover:bg-muted/40"
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{spec.label}</p>
        {slot?.currentVersion?.expiresOn ? (
          <p className="text-xs text-muted-foreground">
            Expires {formatDateUTC(slot.currentVersion.expiresOn)}
          </p>
        ) : slot?.currentVersion?.signedOn ? (
          <p className="text-xs text-muted-foreground">
            Signed {formatDateUTC(slot.currentVersion.signedOn)}
          </p>
        ) : null}
      </div>
      <StateBadgeFor row={row} leadDays={leadDays} />
    </Button>
  );
}

/** dqCategoryState needs the CONSENT category's own current version, which
 *  the row doesn't otherwise have — resolved by the parent via a lookup map,
 *  passed down through row.consentVersion. Kept as a tiny wrapper so
 *  CategoryRow's own signature stays simple.
 *
 *  C1/C2/L4-F1/L2-F2: `leadDays` is the ORG-RESOLVED threshold (via
 *  useComplianceSettings + resolveLeadDays in the parent), never the raw
 *  catalog default — otherwise this pill and the Expiring tab/nav badge can
 *  disagree about the exact same document the moment an admin saves any
 *  override. `null` (settings still loading) renders a skeleton pill instead
 *  of a guess. */
function StateBadgeFor({ row, leadDays }: { row: SlotRow; leadDays: number | null }) {
  if (leadDays === null) return <Skeleton className="h-6 w-24 rounded-full" />;
  const state = dqCategoryState(row.spec, row.slot?.currentVersion ?? null, row.consentVersion, new Date(), leadDays);
  return <StateBadge state={state.state} />;
}

function ArchivedRow({ slot, label, onOpen }: { slot: ComplianceSlot; label: string; onOpen: () => void }) {
  return (
    <Button
      variant="ghost"
      onClick={onOpen}
      className="flex h-auto w-full items-center justify-between gap-3 rounded-lg border border-border p-3 text-left font-normal hover:bg-muted/40"
    >
      <p className="text-sm font-medium text-foreground">{label}</p>
      <Badge variant="neutral">Archived {slot.archivedAt ? formatDateUTC(slot.archivedAt) : ""}</Badge>
    </Button>
  );
}

export function DocumentSlotsTable({ subject }: { subject: ComplianceSubject }) {
  const { data: slots, isLoading, error, refetch } = useComplianceDocs(subject, { includeArchived: true });
  const { data: settings } = useComplianceSettings();
  const { data: me } = useMe();
  const canManage = canManageComplianceDocuments(me?.role);
  const [selected, setSelected] = useState<Selected | null>(null);

  if (isLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (error) {
    return <QueryError message={error.message} onRetry={() => void refetch()} />;
  }

  const activeSlots = (slots ?? []).filter((slot) => !slot.archivedAt);
  // Internal filings are product-owned evidence, not user-managed compliance
  // slots. Apply the gate to BOTH normal catalog rows and archived rows; the
  // latter arrive as stored slots and otherwise bypass the catalog-row filter.
  const archivedSlots = (slots ?? []).filter(
    (slot) => slot.archivedAt && !isInternalCategory(slot.subjectType, slot.category)
  );
  const byCategory = new Map(activeSlots.map((slot) => [slot.category, slot]));
  const specs = categoriesForSubject(subject.type).filter((spec) => !spec.internal);
  const labelFor = (category: string) => specs.find((s) => s.category === category)?.label ?? category;
  const withConsent = (spec: ComplianceCategorySpec): SlotRow => ({
    spec,
    slot: byCategory.get(spec.category) ?? null,
    consentVersion: spec.requiresConsent ? byCategory.get(spec.requiresConsent)?.currentVersion ?? null : null,
  });

  const documentRows = specs.filter((spec) => spec.docClass === "Document").map(withConsent);
  const agreementRows = specs.filter((spec) => spec.docClass === "Agreement").map(withConsent);
  // Filing (§0.3/D-1): dated instruments that neither expire nor require a
  // signature — a lease, a title, an MC certificate. Third group, same shape.
  const filingRows = specs.filter((spec) => spec.docClass === "Filing").map(withConsent);

  const leadDaysFor = (spec: ComplianceCategorySpec): number | null =>
    settings ? resolveLeadDays(settings, spec.subjectType, spec.category) : null;

  const openDrawer = (row: SlotRow) =>
    setSelected({ category: row.spec.category, docId: row.slot?.id ?? null, archived: false });
  const openArchived = (slot: ComplianceSlot) =>
    setSelected({ category: slot.category, docId: slot.id, archived: true });

  return (
    <div className="space-y-5">
      {documentRows.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Documents
          </h4>
          <div className="space-y-2">
            {documentRows.map((row) => (
              <CategoryRow
                key={row.spec.category}
                row={row}
                leadDays={leadDaysFor(row.spec)}
                onOpen={() => openDrawer(row)}
              />
            ))}
          </div>
        </section>
      )}
      {agreementRows.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Agreements
          </h4>
          <div className="space-y-2">
            {agreementRows.map((row) => (
              <CategoryRow
                key={row.spec.category}
                row={row}
                leadDays={leadDaysFor(row.spec)}
                onOpen={() => openDrawer(row)}
              />
            ))}
          </div>
        </section>
      )}
      {filingRows.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Filings
          </h4>
          <div className="space-y-2">
            {filingRows.map((row) => (
              <CategoryRow
                key={row.spec.category}
                row={row}
                leadDays={leadDaysFor(row.spec)}
                onOpen={() => openDrawer(row)}
              />
            ))}
          </div>
        </section>
      )}
      {archivedSlots.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Archived
          </h4>
          <div className="space-y-2">
            {archivedSlots.map((slot) => (
              <ArchivedRow
                key={slot.id}
                slot={slot}
                label={labelFor(slot.category)}
                onOpen={() => openArchived(slot)}
              />
            ))}
          </div>
        </section>
      )}
      {specs.length === 0 && (
        <p className="text-sm text-muted-foreground">No document categories are configured for this subject yet.</p>
      )}
      {selected && (
        <DocumentVersionDrawer
          key={`${selected.category}:${selected.docId ?? "new"}`}
          subject={subject}
          category={selected.category}
          docId={selected.docId}
          archived={selected.archived}
          canManage={canManage}
          open
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
