import type { Metadata } from "next";
import { productPageTitle } from "@/brand/identity";
import { requireOfficePage } from "@/lib/require-office-page";
import { ExternalInspectionOffice } from "@/components/external-inspection-office";

export const metadata: Metadata = { title: productPageTitle("External inspections") };

export default async function ExternalInspectionsPage() {
  await requireOfficePage();
  return <ExternalInspectionOffice />;
}
