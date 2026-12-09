import { requireOfficePage } from "@/lib/require-office-page";
import PageContent from "./page-content";

export default async function WorkOrderPrintPage() {
  await requireOfficePage();
  return <PageContent />;
}
