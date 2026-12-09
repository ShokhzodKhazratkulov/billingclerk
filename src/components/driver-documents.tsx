"use client";

/**
 * FND-1 — the compliance block on a driver's profile. Retired (F-2): this
 * used to own a full typed-document CRUD form against the DriverDocument
 * table (License/MedicalCard/Insurance/Other). Its routes are gone; the
 * client stopped selecting the table in release 1 (PR #435, @@ignore), the
 * table itself was dropped in release 2 (migration 20260829160000). This is now a
 * thin wrapper around DocumentSlotsTable, subject-scoped to this driver,
 * plus the DOT package export action.
 */
import { FileZip } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { DocumentSlotsTable } from "@/components/compliance/document-slots-table";
import { canExportDotPackage, complianceExportUrl } from "@/lib/compliance-ui";
import { useMe } from "@/lib/hooks/use-me";

export const DriverDocuments: React.FC<{ driverId: string }> = ({ driverId }) => {
  const { data: me } = useMe();

  return (
    <section aria-label="Driver documents" className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">Documents</h3>
        {canExportDotPackage(me?.role) && (
          <Button href={complianceExportUrl(driverId)} variant="outline" size="sm">
            <FileZip weight="bold" /> DOT ZIP
          </Button>
        )}
      </div>
      <DocumentSlotsTable subject={{ type: "Driver", id: driverId }} />
    </section>
  );
};
