"use client";

import { toast } from "@/components/kit/toast";
import { Card } from "@/components/kit/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Skeleton } from "@/components/kit/skeleton";
import { QueryError } from "@/components/kit/query-state";
import {
  useSettlementPolicySettings,
  useUpdateSettlementPolicy,
  type SettlementPolicyUpdate,
} from "@/lib/hooks/use-settlement-policy";
import {
  SETTLEMENT_ELIGIBILITY_BASES,
  SETTLEMENT_ELIGIBILITY_BASIS_LABELS,
  type SettlementEligibilityBasis,
} from "@/lib/settlement-eligibility-basis";
import {
  COD_POLICY_LABELS,
  COD_SETTLEMENT_POLICIES,
  type CodSettlementPolicy,
} from "@/lib/settlement-policy";

export function SettlementPolicyCard() {
  const settings = useSettlementPolicySettings();
  const update = useUpdateSettlementPolicy();

  if (settings.isLoading) {
    return <Card className="space-y-3 p-6 sm:p-8"><Skeleton className="h-5 w-48" /><Skeleton className="h-10 w-full" /></Card>;
  }
  if (settings.error) {
    return <QueryError message={settings.error.message} onRetry={() => void settings.refetch()} />;
  }
  if (!settings.data) return null;

  const save = async (input: SettlementPolicyUpdate) => {
    try {
      await update.mutateAsync(input);
      toast.success("Settlement policy saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save settlement policy.");
    }
  };

  return (
    <Card className="space-y-5 p-6 sm:p-8">
      <div>
        <h3 className="text-base font-semibold text-foreground">Settlement policy</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Controls which delivered loads enter a Draft and how COD proposals are generated.
        </p>
      </div>

      <div className="grid gap-1.5 text-sm font-medium text-foreground">
        <span>Load eligibility date</span>
        <Select
          value={settings.data.eligibilityBasis}
          onValueChange={(value) => void save({ eligibilityBasis: value as SettlementEligibilityBasis })}
          disabled={update.isPending}
        >
          <SelectTrigger aria-label="Settlement load eligibility date">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SETTLEMENT_ELIGIBILITY_BASES.map((basis) => (
              <SelectItem key={basis} value={basis}>
                {SETTLEMENT_ELIGIBILITY_BASIS_LABELS[basis]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          New Drafts snapshot this setting; finalized statements do not recalculate when it changes.
        </p>
      </div>

      <div className="grid gap-1.5 text-sm font-medium text-foreground">
        <span>Organization COD default</span>
        <Select
          value={settings.data.orgPolicy}
          onValueChange={(value) => void save({ orgPolicy: value as CodSettlementPolicy })}
          disabled={update.isPending}
        >
          <SelectTrigger aria-label="Organization COD settlement policy">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {COD_SETTLEMENT_POLICIES.map((policy) => (
              <SelectItem key={policy} value={policy}>{COD_POLICY_LABELS[policy]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-3">
        <div>
          <p className="text-sm font-medium text-foreground">Driver overrides</p>
          <p className="text-xs text-muted-foreground">Inherit uses the organization default above.</p>
        </div>
        {settings.data.drivers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No drivers yet.</p>
        ) : (
          settings.data.drivers.map((driver) => (
            <div key={driver.id} className="grid gap-2 border-t border-border pt-3 sm:grid-cols-[1fr_220px] sm:items-center">
              <span className="text-sm text-foreground">{driver.name}</span>
              <Select
                value={driver.codSettlementPolicy ?? "inherit"}
                onValueChange={(value) => void save({
                  driverId: driver.id,
                  driverPolicy: value === "inherit" ? null : value as CodSettlementPolicy,
                })}
                disabled={update.isPending}
              >
                <SelectTrigger aria-label={`COD settlement policy for ${driver.name}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit ({COD_POLICY_LABELS[settings.data.orgPolicy]})</SelectItem>
                  {COD_SETTLEMENT_POLICIES.map((policy) => (
                    <SelectItem key={policy} value={policy}>{COD_POLICY_LABELS[policy]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
