"use client";

import { Select as AntdSelect } from "antd";
import { Buildings, Warning } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import {
  useAssignFactor,
  useFactors,
  useReleaseFactor,
} from "@/lib/hooks/use-factors";

const CARRIER = "__carrier__";

function canAssign(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "accountant";
}

export function FactorAssignmentPanel({
  loadId,
  financialsId,
  assignedFactorId,
  paymentMethod,
  role,
}: {
  loadId: string;
  financialsId: string;
  assignedFactorId: string | null | undefined;
  paymentMethod: "BILL" | "COP" | "COD";
  role: string | undefined;
}) {
  // Include archived rows so an historical assignment never paints as an
  // unknown id. Archived factors stay disabled for NEW assignments.
  const query = useFactors(true);
  const assign = useAssignFactor();
  const release = useReleaseFactor();
  const factors = query.data ?? [];
  const current = factors.find((factor) => factor.id === assignedFactorId) ?? null;
  const pending = assign.isPending || release.isPending;
  const writable = canAssign(role);

  const change = async (value: string) => {
    try {
      if (value === CARRIER) {
        await release.mutateAsync({ financialsId, loadId });
        toast.success("Invoice will remit to your company.");
        return;
      }
      await assign.mutateAsync({ financialsId, factorId: value, loadId });
      toast.success("Factor assigned. Invoice preview and PDF refreshed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Factor assignment failed.");
    }
  };

  return (
    <div className="col-span-2 rounded-md border border-border bg-muted/20 p-3">
      <div className="flex items-start gap-2">
        <Buildings className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" weight="bold" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-foreground">Remit payment to</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            A factor assignment adds the Notice of Assignment to every server-generated invoice. It does not record an advance.
          </p>
        </div>
      </div>

      <AntdSelect
        aria-label="Invoice factor assignment"
        className="mt-2 w-full"
        value={assignedFactorId ?? CARRIER}
        loading={query.isLoading}
        disabled={!writable || pending || query.isLoading}
        onChange={(value) => void change(value)}
        options={[
          { value: CARRIER, label: "Company — not factored" },
          ...factors.map((factor) => ({
            value: factor.id,
            label: `${factor.name}${factor.archivedAt ? " (archived)" : ""}`,
            disabled: Boolean(factor.archivedAt) || paymentMethod !== "BILL",
          })),
        ]}
      />

      {query.error ? (
        <p className="mt-2 text-xs text-danger">{query.error.message}</p>
      ) : null}
      {paymentMethod !== "BILL" && !assignedFactorId ? (
        <div className="mt-2 flex items-start gap-1.5 text-xs text-warning">
          <Warning className="mt-0.5 h-3.5 w-3.5 shrink-0" weight="bold" />
          Driver collection loads do not enter the invoice factoring lifecycle.
        </div>
      ) : null}
      {current ? (
        <div className="mt-2 rounded border border-border bg-background px-2.5 py-2 text-xs text-muted-foreground">
          <div className="font-medium text-foreground">
            {current.name}{current.archivedAt ? " · archived assignment retained" : ""}
          </div>
          {current.remitToAddress ? (
            <div className="mt-1 whitespace-pre-line">{current.remitToAddress}</div>
          ) : (
            <div className="mt-1 text-warning">No remit-to address is configured.</div>
          )}
          <div className="mt-1">
            {current.hasNoaStamp ? "NOA stamp attached" : "Text NOA only — no stamp attached"}
          </div>
        </div>
      ) : null}
    </div>
  );
}
