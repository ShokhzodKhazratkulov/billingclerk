import type { QueryClient } from "@tanstack/react-query";
import { tripAnalyticsKeyRoot } from "./operational-analytics-keys";

export const settlementsKey = ["settlements"] as const;
export const settlementStatementKeyRoot = ["settlement-statement"] as const;
export const weeklyStatementsKeyRoot = ["weekly-statements"] as const;
export const tmaSettlementKey = ["tma", "settlement"] as const;
export const settlementPolicyKey = ["settlement-policy"] as const;

/** C-4: every statement mutation refreshes every cross-screen consumer. */
export async function invalidateSettlementCaches(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: settlementsKey }),
    queryClient.invalidateQueries({ queryKey: settlementStatementKeyRoot }),
    queryClient.invalidateQueries({ queryKey: weeklyStatementsKeyRoot }),
    queryClient.invalidateQueries({ queryKey: tmaSettlementKey }),
    queryClient.invalidateQueries({ queryKey: ["loads"] }),
    queryClient.invalidateQueries({ queryKey: ["deduction-plans"] }),
    queryClient.invalidateQueries({ queryKey: ["recurring-deductions"] }),
    queryClient.invalidateQueries({ queryKey: tripAnalyticsKeyRoot }),
    // Wave D: finalize consumes the driver's escrow release request and stamps
    // charged-back fuel purchases; void restores/frees them. Literal roots
    // (use-escrow.ts escrowKeyRoot / use-fuel.ts fuelKeyRoot), the same way
    // "loads" and "deduction-plans" are named above, to keep this module
    // import-free of the feature hooks (C-4).
    queryClient.invalidateQueries({ queryKey: ["escrow"] }),
    queryClient.invalidateQueries({ queryKey: ["fuel"] }),
  ]);
}
