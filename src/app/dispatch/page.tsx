import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { DispatchBoard } from "@/components/dispatch-board";

export default async function DispatchPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <DispatchBoard />
    </AppShell>
  );
}
