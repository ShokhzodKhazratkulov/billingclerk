import { requireOfficePage } from "@/lib/require-office-page";
import Link from "next/link";
import { AppShell } from "@/components/kit/app-shell";
import { ArrowLeft } from "@/components/kit/icons";
import { PageHeader } from "@/components/kit/page-header";
import { FleetPerformanceSection } from "@/components/fleet/fleet-performance-section";

/** /fleet/performance — the per-unit economics report on its own URL (FLT-5);
 *  the same section also lives on /fleet?tab=performance. */
export default async function FleetPerformancePage() {
  await requireOfficePage();
  return (
    <AppShell>
      <div className="haulspan-page-frame space-y-6">
        <Link href="/fleet" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft /> Fleet
        </Link>
        <PageHeader title="Fleet performance" description="Revenue, cost and margin per unit for a period — with what could not be attributed shown, not hidden." />
        <FleetPerformanceSection />
      </div>
    </AppShell>
  );
}
