import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { ClaimDetail } from "@/components/claims/claim-detail";

export default async function ClaimDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOfficePage();
  const { id } = await params;
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <ClaimDetail id={id} />
      </div>
    </AppShell>
  );
}
