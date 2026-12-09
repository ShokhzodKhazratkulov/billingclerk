/**
 * THE VERIFY AGENT'S LIVE RE-DERIVE — moved here UNCHANGED from
 * `src/lib/verify-agent/decide.ts` when the legacy decide path was deleted (R11).
 *
 * This is the REUSE-OR-DIE case that had to be reused. Its only remaining caller
 * is the Agent Inbox's `verify.accept_parsed_value` handler, which writes the
 * document's parsed gross onto the invoice — real money — and which is only
 * allowed to do so because THIS read confirms, inside the same transaction, that
 * the finding the operator is acting on still fires against fresh rows. The
 * deleted `decide.ts` stated the rule that made it shared in the first place,
 * and the rule still binds:
 *
 *   "Two copies of this fact-read would be DEFECT_LOG C-17 with a money write on
 *    the end of one of them: a check tightened here and not there would let the
 *    inbox accept a value this decide path would refuse."
 *
 * There is now exactly one copy, and this file is it.
 *
 * SERVER-ONLY: it reaches `Prisma.TransactionClient`. It opens NO transaction of
 * its own — it runs inside the caller's, deliberately, so there is no TOCTOU
 * window between the re-derive and the money write it authorises.
 */
import "server-only";

import {
  evaluateLoadFindings,
  VERIFY_LEGACY_CUTOFF,
  type VerifyCheckType,
  type VerifyFinding,
} from "@/lib/verify-agent/checks";
import { verificationFactsFromRow } from "@/lib/verify-agent/load-facts";

/**
 * THE LIVE RE-DERIVE, whole. Returns the finding when the SAME checkType still
 * fires against fresh reads, else null.
 */
export async function liveVerifyFinding(
  tx: import("@prisma/client").Prisma.TransactionClient,
  orgId: string,
  loadId: string,
  checkType: VerifyCheckType
): Promise<VerifyFinding | null> {
  const load = await tx.load.findFirst({
    where: {
      id: loadId,
      orgId,
      paymentMethod: "BILL",
      createdAt: { gte: VERIFY_LEGACY_CUTOFF },
      financials: { isNot: null },
    },
    select: {
      id: true,
      loadNumber: true,
      customerName: true,
      status: true,
      createdAt: true,
      // v1.1 identity re-check needs the system VIN + lane and the doc's parsed snapshot.
      vin: true,
      order: {
        select: {
          id: true,
          financials: {
            select: { grossRate: true, invoiceStatus: true, invoiceNumber: true },
          },
          vehicles: {
            where: { voidedAt: null },
            orderBy: { position: "asc" },
            select: { rawVin: true },
          },
          loads: {
            orderBy: [{ splitSequence: "asc" }, { id: "asc" }],
            select: {
              id: true,
              splitSequence: true,
              status: true,
              documents: {
                select: {
                  id: true,
                  filename: true,
                  kind: true,
                  parsedGrossCents: true,
                  parsedData: true,
                  verification: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      },
      origin: true,
      destination: true,
      financials: {
        select: { grossRate: true, invoiceStatus: true, invoiceNumber: true },
      },
      // kind gates comparand eligibility (F1): only kind==="ratecon" docs — never
      // "evidence" (POD/BOL/lumper) — can be the gross/VIN/route comparand. verification
      // carries the v1.2 local-check tri-state for the parse-unconfirmed re-check.
      documents: { select: { id: true, filename: true, kind: true, parsedGrossCents: true, parsedData: true, verification: true, createdAt: true } },
    },
  });
  if (!load) return null; // load gone / became COD / legacy → finding can't hold

  const audits = await tx.auditLog.findMany({
    where: { orgId, entityType: "Load", entityId: loadId, action: "load.update" },
    select: { changes: true, createdAt: true },
  });

  const facts = verificationFactsFromRow(
    load,
    audits.map((audit) => ({ changes: audit.changes, createdAt: audit.createdAt }))
  );
  // v1.1: re-derive ALL live findings and pick the one for THIS card's checkType. Only
  // the SAME checkType counts as "still holds" — a load that flipped from gross-mismatch
  // to no-doc is stale for the mismatch card, and a vin/route finding stands on its own.
  return evaluateLoadFindings(facts).find((f) => f.checkType === checkType) ?? null;
}
