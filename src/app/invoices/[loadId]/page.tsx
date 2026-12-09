import { requireOfficePage } from "@/lib/require-office-page";
import PageContent from "./page-content";

export default async function InvoicePage() {
  await requireOfficePage();
  return <PageContent />;
}
