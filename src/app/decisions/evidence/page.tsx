import { requireOfficePage } from "@/lib/require-office-page";
import { EvidenceExceptionView } from "@/components/inbox/evidence-exception-view";

export default async function EvidenceExceptionPage() {
  await requireOfficePage();
  return <EvidenceExceptionView />;
}
