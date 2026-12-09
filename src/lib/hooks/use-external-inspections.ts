"use client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { requestJson } from "./request-json";
import { customersKey, loadsKey } from "./load-keys";
import { externalInspectionTasksSchema, type ExternalInspectionPolicyInput } from "@/lib/external-inspection/contract";
import type { InspectionProviderId } from "@/lib/external-inspection/providers";
import type { externalDocumentReviewInputSchema } from "@/lib/external-inspection/evidence";

export const externalInspectionSettingsKey = ["external-inspection-settings"] as const;
export const externalInspectionTasksKey = ["external-inspection-tasks"] as const;
export function useExternalInspectionSettings(enabled: boolean) {
  return useQuery({ queryKey: externalInspectionSettingsKey, enabled,
    queryFn: () => requestJson<{ customers: { id: string; name: string; cargoInspectionProviderId: InspectionProviderId | null }[] }>("/api/external-inspections/policies"),
  });
}
export function useSetExternalInspectionPolicy() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: ExternalInspectionPolicyInput) => requestJson<{ saved: true }>("/api/external-inspections/policies", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    }),
    onSuccess: async () => { await Promise.all([
      client.invalidateQueries({ queryKey: externalInspectionSettingsKey }), client.invalidateQueries({ queryKey: customersKey }),
      client.invalidateQueries({ queryKey: loadsKey }), client.invalidateQueries({ queryKey: ["mobile-trip-work"] }),
    ]); },
  });
}
export function useExternalInspectionTasks(enabled = true) {
  return useInfiniteQuery({
    queryKey: externalInspectionTasksKey, enabled, initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => externalInspectionTasksSchema.parse(await requestJson<unknown>(
      `/api/mobile/v1/external-inspections${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
    )),
    getNextPageParam: (page) => page.nextCursor,
  });
}
export function useReviewExternalDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: z.infer<typeof externalDocumentReviewInputSchema>) => requestJson<{ saved: true }>("/api/external-inspections/evidence", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    }),
    onSuccess: async (_, input) => { await Promise.all([
      client.invalidateQueries({ queryKey: loadsKey }), client.invalidateQueries({ queryKey: ["load-documents", input.loadId] }),
      client.invalidateQueries({ queryKey: externalInspectionTasksKey }),
    ]); },
  });
}
