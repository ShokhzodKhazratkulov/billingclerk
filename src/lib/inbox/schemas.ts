/**
 * Request validation for the inbox read surface.
 *
 * Zod only — no server imports (C-8), same posture as
 * `src/lib/needs-attention/schemas.ts`.
 *
 * WHY EVERY BOUND IS AN EXPLICIT REJECTION AND NOT A SILENT CLAMP: a `limit` of
 * 5000 that quietly becomes 100 teaches a caller that it asked for 5000 and got
 * everything. A 400 that names the bound is the only version of that exchange
 * both sides can act on.
 */
import { z } from "zod";
import { INBOX_VIEWS } from "./list-types";

export const inboxListQuerySchema = z
  .object({
    view: z.enum(INBOX_VIEWS).default("open"),
    /** Producer-declared card class; free-ish text, so bounded rather than enumerated. */
    kind: z.string().trim().min(1).max(100).optional(),
    sourceAgent: z.string().trim().min(1).max(50).optional(),
    /** Free text. Two-character floor: a single character matches most rows and
     *  turns the search into a full scan wearing a filter's clothes. */
    q: z.string().trim().min(2).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: z.string().min(1).max(4096).optional(),
  })
  .strict();

export type InboxListQuery = z.infer<typeof inboxListQuerySchema>;

/** R13 — the legacy-decisions archive lookup. `entityType`/`entityId` are the
 *  same loose (type, id) pair `AgentActionArchive`/`NeedsAttentionItemArchive`
 *  store (schema comment: "Financials", "Load", "Customer", ... — not an FK, so
 *  bounded free text rather than an enum, matching `kind`/`sourceAgent` above). */
export const legacyDecisionsQuerySchema = z
  .object({
    entityType: z.string().trim().min(1).max(100),
    entityId: z.string().trim().min(1).max(100),
  })
  .strict();

export type LegacyDecisionsQuery = z.infer<typeof legacyDecisionsQuerySchema>;
