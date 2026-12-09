/**
 * The few types and error predicates every inspection module shares.
 *
 * Deliberately tiny and import-light: it pulls in Prisma types and the db
 * client only. Both inspection.ts and inspection-evidence-write.ts import from
 * HERE rather than from each other, so the import graph stays a tree — an
 * eager module-scope value on a cycle is only wrong under some import orders,
 * which is the worst kind of wrong to debug.
 */
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/db";
import type { PhotoAngle } from "@/lib/inspection-shared";

export type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Thrown to ROLL BACK an evidence insert (photo/damage) when a concurrent sign
 * landed between the pre-insert status read and the insert (F9 / legal
 * integrity). The route catches it and answers 409 — the same "phase signed"
 * shape as a pre-check conflict. Throwing (not returning) is deliberate: only
 * an uncaught throw aborts the surrounding withOrg tx and undoes the insert.
 */
export class PhaseSignedError extends Error {
  constructor() {
    super("This phase has already been signed.");
    this.name = "PhaseSignedError";
  }
}

/** True for the throw the route must translate to a 409 (not a 500). */
export function isPhaseSignedError(error: unknown): error is PhaseSignedError {
  return error instanceof PhaseSignedError;
}

/**
 * A foreign-key violation (Postgres 23503, Prisma P2003).
 *
 * Both condition links are ON DELETE NO ACTION, so a link created BETWEEN a
 * delete route's unlink and its delete makes the end-of-statement check fire.
 * Nothing is lost — the whole transaction rolls back and the next attempt
 * unlinks the new reference too — so the honest answer is a retryable 409, not
 * the 500 a generic catch would produce.
 */
export function isForeignKeyConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "P2003" || code === "23503";
}

/** Uniform mutation result: count-0 updateMany collapses "not found" and
 *  "illegal transition / already signed" into one conflict (route → 409). */
export type InspectionMutationResult =
  /** `removedMarkIds` appears ONLY when the signature reconciled marks away, so
   *  an ordinary sign's result stays `{ ok: true }` exactly as before. */
  | { ok: true; replayed?: true; removedMarkIds?: string[] }
  | { ok: false; reason: "conflict" }
  | { ok: false; reason: "insufficient_evidence"; missingAngles: PhotoAngle[] };

/**
 * Serialize a phase transition against every other write to this inspection.
 *
 * `SELECT … FOR UPDATE OF o` on the owning Order. It lives HERE, not in
 * `inspection.ts`, because the sign path is not the only writer that has to
 * take it: under READ COMMITTED a damage INSERT can interleave between
 * `signPickup`'s `inspectionDamage.count` and its `updateMany`, so a committed
 * mark and a non-null clean claim end up on the same row — the coherence rule
 * the schema comment promises would then hold only by luck. Every writer that
 * can change the answer to "does this phase have marks" takes this lock before
 * its guard reads, and the sign transition takes it first thing.
 *
 * `inspection.ts` and `inspection-evidence-write.ts` both import it from this
 * module rather than from each other, so the import graph stays a tree.
 */
export async function lockInspectionOrder(
  orgId: string,
  inspectionId: string,
  tx: Db
): Promise<void> {
  await tx.$queryRaw`
    SELECT o.id
    FROM "Order" o
    JOIN "LoadInspection" i
      ON i."orderId" = o.id AND i."orgId" = o."orgId"
    WHERE i.id = ${inspectionId} AND i."orgId" = ${orgId}
    FOR UPDATE OF o
  `;
}

/** Serialize evidence creation/signing with P6 Vehicle identity mutations. */
