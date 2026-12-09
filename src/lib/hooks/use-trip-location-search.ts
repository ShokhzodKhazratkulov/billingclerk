"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import {
  canSuggestTripLocationQuery,
  type TripLocationSearchResponse,
  type TripLocationSelection,
} from "@/lib/trips/location-search-contract";
import { requestJson } from "./request-json";

async function search(
  body: object,
  signal?: AbortSignal
): Promise<TripLocationSearchResponse> {
  return requestJson<TripLocationSearchResponse>(
    "/api/trips/location-search",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }
  );
}

export function useTripLocationSuggestions(
  query: string,
  sessionToken: string,
  enabled: boolean
) {
  const normalized = query.trim();
  return useQuery({
    queryKey: ["trips", "location-suggest", sessionToken, normalized],
    queryFn: async ({ signal }) => {
      const result = await search({
        action: "suggest",
        query: normalized,
        sessionToken,
      }, signal);
      if (result.action !== "suggest") throw new Error("Unexpected place-search response.");
      return {
        suggestions: result.suggestions,
        attribution: result.attribution,
      };
    },
    // A query the wire schema would refuse never leaves the browser: an
    // out-of-bounds suggest is a guaranteed 400, not a search.
    enabled: enabled && canSuggestTripLocationQuery(normalized),
    staleTime: Infinity,
    // Search Box calls consume provider quota. A dispatcher typing or changing
    // the query is the trigger; ambient remount/focus/reconnect events are not.
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function useRetrieveTripLocation() {
  return useMutation<
    { location: TripLocationSelection; attribution: string },
    Error,
    { mapboxId: string; sessionToken: string }
  >({
    mutationFn: async ({ mapboxId, sessionToken }) => {
      const result = await search({ action: "retrieve", mapboxId, sessionToken });
      if (result.action !== "retrieve") throw new Error("Unexpected place-search response.");
      return { location: result.location, attribution: result.attribution };
    },
    // A retrieve can expand to Search Box plus permanent Geocoding. One user
    // selection is one attempt; recovery is another explicit selection.
    retry: false,
  });
}
