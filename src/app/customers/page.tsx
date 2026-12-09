import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { ContactBook } from "@/components/contact-book";

export default async function CustomersPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <ContactBook />
      </div>
    </AppShell>
  );
}
