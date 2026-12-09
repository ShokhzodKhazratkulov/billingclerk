import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { DriversSection } from "@/components/drivers-section";

export default async function DriversPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <DriversSection />
      </div>
    </AppShell>
  );
}
