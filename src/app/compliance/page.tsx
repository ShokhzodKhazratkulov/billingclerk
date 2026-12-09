import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { ComplianceSection } from "@/components/compliance/compliance-section";

export default async function CompliancePage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <ComplianceSection />
      </div>
    </AppShell>
  );
}
