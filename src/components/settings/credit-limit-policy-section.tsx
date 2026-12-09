"use client";

import { toast } from "@/components/kit/toast";
import { CurrencyDollar } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import type { CreditLimitMode } from "@/lib/credit-limit";
import {
  useCreditLimitPolicy,
  useUpdateCreditLimitPolicy,
} from "@/lib/hooks/use-credit-limit";

const MODE_COPY: Record<CreditLimitMode, { label: string; detail: string }> = {
  off: {
    label: "Off",
    detail: "Show no warning and never refuse a booking.",
  },
  warn: {
    label: "Warn",
    detail: "Show the live exposure and let dispatch continue. This is the default.",
  },
  block: {
    label: "Block",
    detail: "Refuse interactive bookings that would exceed a broker limit.",
  },
};

export function CreditLimitPolicySection() {
  const { data, isLoading, isError } = useCreditLimitPolicy();
  const update = useUpdateCreditLimitPolicy();

  const changeMode = async (mode: CreditLimitMode) => {
    try {
      await update.mutateAsync({ mode });
      toast.success("Credit-limit policy saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save credit policy.");
    }
  };

  return (
    <Card className="gap-5 p-6 sm:p-8">
      <div className="flex items-start gap-3">
        <CurrencyDollar className="mt-0.5 size-5 shrink-0 text-muted-foreground" weight="duotone" />
        <div>
          <h3 className="text-sm font-bold text-foreground">Broker credit limits</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Compare each new load with the broker&apos;s open AR. Exposure is a live
            risk proxy, so post received payments before relying on block mode.
          </p>
        </div>
      </div>
      {isError ? (
        <p className="text-sm text-destructive" role="alert">Credit policy is unavailable.</p>
      ) : (
        <div className="space-y-2">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="credit-limit-mode">
            Booking behavior
          </label>
          <Select
            value={data?.mode ?? "warn"}
            onValueChange={(value) => void changeMode(value as CreditLimitMode)}
            disabled={isLoading || update.isPending}
          >
            <SelectTrigger id="credit-limit-mode" className="w-full sm:w-80">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(MODE_COPY) as CreditLimitMode[]).map((mode) => (
                <SelectItem key={mode} value={mode}>{MODE_COPY[mode].label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {MODE_COPY[data?.mode ?? "warn"].detail}
          </p>
        </div>
      )}
    </Card>
  );
}
