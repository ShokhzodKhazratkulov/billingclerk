import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { SettlementsSection } from "@/components/settlements-section";

export default async function SettlementsPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <SettlementsSection />
      </div>
    </AppShell>
  );
}
