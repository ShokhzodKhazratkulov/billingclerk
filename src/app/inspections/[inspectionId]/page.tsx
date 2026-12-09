import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";
import { requireOfficePage } from "@/lib/require-office-page";
import PageContent from "./page-content";

export const metadata: Metadata = { title: productPageTitle("Inspection") };

export default async function InspectionBolPage() {
  await requireOfficePage();
  return <PageContent />;
}
