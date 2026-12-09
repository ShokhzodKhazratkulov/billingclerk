"use client";

/**
 * Printable work-order sheet route (FLT-2′). Chrome is screen-only via
 * .print-hide; browser print-to-PDF over this page IS the PDF export —
 * mirrors the invoice and statement document pages.
 */
import { useParams } from "next/navigation";
import { AppShell } from "@/components/kit/app-shell";
import { Button } from "@/components/kit/button";
import { ArrowLeft, Printer } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { WorkOrderDocument } from "@/components/maintenance/work-order-document";
import { useFleetUnit } from "@/lib/hooks/use-fleet-units";
import { useOrg } from "@/lib/hooks/use-org";
import { useWorkOrder } from "@/lib/hooks/use-work-orders";
import { workOrderRefusalMessage } from "@/lib/maintenance/refusal-message";

export default function WorkOrderPrintPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "";
  const query = useWorkOrder(id || null);
  const org = useOrg();
  const order = query.data?.order;
  const unit = useFleetUnit(order?.truckId ? "truck" : "trailer", order?.truckId ?? order?.trailerId ?? "");
  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="print-hide mb-6 flex items-center justify-between">
          <Button href={`/fleet?tab=work-orders${id ? `&wo=${encodeURIComponent(id)}` : ""}`} variant="ghost" size="sm"><ArrowLeft /> Back to work orders</Button>
          <Button variant="outline" size="sm" onClick={() => window.print()} disabled={!order}><Printer /> Print</Button>
        </div>
        {query.isPending ? (
          <BlockSkeleton className="h-96" />
        ) : query.error || !order ? (
          <QueryError message={query.error ? workOrderRefusalMessage(query.error) : "Not found"} onRetry={() => void query.refetch()} />
        ) : (
          <WorkOrderDocument order={order} companyName={org.data?.name ?? "Haulspan Command"} unitVin={unit.data?.unit.vin ?? null} />
        )}
      </div>
    </AppShell>
  );
}
