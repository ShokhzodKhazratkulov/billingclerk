import { requireOfficePage } from "@/lib/require-office-page";
import type { Metadata } from "next";
import { EmailWorkspace } from "@/components/email/email-workspace";
import { productPageTitle } from "@/brand/identity";

export const metadata: Metadata = {
  title: productPageTitle("Emails"),
};

export default async function EmailsPage() {
  await requireOfficePage();
  return <EmailWorkspace />;
}
