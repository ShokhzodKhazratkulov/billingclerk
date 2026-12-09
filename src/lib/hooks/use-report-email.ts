"use client";

/**
 * Mutation for POST /api/reports/email (P5 #31). The requestId comes from the
 * CALLER (the dialog mints one per open, gatekeep F7) so two clicks that slip
 * past the isPending guard carry the SAME key and collapse to one send. A
 * definitive server failure releases the claim, so retrying the same id is
 * safe; an ambiguous failure keeps it — the retry reads back "duplicate"
 * instead of double-sending. No cache invalidation: emailing a report changes
 * no queried data.
 */
import { useMutation } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
import type { ReportFilters } from "@/lib/report-fields";

export interface ReportEmailPayload {
  fields: string[];
  filters: ReportFilters;
  groupBy?: string[];
  to: string;
  title: string;
  requestId: string;
}

export function useSendReportEmail() {
  return useMutation<{ sent: boolean; duplicate: boolean }, Error, ReportEmailPayload>({
    mutationFn: (payload) =>
      requestJson("/api/reports/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
  });
}
