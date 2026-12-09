/**
 * Money-verify agent (PR D3) — the cron/run stage. Orchestrates ONE org's verify
 * pass: (a) EXPIRE stale open verify cards whose condition resolved or whose numbers
 * drifted (per-card guarded flip, payload-fingerprint compare — mirrors ar-agent
 * run.ts step 3.5); (b) SWEEP checks 1-3 over BILL loads created ≥ the legacy cutoff;
 * (c) UPSERT exactly ONE open card per (loadId, checkType) — never re-card an
 * already-open identical finding (fingerprint match), and when the fingerprint
 * CHANGED, expire the old card in the same pass so the fresh one replaces it.
 *
 * SERVER-ONLY: db/with-org. Never import from a client bundle (C-8).
 *
 * DOCTRINE (locked): runtime AI = NONE (extraction was snapshotted at ingest). The
 * agent NEVER mutates money — a card is informational; Approve = acknowledge (status
 * flip only), Dismiss = dismissed. No send, no ladder, no autonomy.
 *
 * STALE-DERIVATIVE lesson (DEFECT_LOG D-2026-0709-3): a card's payload is a FROZEN
 * snapshot. EVERY run expires cards whose underlying condition has drifted BEFORE
 * proposing new ones — the expiry pass runs FIRST and its writes commit before the
 * propose reads, so a re-fingerprinted finding cleanly replaces the old card instead
 * of stacking a duplicate. Decide-time re-checks the LIVE condition (decide.ts GATE).
 *
 * All queries under withOrg (RLS). The decision logic is PURE (checks.ts) — this file
 * only does the RLS-governed I/O + the guarded card lifecycle.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";
import {
  evaluateLoadFindings,
  VERIFY_ACTION_TYPE,
  VERIFY_LEGACY_CUTOFF,
  type VerifyFinding,
} from "@/lib/verify-agent/checks";
import { verificationFactsFromRow } from "@/lib/verify-agent/load-facts";
import {
  VERIFY_AGENT,
  VERIFY_SOURCE_AGENT,
  VERIFY_SOURCE_TYPE,
  VERIFY_ENTITY_TYPE,
  VERIFY_OPEN_STATUS,
  VERIFY_STATUS_ACKNOWLEDGED,
  VERIFY_STATUS_DISMISSED,
  VERIFY_STATUS_EXPIRED,
  verifySourceId,
  readFingerprint,
} from "@/lib/verify-agent/constants";
import {
  boundedAgentRunErrorCode,
  finishAgentRun,
  startAgentRun,
  type AgentRunTrigger,
} from "@/lib/inbox/agent-run";
import { upsertInboxItem, resolveStaleInboxItems } from "@/lib/inbox/producers";
import { inboxDedupeKey, type InboxItemKind } from "@/lib/inbox/contract";
import { inboxProposalHash } from "@/lib/inbox/fingerprint";

/** The agent's identity constants + `readFingerprint` live in the PURE
 *  `./constants.ts` so the Needs Attention verify handler can import them
 *  without dragging this module's `db`/`with-org` graph in (and without the
 *  registry↔run cycle that would create). Re-exported here so every existing
 *  importer of `@/lib/verify-agent/run` is unchanged. */
export {
  VERIFY_AGENT,
  VERIFY_SOURCE_AGENT,
  VERIFY_SOURCE_TYPE,
  VERIFY_ENTITY_TYPE,
  VERIFY_OPEN_STATUS,
  VERIFY_STATUS_ACKNOWLEDGED,
  VERIFY_STATUS_DISMISSED,
  VERIFY_STATUS_EXPIRED,
  readFingerprint,
};

/** One org's verify-agent run result (surfaced in the cron response + Run-now toast). */
export interface VerifyAgentRunResult {
  orgId: string;
  /** Open cards flipped to Expired this run (condition resolved OR fingerprint changed). */
  expired: number;
  /** Fresh cards created this run. */
  created: number;
  /** Total open (Proposed) verify cards AFTER this run. */
  openTotal: number;
}

/**
 * Run the money-verify pass for one org. Best-effort by construction (the caller —
 * the verify cron — wraps this per-org in try/catch), but each write is also guarded
 * so a partial run is safe to re-run: the expiry is idempotent (a converged card
 * flips once) and the propose dedupes on (loadId, checkType) + fingerprint.
 *
 * AgentRun TELEMETRY (Phase 2A, plan §6.3 / line 1227) brackets the whole pass:
 * a `Running` row at entry, flipped to `Succeeded`/`Failed` at exit. It lives
 * OUTSIDE the per-card transactions on purpose — a run must be observed even
 * when its cards fail — and it is fail-open, so telemetry can never be the
 * reason a verify pass does not happen.
 *
 * @param orgId the tenant
 * @param trigger which path started this run (health windows differ per plan §6.3)
 */
