import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { FleetSection } from "@/components/fleet/fleet-section";

export default async function FleetPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <FleetSection />
      </div>
    </AppShell>
  );
}
