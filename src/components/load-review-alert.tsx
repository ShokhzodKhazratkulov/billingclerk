"use client";

import { WarningCircle } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { useConfirmLoadReview } from "@/lib/hooks/use-load-review";
import { formatUSD } from "@/lib/money";
import { toast } from "@/components/kit/toast";

export function loadReviewConfirmation(vin: string | null, grossRateCents: number | null | undefined) {
  const displayedVin = vin?.trim() || "Not provided";
  const displayedGross = grossRateCents == null ? "Not provided" : formatUSD(grossRateCents);
  return {
    title: "Confirm gross rate and VIN?",
    body: `Gross rate: ${displayedGross}. VIN: ${displayedVin}. You are confirming these values match the source document.`,
    displayedVin,
    displayedGross,
  };
}

export function LoadReviewAlert({
  loadId,
  vin,
  grossRateCents,
}: {
  loadId: string;
  vin: string | null;
  grossRateCents: number | null | undefined;
}) {
  const confirmDialog = useConfirm();
  const confirmReview = useConfirmLoadReview();
  const copy = loadReviewConfirmation(vin, grossRateCents);
  const submit = async () => {
    const accepted = await confirmDialog({
      title: copy.title,
      body: copy.body,
      confirmLabel: "Confirm values",
      destructive: false,
    });
    if (!accepted) return;
    confirmReview.mutate(loadId, {
      onSuccess: () => toast.success("Gross rate and VIN confirmed."),
      onError: (error) => toast.error(error.message),
    });
  };
  return (
    <div className="rounded-lg border border-warning/40 bg-warning-bg p-4 space-y-3">
      <div className="flex items-start gap-2.5">
        <WarningCircle className="mt-0.5 size-5 shrink-0 text-warning" weight="fill" />
        <div>
          <p className="text-sm font-semibold text-foreground">Gross rate or VIN needs review</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Compare both values with the rate confirmation, edit them below if needed, then confirm.
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 rounded-md border border-warning/30 bg-background/70 p-3 text-xs">
        <div>
          <dt className="text-muted-foreground">Gross rate</dt>
          <dd className="mt-1 font-semibold tabular-nums text-foreground">{copy.displayedGross}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">VIN</dt>
          <dd className="mt-1 break-all font-mono font-semibold text-foreground">{copy.displayedVin}</dd>
        </div>
      </dl>
      <Button
        type="button"
        size="sm"
        disabled={confirmReview.isPending}
        onClick={submit}
      >
        {confirmReview.isPending ? "Confirming…" : "Confirm gross rate & VIN"}
      </Button>
    </div>
  );
}
