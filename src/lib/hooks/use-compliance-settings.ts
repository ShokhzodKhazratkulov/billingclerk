"use client";

/**
 * TanStack layer for the compliance lead-days settings (FND-2 in-app half).
 * Mirrors the trips settings hooks' shape.
 *
 * C-4: the update mutation invalidates its OWN key (so the settings screen
 * repaints), complianceExpiringKeyRoot (the nav badge and the Expiring tab
 * read per-category thresholds), AND complianceDocsKeyRoot (C1/C2/L4-F1: the
 * Documents/Units/Company slots tables' DQ pill is now ALSO resolved through
 * this same settings map, so a save must repaint every open slots table too,
 * not just the two readers that already consulted it). Falsification: drop
 * either invalidation and an admin who lowers CDL lead days to 10 sees the
 * dropped reader keep its stale answer for 60s (use-compliance.ts's
 * staleTime) / indefinitely (useComplianceDocs has none).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";
import { complianceExpiringKeyRoot } from "./use-compliance";
import { complianceDocsKeyRoot } from "./use-compliance-docs";
import type { ComplianceLeadDaysSettings, ComplianceSettingsPatch } from "@/lib/compliance/settings-contract";

export const complianceSettingsKey = ["compliance", "settings"] as const;

export function useComplianceSettings() {
  return useQuery<ComplianceLeadDaysSettings>({
    queryKey: complianceSettingsKey,
    queryFn: () => requestJson<ComplianceLeadDaysSettings>("/api/settings/compliance"),
  });
}

export function useUpdateComplianceSettings() {
  const qc = useQueryClient();
  return useMutation<ComplianceLeadDaysSettings, Error, ComplianceSettingsPatch>({
    mutationFn: (patch) =>
      requestJson<ComplianceLeadDaysSettings>("/api/settings/compliance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: complianceSettingsKey });
      qc.invalidateQueries({ queryKey: complianceExpiringKeyRoot });
      qc.invalidateQueries({ queryKey: complianceDocsKeyRoot });
      toast.success("Saved");
    },
    onError: (error) => toast.error(error.message),
  });
}
