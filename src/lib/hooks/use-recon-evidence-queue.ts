"use client";

/**
 * R12 evidence-exception-surface data layer — the backlog panel, intake stats strip and
 * noise-sender management hooks for /decisions/evidence. Kept separate from
 * use-recon-agent.ts (which already carries the Recon tab's cards + evidence-queue hook)
 * so neither file grows toward the LOC ceiling.
 *
 * C-8: ZERO server imports. Talks ONLY to /api/recon-agent/backlog,
 * /api/recon-agent/intake-stats and /api/recon-agent/noise over fetch.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";

// ── Unparsed-format backlog ───────────────────────────────────────────────────────────

/** Mirrors evidence-backlog.ts's EvidenceBacklogGroup. `openCount`/`expiredCount` are kept
 *  separate (finding 1) — an expired-unreviewed card is not the same fact as a still-open
 *  one, and conflating them into one number reads as "handled" when it isn't. */
export interface EvidenceBacklogGroup {
  domain: string;
  openCount: number;
  expiredCount: number;
  count: number;
  oldestReceivedAt: string;
  sampleSubject: string | null;
}

export const evidenceBacklogKey = ["recon-evidence-backlog"] as const;

/** GET /api/recon-agent/backlog — zero-yield recon_needs_review cards grouped by sender
 *  domain. A longer staleTime than the queue itself (the backlog is a slower-moving
 *  aggregate, not a live worklist). */
export function useEvidenceBacklog() {
  return useQuery<{ groups: EvidenceBacklogGroup[] }>({
    queryKey: evidenceBacklogKey,
    queryFn: () => requestJson<{ groups: EvidenceBacklogGroup[] }>("/api/recon-agent/backlog"),
    staleTime: 60_000,
  });
}

// ── Intake stats strip ────────────────────────────────────────────────────────────────

/** Mirrors evidence-intake-stats.ts's IntakeDayStats. `stuck` (finding 9) is status=
 *  "Processing" (or any unrecognized value) — ingested always equals the sum of the five
 *  named buckets. */
export interface IntakeDayStats {
  day: string;
  ingested: number;
  collected: number;
  skipped: number;
  needsReview: number;
  failed: number;
  stuck: number;
}

export const intakeStatsKey = ["recon-intake-stats"] as const;

/** GET /api/recon-agent/intake-stats[?days=] — last-N-day daily GmailReconIngestion
 *  counts, every day present (even a zero one — see evidence-intake-stats.ts). */
export function useIntakeStats(days?: number) {
  return useQuery<{ days: IntakeDayStats[] }>({
    queryKey: [...intakeStatsKey, days ?? "default"],
    queryFn: () =>
      requestJson<{ days: IntakeDayStats[] }>(
        `/api/recon-agent/intake-stats${days ? `?days=${encodeURIComponent(String(days))}` : ""}`
      ),
    staleTime: 60_000,
  });
}

// ── Noise-sender management (list + remove; add already lives in use-recon-agent.ts's
//    useMarkSenderNoise) ────────────────────────────────────────────────────────────────

export const noiseSendersKey = ["recon-noise-senders"] as const;

/** GET /api/recon-agent/noise — the org's current noise-sender list (R12: the read path
 *  that never existed — see the route's own header for why this closed a real gap). */
export function useNoiseSenders() {
  return useQuery<{ senders: string[] }>({
    queryKey: noiseSendersKey,
    queryFn: () => requestJson<{ senders: string[] }>("/api/recon-agent/noise"),
    staleTime: 30_000,
  });
}

export interface RemoveNoiseSenderResponse {
  ok?: boolean;
  sender?: string;
  error?: string;
}

/** DELETE /api/recon-agent/noise — remove one sender from the org's noise list. On
 *  success invalidates the list (C-4). Does not touch agent-actions: removing a sender
 *  from the list affects only FUTURE mail, never any already-decided card. */
export function useRemoveNoiseSender() {
  const qc = useQueryClient();
  return useMutation<RemoveNoiseSenderResponse, Error, string>({
    mutationFn: (sender) =>
      requestJson<RemoveNoiseSenderResponse>("/api/recon-agent/noise", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sender }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: noiseSendersKey });
    },
  });
}
