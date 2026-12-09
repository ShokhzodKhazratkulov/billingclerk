/**
 * Resolve the SOURCE Document id for a recon card, SERVER-SIDE, from its stored payload —
 * never a client value (IDOR class, audit #1: the card id is the only client input on the
 * "Open original" route; this helper resolves WHICH document, not whether it may be served —
 * the caller still runs the Document org-scope + isOrgNamespacedKey checks). Two paths:
 *   1. payload.documentId — the needs-review card's directly-archived .eml;
 *   2. FALLBACK when documentId is absent — payload.evidenceId (server-trusted): resolve
 *      that PaymentEvidence row org-scoped and return its sourceDocumentId (the provenance
 *      stamp for email-sourced evidence). The evidence read is org-scoped (RLS + explicit
 *      orgId), so a card can never dereference another tenant's evidence row.
 * Returns null when neither path yields a Document id (a legacy/paste card has none).
 */
import "server-only";
import type { Prisma } from "@prisma/client";

export async function resolveReconCardDocumentId(
  rawPayload: unknown,
  orgId: string,
  tx: Prisma.TransactionClient
): Promise<string | null> {
  // R11: the card's payload is `InboxItem.proposedArgs` — real JSONB, not a JSON
  // STRING — so there is nothing to parse and no throw to survive, only a shape
  // to check. A non-object payload yields no document, which is the same answer
  // the old `catch` gave.
  if (rawPayload === null || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }
  const p = rawPayload as { documentId?: unknown; evidenceId?: unknown };
  const documentId = typeof p.documentId === "string" && p.documentId ? p.documentId : null;
  const evidenceId = typeof p.evidenceId === "string" && p.evidenceId ? p.evidenceId : null;
  // Needs-review path: the card carries the archived .eml Document id directly.
  if (documentId) return documentId;
  // Fallback: resolve via the matched evidence's provenance stamp (org-scoped read).
  if (!evidenceId) return null;
  const ev = await tx.paymentEvidence.findFirst({
    where: { orgId, id: evidenceId },
    select: { sourceDocumentId: true },
  });
  return ev?.sourceDocumentId ?? null;
}
