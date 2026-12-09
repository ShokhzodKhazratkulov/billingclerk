"use client";

import { useMutation } from "@tanstack/react-query";
import {
  tripExperienceBatchSchema,
  tripExperienceIdSchema,
  type TripExperienceBatchInput,
  type TripExperienceBatchReceipt,
  type TripExperienceEventInput,
} from "@/lib/trips/experience-contract";
import { requestJson } from "./request-json";

const SESSION_STORAGE_KEY = "haulspan:trip-experience:session";

interface SessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type TripExperienceEventDraft = Pick<
  TripExperienceEventInput,
  "eventName" | "resultCode"
> &
  Partial<
    Pick<
      TripExperienceEventInput,
      "tripId" | "durationMs" | "loadCount" | "candidateCount" | "stopCount"
    >
  >;

export interface TripExperienceIdentityOptions {
  sessionId?: string | null;
  storage?: SessionStorageLike | null;
  randomUUID?: () => string;
}

function browserStorage(): SessionStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function browserRandomUUID(): string {
  if (typeof globalThis.crypto?.randomUUID !== "function") {
    throw new Error("Secure browser UUID generation is unavailable");
  }
  return globalThis.crypto.randomUUID();
}

export function tripExperienceSessionId(
  storage: SessionStorageLike | null = browserStorage(),
  randomUUID: () => string = browserRandomUUID
): string | null {
  if (!storage) return null;
  try {
    const existing = storage.getItem(SESSION_STORAGE_KEY);
    if (existing && tripExperienceIdSchema.safeParse(existing).success) {
      return existing;
    }
    const created = randomUUID();
    tripExperienceIdSchema.parse(created);
    storage.setItem(SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return null;
  }
}

/** Mint a retry-stable batch before sending it; org/user are never client fields. */
export function prepareTripExperienceBatch(
  drafts: readonly TripExperienceEventDraft[],
  options: TripExperienceIdentityOptions = {}
): TripExperienceBatchInput {
  const randomUUID = options.randomUUID ?? browserRandomUUID;
  const storage =
    options.storage !== undefined ? options.storage : browserStorage();
  const sessionId =
    options.sessionId !== undefined
      ? options.sessionId
      : tripExperienceSessionId(storage, randomUUID);
  return tripExperienceBatchSchema.parse({
    events: drafts.map((draft) => ({
      eventId: randomUUID(),
      sessionId,
      tripId: draft.tripId ?? null,
      eventName: draft.eventName,
      resultCode: draft.resultCode,
      durationMs: draft.durationMs ?? null,
      loadCount: draft.loadCount ?? null,
      candidateCount: draft.candidateCount ?? null,
      stopCount: draft.stopCount ?? null,
    })),
  });
}

export function sendTripExperienceBatch(
  input: TripExperienceBatchInput,
  signal?: AbortSignal
): Promise<TripExperienceBatchReceipt> {
  return requestJson<TripExperienceBatchReceipt>("/api/trips/experience-events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    keepalive: true,
    signal,
  });
}

export function useRecordTripExperienceEvents() {
  return useMutation<
    TripExperienceBatchReceipt,
    Error,
    TripExperienceBatchInput
  >({
    mutationFn: (input) => sendTripExperienceBatch(input),
    // The caller passes already-minted event ids, so one network retry is safe.
    retry: 1,
  });
}
