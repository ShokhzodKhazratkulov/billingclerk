import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { AccidentsSection } from "@/components/safety/accidents-section";

export default async function AccidentsPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <AccidentsSection />
      </div>
    </AppShell>
  );
}
