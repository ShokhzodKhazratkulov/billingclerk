import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { InsuranceSection } from "@/components/safety/insurance-section";

export default async function InsurancePage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <InsuranceSection />
      </div>
    </AppShell>
  );
}