export async function runVerifyAgent(
  orgId: string,
  trigger: AgentRunTrigger = "cron"
): Promise<VerifyAgentRunResult> {
  // ONE frozen instant for the whole pass — every projection write below uses
  // it, so no two rows in one run can disagree about when it happened.
  const now = new Date();
  const runId = await startAgentRun({ orgId, agent: VERIFY_AGENT, trigger, now });

  try {
    // 1) GATHER — the current findings for every judgeable load, computed from a fresh
    //    read (RLS-governed). Only BILL loads created ≥ the legacy cutoff are swept;
    //    the cutoff is enforced in the WHERE clause so pre-cutoff loads never even load.
    const findingByKey = await computeFindings(orgId);

    // 2) EXPIRE stale open cards FIRST (D-2026-0709-3): every open verify card whose
    //    (loadId, checkType) no longer has a LIVE finding, OR whose live finding's
    //    fingerprint DIFFERS from the card's frozen fingerprint, is flipped to Expired
    //    with a per-card guarded updateMany. This commits BEFORE the propose step below
    //    (separate withOrg tx), so a re-fingerprinted finding re-cards cleanly.
    const expired = await expireStaleCards(orgId, findingByKey, now);

    // 3) PROPOSE — upsert ONE open card per live (loadId, checkType) that has no
    //    already-open card with the SAME fingerprint. A card the expiry just retired
    //    (fingerprint changed) is now non-open, so the fresh finding creates a new card.
    const created = await proposeCards(orgId, findingByKey, now);

    // 4) COUNT open cards after the run (Proposed) for the run result.
    const openTotal = await withOrg(orgId, (tx) =>
      tx.inboxItem.count({
        where: {
          orgId,
          sourceAgent: VERIFY_SOURCE_AGENT,
          state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
        },
      })
    );

    if (expired > 0 || created > 0) {
      await withOrg(orgId, (tx) =>
        logAction(
          systemActor(orgId, "verify-agent"),
          {
            action: "verify_agent.run",
            entityType: "Organization",
            entityId: orgId,
            changes: { after: { expired, created, openTotal } },
            route: "GET /api/cron/verify-agent",
          },
          tx
        )
      );
    }

    await finishAgentRun({ orgId, runId, status: "Succeeded", now: new Date() });
    return { orgId, expired, created, openTotal };
  } catch (e) {
    await finishAgentRun({
      orgId,
      runId,
      status: "Failed",
      now: new Date(),
      errorCode: boundedAgentRunErrorCode(e),
    });
    throw e;
  }
}

/** The composite dedupe key for a finding — one open card per (loadId, checkType). */
function findingKey(loadId: string, checkType: string): string {
  return `${loadId}::${checkType}`;
}

/**
 * Read the org's judgeable BILL loads (created ≥ the legacy cutoff) with their
 * financials, linked documents, and money-edit audit rows, and evaluate each into
 * its current finding (checks.ts — PURE). Returns a Map keyed by (loadId, checkType)
 * so the expiry + propose steps can compare a stored card's key against the live set.
 *
 * ONE withOrg tx (all RLS-governed). The load list is bounded by the cutoff (recent
 * loads only) + BILL (COD loads are off the AR/verify lifecycle by owner rule), so
 * the include-heavy read stays small. Audit rows are fetched per-load's entityId via
 * a single indexed query (AuditLog @@index([orgId, entityType, entityId])).
 */
/**
 * R11 — EXPORTED FOR THE FLIP REHEARSAL, and only for it.
 *
 * `scripts/inbox/flip-rehearsal.mts` has to answer "what would the verify
 * producer card RIGHT NOW?" against live production, read-only. It reaches this
 * function rather than re-implementing the sweep, because a rehearsal that
 * derives differently from the producer measures the rehearsal, not the flip —
 * and D11 makes that diff the ONLY gate standing where a shadow window would
 * have been. Read-only by construction: it issues `findMany`s and returns a Map.
 */
export async function computeFindingsForRehearsal(
  orgId: string
): Promise<Map<string, VerifyFinding>> {
  return computeFindings(orgId);
}

