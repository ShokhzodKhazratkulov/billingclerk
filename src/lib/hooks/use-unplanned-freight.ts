"use client";

import { useQuery } from "@tanstack/react-query";
import type { UnplannedFreightResponse } from "@/lib/trips/types";
import { requestJson } from "./request-json";
import { unplannedFreightKey } from "./trip-keys";

export function useUnplannedFreight() {
  return useQuery<UnplannedFreightResponse>({
    queryKey: unplannedFreightKey,
    queryFn: () => requestJson<UnplannedFreightResponse>("/api/trips/unplanned"),
  });
}
