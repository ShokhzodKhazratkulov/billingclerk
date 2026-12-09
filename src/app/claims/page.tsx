import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { ClaimsTable } from "@/components/claims/claims-table";

export default async function ClaimsPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <ClaimsTable />
      </div>
    </AppShell>
  );
}
