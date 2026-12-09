/**
 * THE escrow vocabulary (ACC-8, Wave D): account statuses, the money cap,
 * text limits and the three Wave D settlement source types — declared ONCE
 * and mirrored by the CHECKs in prisma/migrations/20260907180000_escrow_
 * fuel_chargeback (escrow-lockstep.test.ts). ZERO-SERVER-IMPORT.
 */
export const ESCROW_STATUSES = ["Active", "Paused", "Closed"] as const;
export type EscrowStatus = (typeof ESCROW_STATUSES)[number];
export const ESCROW_STATUS_LABELS: Readonly<Record<EscrowStatus, string>> = { Active: "Contributing", Paused: "Paused", Closed: "Closed" };
export function isEscrowStatus(v: unknown): v is EscrowStatus { return typeof v === "string" && (ESCROW_STATUSES as readonly string[]).includes(v); }

/** $20,000,000.00 — INT32 cents like every other *Cents column. */
export const MAX_ESCROW_CENTS = 2_000_000_000;
export const ESCROW_TEXT_LIMITS = { reason: 500, notes: 2000 } as const;

/** SettlementLine.sourceType members Wave D added (SettlementLine_sourceType_check). */
export const ESCROW_CONTRIBUTION_SOURCE = "escrow-contribution";
export const ESCROW_RELEASE_SOURCE = "escrow-release";
export const FUEL_CHARGEBACK_SOURCE = "fuel-chargeback";