async function computeFindings(orgId: string): Promise<Map<string, VerifyFinding>> {
  const data = await withOrg(orgId, async (tx) => {
    const loads = await tx.load.findMany({
      where: {
        orgId,
        // OWNER RULE (locked): COD loads are off the AR/verify lifecycle — a COD
        // load is cash-at-delivery, never invoiced/dunned/verified. Positive
        // predicate (C-1: paymentMethod NOT NULL, "BILL" default).
        paymentMethod: "BILL",
        // LEGACY CUTOFF (locked doctrine): pre-cutoff loads have no birth document
        // and are permanently exempt — never even loaded. gte the named constant.
        createdAt: { gte: VERIFY_LEGACY_CUTOFF },
        // A load with no Financials has no gross to verify — skip it (the mismatch/
        // drift compares need a current gross; no-doc without a rate is not useful).
        financials: { isNot: null },
      },
      select: {
        id: true,
        loadNumber: true,
        customerName: true,
        status: true,
        createdAt: true,
        // v1.1 identity checks: the system-of-record VIN + lane, compared against
        // the newest parse-bearing doc's parsedData snapshot.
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
            // One source rate confirmation belongs to the commercial order,
            // even after dispatch splits it across several driver loads.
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
        documents: {
          // parsedData carries the doc's extracted vin/origin/destination (v1.1);
          // parseDocIdentity pulls them off the JSON without trusting its shape.
          // verification carries the v1.2 local-check tri-state (parseDocVerification).
          // kind gates comparand eligibility (F1): only kind==="ratecon" docs —
          // never "evidence" (POD/BOL/lumper) — can be the gross/VIN/route comparand.
          select: { id: true, filename: true, kind: true, parsedGrossCents: true, parsedData: true, verification: true, createdAt: true },
        },
      },
    });

    // The money-edit audit rows for these loads — one indexed query per the
    // AuditLog (orgId, entityType, entityId) index. action "load.update" is D2's
    // money-edit trail (see src/app/api/loads/route.ts). We fetch all such rows for
    // the swept loads and bucket them in JS.
    const loadIds = loads.map((l) => l.id);
    const audits =
      loadIds.length > 0
        ? await tx.auditLog.findMany({
            where: { orgId, entityType: "Load", entityId: { in: loadIds }, action: "load.update" },
            select: { entityId: true, changes: true, createdAt: true },
          })
        : [];
    return { loads, audits };
  });

  const auditsByLoad = new Map<string, { createdAt: Date; changes: string | null }[]>();
  for (const a of data.audits) {
    if (!a.entityId) continue;
    const arr = auditsByLoad.get(a.entityId) ?? [];
    arr.push({ createdAt: a.createdAt, changes: a.changes });
    auditsByLoad.set(a.entityId, arr);
  }

  const findingByKey = new Map<string, VerifyFinding>();
  for (const load of data.loads) {
    const facts = verificationFactsFromRow(load, auditsByLoad.get(load.id) ?? []);
    // v1.1: a load can carry MULTIPLE findings (a money finding + additive vin/route
    // identity findings), each its own (loadId, checkType) card.
    for (const finding of evaluateLoadFindings(facts)) {
      findingByKey.set(findingKey(load.id, finding.checkType), finding);
    }
  }
  return findingByKey;
}

/**
 * EXPIRE every open verify card whose condition drifted (D-2026-0709-3). A card is
 * STALE when, for its (loadId, checkType) key:
 *   (a) there is NO live finding anymore (the condition resolved — e.g. a doc was
 *       attached, the rate converged, the drift edit was reverted); OR
 *   (b) there IS a live finding but its fingerprint DIFFERS from the card's frozen
 *       fingerprint (the numbers changed — e.g. the mismatch amount moved).
 * Both flip the card to Expired; the propose step then re-creates (b)'s fresh card.
 *
 * Per-card guarded updateMany (id + status Proposed) so a concurrent decide that
 * already moved a card off Proposed hits count=0 and is not double-counted — same
 * discipline as ar-agent run.ts. A card whose stored payload won't parse or carries
 * no fingerprint (legacy/malformed) can never match a live finding, so it is EXPIRED
 * here too — and if the finding still holds, the propose step immediately re-cards it
 * fresh with a well-formed payload (self-healing, never throws).
 */
