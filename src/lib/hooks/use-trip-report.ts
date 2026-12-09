"use client";

import { useQuery } from "@tanstack/react-query";
import type { ReportRow } from "@/lib/report-fields";
import { TRIP_REPORT_ALL_FIELDS } from "@/lib/trip-report-presets";
import { requestJson } from "./request-json";
import { tripReportKey } from "./trip-keys";

export interface TripReportRunResponse {
  rows: ReportRow[];
  count: number;
  truncated: boolean;
  cap: number;
  /** Rows whose money failed validation server-side and is shown as unknown
   *  instead of guessed. Optional on the wire so an older cached response
   *  (or a non-Trip caller) simply carries none. */
  notices?: string[];
}

export function buildTripReportRequest(tripId: string) {
  return {
    fields: [...TRIP_REPORT_ALL_FIELDS],
    filters: { tripId },
  };
}

/** One fresh row set powers every Trip report preset; preset changes are local. */
export function useTripReport(tripId: string | null) {
  return useQuery<TripReportRunResponse>({
    queryKey: tripReportKey(tripId ?? ""),
    queryFn: ({ signal }) =>
      requestJson<TripReportRunResponse>("/api/reports/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildTripReportRequest(tripId ?? "")),
        cache: "no-store",
        signal,
      }),
    enabled: Boolean(tripId),
    staleTime: 0,
  });
}
