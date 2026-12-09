"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  TripPilotEventInput,
  TripPilotSummary,
  TripPilotSurface,
} from "@/lib/trips/pilot-contract";
import { requestJson } from "./request-json";

export const tripPilotKey = ["trips", "pilot"] as const;

export function useTripPilot(options?: { enabled?: boolean }) {
  return useQuery<TripPilotSummary>({
    queryKey: tripPilotKey,
    queryFn: () => requestJson<TripPilotSummary>("/api/trips/pilot"),
    enabled: options?.enabled ?? true,
  });
}

function useRecordMutation() {
  const queryClient = useQueryClient();
  return useMutation<{ recorded: boolean }, Error, TripPilotEventInput>({
    mutationFn: (input) => requestJson("/api/trips/pilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      keepalive: true,
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: tripPilotKey });
    },
  });
}

/** Record at most one authenticated user-day per surface, resilient to refresh. */
export function useRecordTripPilotSurface(
  surface: TripPilotSurface | null,
  enabled: boolean
): void {
  const { mutate } = useRecordMutation();
  const sent = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!enabled || !surface || typeof window === "undefined") return;
    const day = new Date().toISOString().slice(0, 10);
    const storageKey = `haulspan:trip-pilot:${surface}:${day}`;
    let eventId = window.sessionStorage.getItem(storageKey);
    if (!eventId) {
      eventId = window.crypto.randomUUID();
      window.sessionStorage.setItem(storageKey, eventId);
    }
    if (sent.current === eventId) return;
    sent.current = eventId;
    mutate(
      { eventId, surface },
      { onError: () => { sent.current = null; } }
    );
  }, [enabled, mutate, surface]);
}
