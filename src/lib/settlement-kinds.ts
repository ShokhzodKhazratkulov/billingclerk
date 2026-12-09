/**
 * Settlement line kinds and — the part that matters — which of them are
 * EARNINGS rather than withholdings.
 *
 * ZERO-SERVER-IMPORT MODULE. It imports nothing. `settlement.ts` cannot serve
 * this role: it does `import prisma from "./db"` (src/lib/settlement.ts:14), so
 * a `"use client"` component importing from it breaks `npm run build` with
 * "Can't resolve 'dns'" while tsc and vitest stay green (defect class C-8).
 * `settlement-preview.tsx` is a client component and renders the SIGN of every
 * line, so it must be able to ask this question without dragging in Prisma.
 *
 * ── Why EARNING_KINDS exists ────────────────────────────────────────────────
 *
 * `kind` is not a label. It is the SIGN DISCRIMINATOR for settlement money.
 * The canonical expression was:
 *
 *     l.kind === "load" ? sum + l.amountCents : sum - l.amountCents
 *
 * Every line stores `amountCents` as a MAGNITUDE (always >= 0) and derives its
 * sign from `kind`. That is fine while "load" is the only way a driver earns.
 * It stops being fine the moment a second earning kind exists: a new member
 * added to the union without touching these tests lands on the ELSE branch and
 * SUBTRACTS. A $2,408 trip earning would post as −$2,408 — a $4,816 swing on
 * one line — and the QBO guard `mappedCents !== payout`
 * (src/lib/qbo/bill-mapper.ts:96-104) cannot catch it, because both sides of
 * that comparison derive from the same `computePayable`.
 *
 * So membership is declared ONCE, here, and every sign test asks this module.
 * Adding a future earning kind is then a one-line change in one place.
 *
 * ── Lockstep ────────────────────────────────────────────────────────────────
 *
 * SETTLEMENT_LINE_KINDS mirrors the DB constraint `SettlementLine_kind_check`.
 * Keep both in lockstep with the migration — the same contract
 * src/lib/validation.ts:37-42 states for its own value sets.
 * `settlement-kinds.test.ts` enforces it by parsing the migration SQL.
 */

/**
 * Every value `SettlementLine.kind` may hold. Mirrors
 * `SettlementLine_kind_check` as LAST re-issued (20260907180000_escrow_fuel_
 * chargeback; settlement-kinds.test.ts resolves the newest migration that
 * defines it).
 */
export const SETTLEMENT_LINE_KINDS = [
  "load",
  "trip",
  "deduction",
  "advance",
  "cod-collected",
  "escrow-release",
] as const;

export type SettlementLineKind = (typeof SETTLEMENT_LINE_KINDS)[number];

/**
 * The kinds that ADD to a driver's pay. Everything not in this set SUBTRACTS.
 *
 * "trip" is a member ahead of the Trip Operations tables that will produce it.
 * That is deliberate: the sign semantics must be correct BEFORE anything can
 * write such a line, not discovered afterwards by a driver who was paid the
 * negative of what they earned.
 *
 * "escrow-release" (Wave D, ACC-8) is the driver's own escrow balance paid
 * back — money the company holds, returned; an EARNING on the statement.
 * Its contribution counterpart is a plain "deduction" line with
 * sourceType "escrow-contribution" (settlement-escrow.ts). This member was
 * added WITH settlement-kinds.test.ts's sign assertions at every layer,
 * exactly as this header demands.
 */
export const EARNING_KINDS: ReadonlySet<string> = new Set<string>(["load", "trip", "escrow-release"]);

/**
 * The kinds that SUBTRACT from driver pay.
 *
 * Declared as its own literal list rather than derived as `!EARNING_KINDS`.
 * That looks redundant and is not: a derived complement makes the
 * exhaustiveness test in settlement-kinds.test.ts a tautology — `x !== !x` is
 * true for every string, so a kind added to SETTLEMENT_LINE_KINDS and to the
 * migration but FORGOTTEN here would sail through a green suite and land on
 * the subtract branch. Two independent reviewers hit that hole in the first
 * version of this module. With two hand-maintained sets, the test can assert
 * that their union IS the vocabulary and their intersection is empty, and a
 * half-added kind fails loudly at the one place able to catch it.
 */
export const WITHHOLDING_KINDS: ReadonlySet<string> = new Set<string>([
  "deduction",
  "advance",
  "cod-collected",
]);

/**
 * True when a line ADDS to driver pay. Takes a bare `string` on purpose:
 * callers reading `kind` off a Prisma row have `string`, not the union, and
 * forcing a cast at every call site is how a bad value slips past unnoticed.
 */
export function isEarningKind(kind: string): boolean {
  return EARNING_KINDS.has(kind);
}

/**
 * True when a line SUBTRACTS from driver pay (deduction, advance recovery,
 * COD already collected by the driver).
 *
 * Reads the declared set, so an unrecognised kind is neither an earning nor a
 * withholding — which is what makes the exhaustiveness assertion meaningful.
 * Runtime money paths branch on isEarningKind, so an unknown kind still
 * subtracts rather than throwing; the DB CHECK is the guard that keeps one
 * from existing, and the lockstep test keeps the CHECK and this file in step.
 */
export function isWithholdingKind(kind: string): boolean {
  return WITHHOLDING_KINDS.has(kind);
}
