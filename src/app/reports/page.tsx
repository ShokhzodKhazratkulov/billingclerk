import { requireOfficePage } from "@/lib/require-office-page";
import PageContent from "./page-content";

export default async function ReportsPage() {
  await requireOfficePage();
  return <PageContent />;
}
