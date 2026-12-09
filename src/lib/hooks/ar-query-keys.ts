/**
 * THE AR FOLLOW-UPS QUERY KEY — what survived `use-agent-actions.ts` when the
 * legacy Agent Inbox hooks were deleted (R11).
 *
 * `arFollowUpsKey` is not about the legacy queue at all: it keys the broker
 * PAUSES strip, which reads `ArFollowUp` — a domain table the flip does not
 * touch. Two consumers still need it, and both must resolve the SAME array
 * identity or a mutation would invalidate a cache nobody reads (DEFECT_LOG C-4):
 *
 *   · `use-invoice-call.ts`   — the manual promise/dispute logger,
 *   · `use-inbox-actions.ts`  — the `ar.mark_disputed` action's invalidation.
 *
 * ZERO SERVER IMPORTS BY LAW (C-8). Both consumers are `"use client"`, and the
 * module this key used to live in also exported server-shaped types; splitting
 * the key out is what keeps a client import from ever dragging one back in.
 */

/** The broker follow-up/pause strip. */
export const arFollowUpsKey = ["ar-follow-ups"] as const;
