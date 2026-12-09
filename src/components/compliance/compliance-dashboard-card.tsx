"use client";

import { useRouter } from "next/navigation";
import { StatCard } from "@/components/stat-card";
import { KPISkeleton } from "@/components/kit/query-state";
import {
  complianceAttentionTone,
  MAX_ALERT_WINDOW_DAYS,
} from "@/lib/compliance-shared";
import { useExpiringDocuments } from "@/lib/hooks/use-compliance";

export function ComplianceDashboardCard() {
  const router = useRouter();
  // §0.5/R-4: scope="due" — per-category lead days, not a flat 30 (C-52: the
  // label must not promise a rule the query does not run).
  const { data, isLoading, isError } = useExpiringDocuments(MAX_ALERT_WINDOW_DAYS, false, "due");

  if (isLoading) return <KPISkeleton />;

  const rows = data?.rows ?? [];
  const count = rows.length;
  return (
    <StatCard
      label="Docs due for renewal"
      value={isError ? "—" : `${count}${data?.truncated ? "+" : ""}`}
      accent={isError ? undefined : complianceAttentionTone(rows)}
      onClick={() => router.push("/compliance")}
      hint={isError ? "Open compliance" : `${count} need attention`}
    />
  );
}
