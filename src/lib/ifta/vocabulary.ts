/**
 * THE IFTA vocabulary (Wave D): quarter keys, the miles cap, text limits —
 * mirrored by the CHECKs in prisma/migrations/20260907190000_ifta_mileage
 * (ifta-lockstep.test.ts). ZERO-SERVER-IMPORT. The jurisdiction code pattern
 * is the fuel ledger's (one authority for "a jurisdiction").
 */
export const QUARTER_PATTERN = /^[0-9]{4}-Q[1-4]$/;
export const MAX_QUARTER_MILES = 1_000_000;
export const IFTA_TEXT_LIMITS = { source: 200 } as const;
/** How many quarters the picker offers, newest first. */
export const QUARTER_PICKER_COUNT = 8;
export type QuarterKey = `${number}-Q${1 | 2 | 3 | 4}`;
export function isQuarterKey(v: unknown): v is QuarterKey { return typeof v === "string" && QUARTER_PATTERN.test(v); }
