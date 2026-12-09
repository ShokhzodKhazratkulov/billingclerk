import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { RoadsideSection } from "@/components/safety/roadside-section";

export default async function RoadsidePage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <RoadsideSection />
      </div>
    </AppShell>
  );
}
