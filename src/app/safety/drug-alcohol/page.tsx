import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { DrugAlcoholSection } from "@/components/safety/drug-alcohol-section";

export default async function DrugAlcoholPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <DrugAlcoholSection />
      </div>
    </AppShell>
  );
}
