import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { CollectionReviewPanel } from "@/components/billing/collection-review-panel";
import { BillingView } from "@/components/billing-view";

export default async function BillingPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <CollectionReviewPanel />
      <BillingView />
    </AppShell>
  );
}
