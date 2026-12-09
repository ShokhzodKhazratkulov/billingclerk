import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { UnitDetail } from "@/components/fleet/unit-detail";
import { isFleetUnitKind } from "@/lib/fleet/validation";
import { EmptyState } from "@/components/empty-state";

export default async function FleetUnitPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  await requireOfficePage();
  const { kind, id } = await params;
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        {isFleetUnitKind(kind) && id ? (
          <UnitDetail kind={kind} id={id} />
        ) : (
          <EmptyState title="Unit not found" description="That link does not point at a truck or a trailer." />
        )}
      </div>
    </AppShell>
  );
}