async function expireStaleCards(
  orgId: string,
  findingByKey: Map<string, VerifyFinding>,
  now: Date
): Promise<number> {
  // R11: the scope is the SOURCE SLOTS this pass re-derived. `computeFindings`
  // sweeps every judgeable BILL load in the org in ONE read, so the scope is the
  // full live finding set PLUS every currently-open card's slot — the latter
  // because a finding that DISAPPEARED contributes no live key and would
  // otherwise fall outside the scope and never close.
  const liveFingerprints = new Map<string, string>();
  const scope = new Set<string>();
  for (const finding of findingByKey.values()) {
    const loadId = finding.payload.loadId;
    liveFingerprints.set(inboxDedupeKey.verify(loadId, finding.checkType), finding.fingerprint);
    scope.add(verifySourceId(loadId, finding.checkType));
  }

  return withOrg(orgId, async (tx) => {
    const open = await tx.inboxItem.findMany({
      where: {
        orgId,
        sourceAgent: VERIFY_SOURCE_AGENT,
        state: { not: "Resolved" }, // prisma-not-ok: InboxItem.state is NOT NULL
      },
      select: { sourceId: true },
    });
    for (const item of open) scope.add(item.sourceId);

    const closed = await resolveStaleInboxItems(tx, orgId, now, {
      sourceAgent: VERIFY_SOURCE_AGENT,
      scopeSourceIds: [...scope],
      liveFingerprints,
      // §9's Verification row: the finding resolved or its numbers drifted.
      outcomeCode: "stale",
    });
    return closed.length;
  });
}

/**
 * PROPOSE — create ONE open card per live finding that has no already-open card with
 * the SAME (loadId, checkType, fingerprint). We re-read the open cards INSIDE the
 * propose tx (after the expiry tx committed) so a card the expiry just retired no
 * longer blocks its fresh replacement, and a still-open identical card (unchanged
 * finding) correctly blocks a duplicate. Guarded per-insert; ONE tx for the batch.
 *
 * DUPLICATE-CARD RACE (adversarial F1): under READ COMMITTED two CONCURRENT runs
 * (the cron GET and a Run-now POST overlapping) both read open=[] here — neither
 * sees the other's uncommitted insert — and both create, leaving TWO identical
 * Proposed cards no later run would heal (both match the live fingerprint). The
 * DB backstop is the PARTIAL unique index "AgentAction_verify_open_unique" ON
 * (orgId, entityId, actionType) WHERE status='Proposed' AND agent='money-verify'
 * (migration 20260711030000_verify_card_unique — ArFollowUp precedent, scoped so
 * AR rows are untouched). The loser's create raises a unique violation, which we
 * treat as "already carded" and SKIP (no retry needed — the winner's card IS this
 * finding). A statement error aborts the surrounding Postgres tx (25P02) unless
 * rolled back to a savepoint, so each create is savepoint-wrapped (the
 * reply-approve.ts writePause idiom) and the batch tx survives to finish the loop.
 */
async function proposeCards(
  orgId: string,
  findingByKey: Map<string, VerifyFinding>,
  now: Date
): Promise<number> {
  if (findingByKey.size === 0) return 0;
  return withOrg(orgId, async (tx) => {
    let created = 0;
    for (const finding of findingByKey.values()) {
      const loadId = finding.payload.loadId;
      // R11 — THE KEY THAT REPLACES `AgentAction_verify_open_unique`. That index
      // was a SEMANTIC rule ("one open card per (load, check type)", independent
      // of payload content), which is precisely why the spine's identity is a
      // declared `dedupeKey` and not a payload hash: two verify runs extracting
      // slightly different amounts for the same (load, check) hash differently
      // and would both get a card (contract §3).
      const outcome = await upsertInboxItem(tx, orgId, now, {
        sourceAgent: VERIFY_SOURCE_AGENT,
        dedupeKey: inboxDedupeKey.verify(loadId, finding.checkType),
        sourceType: VERIFY_SOURCE_TYPE,
        sourceId: verifySourceId(loadId, finding.checkType),
        kind: VERIFY_ACTION_TYPE[finding.checkType] as InboxItemKind,
        reason: finding.reasoning,
        entityType: VERIFY_ENTITY_TYPE,
        entityId: loadId,
        loadId,
        proposedArgs: finding.payload as unknown as Prisma.InputJsonValue,
        proposalHash: inboxProposalHash(finding.payload),
        sourceFingerprint: finding.fingerprint,
      });
      if (outcome.outcome === "created") created += 1;
    }
    return created;
  });
}

// R11 DELETED `checkTypeForActionType`. It existed to REVERSE a stored
// `AgentAction.actionType` string back into the check type it came from, so the
// expiry pass could work out which finding a card was about. The spine does not
// need the reverse map: `dedupeKey` (`verify:v1:<loadId>:<checkType>`) IS the
// card-class identity, declared forward by the producer, so the expiry compares
// keys instead of re-deriving them from a rendered verb.

/** A withOrg-carrying tx type re-export for the decide helper's live re-check (keeps
 *  that module from re-importing Prisma just for the annotation). */
export type VerifyTx = Prisma.TransactionClient;
