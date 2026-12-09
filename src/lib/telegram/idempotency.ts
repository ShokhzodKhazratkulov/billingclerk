/**
 * Idempotency claim for the bot's INLINE update paths (voice + text intents).
 *
 * Documents dedup via IngestionJob.updateId, but voice/text execute inside the
 * webhook request. If our 200 lands too slowly (model latency, cold start),
 * Telegram re-delivers the update and the intent runs twice — a second "mark
 * delivered" reply, a stacked snooze, double LLM spend. The first delivery
 * claims (orgId, updateId) here; the replay's insert hits the unique
 * constraint and the caller drops the update BEFORE any paid model call.
 *
 * A non-unique DB error propagates (fail closed): the handler's catch replies
 * visibly rather than risking a silent duplicate execution.
 */
import { withOrg } from "@/lib/with-org";
import { isUniqueViolation } from "@/lib/prisma-errors";

export async function claimUpdate(orgId: string, updateId: number): Promise<boolean> {
  try {
    // ProcessedUpdate is RLS-governed → write inside withOrg (GUC set).
    await withOrg(orgId, (tx) =>
      tx.processedUpdate.create({ data: { orgId, updateId: BigInt(updateId) } })
    );
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false; // duplicate delivery — already claimed
    throw e;
  }
}
