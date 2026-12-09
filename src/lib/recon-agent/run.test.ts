import { describe, it, expect, vi, beforeEach } from "vitest";
import { inboxDedupeKey } from "@/lib/inbox/contract";

/**
 * Match → reflect-status → expire-then-propose lifecycle over a shared fake tx.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/recon-agent/source-unavailable", () => ({
  archiveSourceUnavailableEvidence: async () => ({
    archived: 0, evidenceIds: [], cardsClosed: 0, cardsDeferred: 0,
  }),
  findActiveSourceUnavailableEvidenceIds: async () => [],
}));
// The AI adjudicator is dynamically imported by runReconAgent. Mock it so the sweep tests
// stay deterministic (no live model call) AND so we can prove sweep ISOLATION: a throw here must
// never fail the sweep. `adjudicateThrows` flips it to throw for the isolation test.
let adjudicateThrows = false;
let adjudicateFailures = 0;
vi.mock("@/lib/recon-agent/llm-adjudicate", () => ({
  adjudicateUnmatched: vi.fn(async () => {
    if (adjudicateThrows) throw new Error("adjudicator boom");
    return { considered: 0, suggested: 0, calls: 0, failures: adjudicateFailures };
  }),
}));
vi.mock("@/lib/audit", () => ({
  logAction: vi.fn().mockResolvedValue(undefined),
  systemActor: (orgId: string, label: string) => ({ orgId, userId: `system:${label}`, email: `${label}@x`, role: "system" }),
  // R11: the producer's stale-close writes a FAIL-CLOSED critical audit row via
  // `audit-critical.ts`, which builds its row with this helper. Omitting it from
  // the mock made every close throw "critical audit write failed" — which is the
  // fail-closed contract working correctly on an incomplete double, not a bug in
  // the close.
  buildAuditLogData: (actor: { orgId: string; userId: string }, input: Record<string, unknown>) => ({
    orgId: actor.orgId,
    userId: actor.userId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    changes: JSON.stringify(input.changes ?? {}),
  }),
}));

interface EvidenceRow {
  id: string;
  orgId: string;
  payerLabel: string;
  customerId: string | null;
  claimedRef: string;
  normalizedRef: string;
  amountCents: number | null;
  status: string;
  matchedFinancialsId: string | null;
  /** PR-3: the stored JSON blob the value-level guard verdict rides in (round-trip test). */
  rawExtract?: Record<string, unknown> | null;
}
interface CustomerRow {
  id: string;
  orgId: string;
  name: string;
  quickPayFeePercent: number | null;
}
interface LoadRow {
  orgId: string;
  loadNumber: string | null;
  vin: string | null;
  customerId: string | null;
  customerName: string;
  paymentMethod: string;
  status: string;
  hasFinancials: boolean;
  finId: string;
  grossRate: number;
  invoiceStatus: string;
  paidDate: Date | null;
}
interface AAgent {
  id: string;
  orgId: string;
  agent: string;
  actionType: string;
  status: string;
  entityType: string;
  entityId: string;
  payload: string;
  reasoning: string;
}

let evidence: EvidenceRow[];
let customers: CustomerRow[];
let loads: LoadRow[];
let agentActions: AAgent[];
let idSeq: number;
let uniqueViolationsToThrow = 0;
/** Critical audit rows the producer's stale-close wrote this test. */
let criticalAudits: Record<string, unknown>[] = [];

function customerFeeFor(customerId: string | null): number | null {
  const c = customers.find((x) => x.id === customerId);
  return c?.quickPayFeePercent ?? null;
}

const fakeTx = {
  $executeRaw: async () => 0,
  paymentEvidence: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      return evidence
        .filter((e) => e.orgId === where.orgId)
        .filter((e) => {
          const idIn = where.id as { in: string[] } | undefined;
          if (idIn) return idIn.in.includes(e.id);
          const statusIn = where.status as { in: string[] } | undefined;
          if (statusIn) return statusIn.in.includes(e.status);
          return true;
        })
        .map((e) => ({
          id: e.id,
          payerLabel: e.payerLabel,
          customerId: e.customerId,
          claimedRef: e.claimedRef,
          normalizedRef: e.normalizedRef,
          amountCents: e.amountCents,
          // PR-3: mirror the real select (run.ts computeMatchesInTx reads rawExtract for the
          // value-level guard verdict). Without this the round-trip test silently passes a
          // verified row and the guard's wiring is untestable here.
          rawExtract: e.rawExtract ?? null,
        }));
    },
    updateMany: async ({ where, data }: { where: { orgId: string; id: string }; data: Record<string, unknown> }) => {
      let count = 0;
      for (const e of evidence) {
        if (e.orgId === where.orgId && e.id === where.id) {
          if (typeof data.status === "string") e.status = data.status;
          e.matchedFinancialsId = (data.matchedFinancialsId as string | null) ?? null;
          count++;
        }
      }
      return { count };
    },
  },
  customer: { findMany: async ({ where }: { where: { orgId: string } }) => customers.filter((c) => c.orgId === where.orgId).map((c) => ({ id: c.id, name: c.name })) },
  // F3: payer resolution also reads the learned-alias table. Empty here — a row that CHANGES
  // the match outcome is pinned in run-payer-alias.test.ts.
  customerPayerAlias: { findMany: async () => [] },
  load: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      // Honor the status:{not:"Cancelled"} guard so a regression that lets a cancelled
      // off-books load into the candidate set (F1 / C-2) is caught here.
      const statusNot = (where.status as { not?: string } | undefined)?.not;
      // The candidate WHERE is now an OR over two join paths: loadNumber IN (…) (the
      // order-id path, incl. the "10"-padded variant) OR vin IN (…) (the PR #223 VIN
      // path). Honor BOTH so a regression that drops either arm is caught. A load with
      // no financials was never a candidate; a load matching NEITHER arm is excluded.
      const orArms = (where.OR as Array<Record<string, unknown>> | undefined) ?? [];
      const loadNumberIn = orArms.find((a) => a.loadNumber)?.loadNumber as { in: string[] } | undefined;
      // The vin arm now carries mode:"insensitive" (Load.vin is not normalized on write, so
      // a case-sensitive IN would miss lower/mixed-case stored VINs). Model that faithfully:
      // compare uppercased so a regression that DROPS mode:"insensitive" is caught (a lower-
      // case stored VIN must still match an uppercased evidence VIN ref).
      const vinIn = orArms.find((a) => a.vin)?.vin as { in: string[]; mode?: string } | undefined;
      const vinInsensitive = vinIn?.mode === "insensitive";
      const matchesOr = (l: LoadRow): boolean => {
        if (orArms.length === 0) return true; // no OR supplied → no ref filter
        const byLoad = loadNumberIn != null && l.loadNumber != null && loadNumberIn.in.includes(l.loadNumber);
        const byVin =
          vinIn != null &&
          l.vin != null &&
          (vinInsensitive
            ? vinIn.in.some((v) => v.toUpperCase() === l.vin!.toUpperCase())
            : vinIn.in.includes(l.vin));
        return byLoad || byVin;
      };
      return loads
        .filter((l) => l.orgId === where.orgId && l.paymentMethod === "BILL" && l.loadNumber != null && l.hasFinancials)
        .filter((l) => (statusNot != null ? l.status !== statusNot : true))
        .filter((l) => matchesOr(l))
        .map((l) => ({
          loadNumber: l.loadNumber,
          vin: l.vin,
          customerId: l.customerId,
          customerName: l.customerName,
          financials: { id: l.finId, grossRate: l.grossRate, invoiceStatus: l.invoiceStatus, paidDate: l.paidDate },
          customer: { quickPayFeePercent: customerFeeFor(l.customerId) },
        }));
    },
  },
  /**
   * R11: the cards are `InboxItem` rows. The fixture rows keep their original
   * field NAMES (`agent`/`actionType`/`status`/`entityId`) because every
   * assertion in this file reads them; the DELEGATE translates to and from the
   * spine's columns so the code under test sees exactly what Postgres would.
   *
   * The mapping, stated once:
   *   sourceAgent → agent      · kind      → actionType
   *   sourceId    → entityId   · state     → status ("Open" | "Resolved")
   *   proposedArgs (an OBJECT) → payload   (a JSON string, in the fixture)
   */
  inboxItem: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      const srcIn = where.sourceId as { in: string[] } | undefined;
      const kind = where.kind as string | undefined;
      const sourceType = where.sourceType as string | undefined;
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      return agentActions
        .filter((a) => a.orgId === where.orgId && a.agent === where.sourceAgent)
        .filter((a) => (stateNot != null ? a.status !== stateNot : true))
        .filter((a) => (srcIn ? srcIn.in.includes(a.entityId) : true))
        .filter((a) => (kind != null ? a.actionType === kind : true))
        .filter((a) => (sourceType != null ? sourceTypeOf(a) === sourceType : true))
        .map((a) => ({
          id: a.id,
          sourceId: a.entityId,
          kind: a.actionType,
          dedupeKey: dedupeKeyOf(a),
          sourceFingerprint: readFingerprintOf(a.payload),
          proposedArgs: JSON.parse(a.payload),
          reopenedCount: 0,
        }));
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      const dedupeKey = where.dedupeKey as string | undefined;
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      const stateEq = typeof where.state === "string" ? where.state : undefined;
      const found = agentActions.find(
        (a) =>
          a.orgId === where.orgId &&
          a.agent === where.sourceAgent &&
          (dedupeKey === undefined || dedupeKeyOf(a) === dedupeKey) &&
          (stateNot === undefined || a.status !== stateNot) &&
          (stateEq === undefined || a.status === stateEq)
      );
      return found
        ? {
            id: found.id,
            version: 1,
            sourceFingerprint: readFingerprintOf(found.payload),
            proposalHash: found.payload,
            reasonCode: found.reasoning,
            reopenedCount: 0,
          }
        : null;
    },
    count: async ({ where }: { where: Record<string, unknown> }) => {
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      return agentActions.filter(
        (a) =>
          a.orgId === where.orgId &&
          a.agent === where.sourceAgent &&
          (stateNot == null || a.status !== stateNot)
      ).length;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      let count = 0;
      for (const a of agentActions) {
        if (
          a.orgId === where.orgId &&
          a.id === where.id &&
          (stateNot == null || a.status !== stateNot)
        ) {
          if (typeof data.state === "string") a.status = data.state;
          if (typeof data.kind === "string") a.actionType = data.kind;
          if (typeof data.reasonCode === "string") a.reasoning = data.reasonCode;
          if (data.proposedArgs !== undefined) a.payload = JSON.stringify(data.proposedArgs);
          count++;
        }
      }
      return { count };
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (uniqueViolationsToThrow > 0) {
        uniqueViolationsToThrow -= 1;
        throw Object.assign(
          new Error("Unique constraint failed on InboxItem_open_dedupe_unique"),
          { code: "P2002" }
        );
      }
      const row: AAgent = {
        id: `aa${idSeq++}`,
        orgId: data.orgId as string,
        agent: data.sourceAgent as string,
        actionType: data.kind as string,
        // "Proposed" is the fixture's word for the spine's `state: "Open"`; the
        // filters above treat anything not "Resolved" as open, which IS the
        // `<> 'Resolved'` predicate both partial uniques carry.
        status: "Proposed",
        entityType: data.entityType as string,
        entityId: data.sourceId as string,
        payload: JSON.stringify(data.proposedArgs ?? {}),
        reasoning: data.reasonCode as string,
      };
      agentActions.push(row);
      return { id: row.id };
    },
  },
  /** R11: the producer PRICES at creation (`deriveExposure`, D6). Resolving a
   *  real invoice exercises that path instead of stubbing it away — a card that
   *  silently priced `null` would pass every assertion here while landing in the
   *  unpriced band of the owner's money-ranked queue. */
  financials: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      const idIn = where.id as { in: string[] } | undefined;
      const loadIn = where.loadId as { in: string[] } | undefined;
      return loads
        .filter((l) => l.orgId === where.orgId && l.hasFinancials)
        .filter((l) => (idIn ? idIn.in.includes(l.finId) : true))
        .filter((l) => (loadIn ? loadIn.in.includes(l.finId) : true))
        .map((l) => ({
          id: l.finId,
          loadId: l.finId,
          grossRate: l.grossRate,
          // The fixture has no measured paid amount; NULL means UNKNOWN and the
          // pricer falls through to the face value with basis "estimate", which
          // is exactly what production does for a never-paid invoice.
          paidAmountCents: null,
        }));
    },
  },
  /** R11: the stale-close writes a FAIL-CLOSED critical audit per resolved card
   *  (`logActionCritical` aborts the tx rather than leave an unaudited flip). */
  auditLog: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      criticalAudits.push(data);
      return { id: `audit${criticalAudits.length}` };
    },
  },
  $executeRawUnsafe: async () => 0,
};

/** Which SOURCE TYPE a fixture row represents. The two recon card families share
 *  an agent but never a source slot, and the delegate has to tell them apart the
 *  same way the real query does. */
function sourceTypeOf(a: AAgent): string {
  return a.actionType === "recon_needs_review" ? RECON_MESSAGE_SOURCE_TYPE : "payment-evidence";
}

/** The card-class identity, built through the SAME formulas the producer uses —
 *  never a second local convention (C-17). A needs-review key ESCAPES its
 *  segment (a Message-ID legitimately contains ":"); an evidence key does not. */
function dedupeKeyOf(a: AAgent): string {
  return a.actionType === "recon_needs_review"
    ? inboxDedupeKey.reconNeedsReview(a.entityId)
    : inboxDedupeKey.recon(a.entityId);
}

/** The frozen match fingerprint inside a stored card payload (the fixture stores
 *  it exactly where `buildCardPayload` writes it). */
function readFingerprintOf(payload: string): string {
  try {
    const obj = JSON.parse(payload) as { fingerprint?: unknown };
    return typeof obj.fingerprint === "string" ? obj.fingerprint : "";
  } catch {
    return "";
  }
}

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));

import {
  sweepEvidence,
  runReconAgent,
  RECON_SOURCE_AGENT,
  RECON_MESSAGE_SOURCE_TYPE,
  RECON_NEEDS_REVIEW_ACTION,
} from "./run";

function seedExact() {
  customers = [{ id: "cust_manheim", orgId: "org1", name: "Manheim", quickPayFeePercent: null }];
  loads = [
    {
      orgId: "org1",
      loadNumber: "575115856",
      vin: null,
      customerId: "cust_manheim",
      customerName: "Manheim",
      paymentMethod: "BILL",
      status: "Delivered",
      hasFinancials: true,
      finId: "fin1",
      grossRate: 100_000,
      invoiceStatus: "Sent",
      paidDate: null,
    },
  ];
  evidence = [
    {
      id: "ev1",
      orgId: "org1",
      payerLabel: "Manheim",
      customerId: "cust_manheim",
      claimedRef: "10575115856",
      normalizedRef: "575115856",
      amountCents: 100_000,
      status: "unmatched",
      matchedFinancialsId: null,
    },
  ];
}

beforeEach(() => {
  evidence = [];
  customers = [];
  loads = [];
  agentActions = [];
  criticalAudits = [];
  idSeq = 1;
  uniqueViolationsToThrow = 0;
  adjudicateThrows = false;
  adjudicateFailures = 0;
});

describe("sweepEvidence — match, reflect status, propose", () => {
  it("an exact match → evidence 'matched' + ONE recon_mark_paid card", async () => {
    seedExact();
    const { results, created } = await sweepEvidence("org1", ["ev1"]);
    expect(results[0].outcome).toBe("exact");
    expect(created).toBe(1);
    expect(evidence[0].status).toBe("matched");
    expect(evidence[0].matchedFinancialsId).toBe("fin1");
    // R11: the card's agent namespace is the SPINE's `sourceAgent` ("recon" —
    // the dedupeKey namespace), not the legacy `AgentAction.agent`
    // ("reconciliation"), which survives only as this agent's `AgentRun` identity.
    expect(agentActions[0].agent).toBe(RECON_SOURCE_AGENT);
    expect(agentActions[0].actionType).toBe("recon_mark_paid");
    expect(agentActions[0].entityType).toBe("PaymentEvidence");
    expect(agentActions[0].entityId).toBe("ev1");
  });

  it("re-running the same sweep does NOT create a duplicate card", async () => {
    seedExact();
    await sweepEvidence("org1", ["ev1"]);
    const second = await sweepEvidence("org1", ["ev1"]);
    expect(second.created).toBe(0);
    expect(second.expired).toBe(0);
    expect(agentActions.filter((a) => a.status === "Proposed")).toHaveLength(1);
  });

  it("legacy Paid without a known ledger balance retains an already-paid review", async () => {
    seedExact();
    await sweepEvidence("org1", ["ev1"]);
    expect(agentActions[0].actionType).toBe("recon_mark_paid");

    // Simulate the human marking the invoice Paid — the fingerprint changes.
    loads[0].invoiceStatus = "Paid";
    const res = await sweepEvidence("org1", ["ev1"]);
    expect(res.expired).toBe(1);
    expect(res.created).toBe(1);
    const open = agentActions.filter((a) => a.status === "Proposed");
    expect(open).toHaveLength(1);
    expect(open[0].actionType).toBe("recon_already_paid");
    expect(evidence[0].status).toBe("held");
  });

  it("a Cancelled off-books load is NOT a match candidate → no recon_mark_paid (C-2)", async () => {
    // A cancelled BILL load keeps its Financials row + a stale non-Paid invoiceStatus.
    // A remittance whose ref/payer/amount all line up must NOT propose mark-paid onto
    // an off-books load (F1) — it should fall through to unmatched.
    seedExact();
    loads[0].status = "Cancelled";
    const { results } = await sweepEvidence("org1", ["ev1"]);
    expect(results[0].outcome).toBe("unmatched");
    expect(evidence[0].status).toBe("unmatched");
    expect(agentActions.some((a) => a.actionType === "recon_mark_paid")).toBe(false);
    expect(agentActions[0].actionType).toBe("recon_unmatched");
  });

  it("an unmatched ref → evidence 'unmatched' + a recon_unmatched card", async () => {
    seedExact();
    evidence[0].claimedRef = "999999999";
    evidence[0].normalizedRef = "999999999";
    const { results } = await sweepEvidence("org1", ["ev1"]);
    expect(results[0].outcome).toBe("unmatched");
    expect(evidence[0].status).toBe("unmatched");
    expect(agentActions[0].actionType).toBe("recon_unmatched");
  });

  it("a concurrent-run P2002 on the partial unique is skipped (batch survives)", async () => {
    seedExact();
    uniqueViolationsToThrow = 1; // the propose create loses the race once
    const { created } = await sweepEvidence("org1", ["ev1"]);
    expect(created).toBe(0); // the create was skipped, not thrown
    // The evidence status still reflected (that write is separate).
    expect(evidence[0].status).toBe("matched");
  });
});

describe("runReconAgent — cron entry over open evidence", () => {
  it("re-sweeps unmatched/held rows and returns counts", async () => {
    seedExact();
    const res = await runReconAgent("org1");
    expect(res.matched).toBe(1);
    expect(res.created).toBe(1);
    expect(res.aiFailures).toBe(0);
    expect(res.openTotal).toBe(1);
  });

  it("a 'matched' evidence row with an OPEN card is re-swept — hand-marked Paid expires the stale mark-paid card (D-2026-0709-3)", async () => {
    // Round 1: exact match settles the evidence to status "matched" + opens a
    // recon_mark_paid card. The cron's positive selection (unmatched|held) would
    // never revisit it — but the card is a frozen derivative of mutable Financials,
    // so the open-card union must pull it back into the sweep.
    seedExact();
    await runReconAgent("org1");
    expect(evidence[0].status).toBe("matched");
    expect(agentActions.filter((a) => a.status === "Proposed")).toHaveLength(1);
    expect(agentActions[0].actionType).toBe("recon_mark_paid");

    // The human books the payment by hand between cron runs.
    loads[0].invoiceStatus = "Paid";

    const res = await runReconAgent("org1");
    expect(res.expired).toBe(1); // the stale mark-paid card died
    const open = agentActions.filter((a) => a.status === "Proposed");
    expect(open).toHaveLength(1);
    expect(open[0].actionType).toBe("recon_already_paid"); // truth, not a double-book offer
  });

  it("an adjudicator THROW does NOT fail the sweep (isolated tail work)", async () => {
    // THE LAW: the AI adjudicator is best-effort enrichment. A failure inside it must be
    // caught and logged, never abort runReconAgent (matching/expiry/propose already ran).
    seedExact();
    adjudicateThrows = true;
    const res = await runReconAgent("org1");
    // The sweep still completed: the exact match was carded, counts returned.
    expect(res.matched).toBe(1);
    expect(res.created).toBe(1);
    expect(res.aiSuggested).toBe(0); // adjudication contributed nothing (it threw)
    expect(res.aiFailures).toBe(1); // but the cron boundary can no longer report success
    expect(agentActions.filter((a) => a.status === "Proposed")).toHaveLength(1);
  });

  it("returns adjudicator failure counts without failing deterministic matching", async () => {
    seedExact();
    adjudicateFailures = 2;

    const res = await runReconAgent("org1");

    expect(res.matched).toBe(1);
    expect(res.created).toBe(1);
    expect(res.aiSuggested).toBe(0);
    expect(res.aiFailures).toBe(2);
  });
});

// ── PR #223 VIN-aware candidate gathering (run.ts computeMatches) ────────────────────────
describe("sweepEvidence — VIN-aware matching (PR #223)", () => {
  const VIN = "KM8KNDDFXRU281788";

  /** Seed a Manheim remittance whose claimed ref is a VIN, and a load carrying that VIN
   *  under an unrelated loadNumber. The candidate query must fetch it via the vin IN arm. */
  function seedVin(loadVin: string | null) {
    customers = [{ id: "cust_manheim", orgId: "org1", name: "Manheim", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: "31579-66768", // NOT the VIN — join must be by vin
        vin: loadVin,
        customerId: "cust_manheim",
        customerName: "Manheim",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "finVin",
        grossRate: 100_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evVin",
        orgId: "org1",
        payerLabel: "Manheim",
        customerId: "cust_manheim",
        claimedRef: VIN,
        normalizedRef: VIN, // normalizeRef(VIN) === VIN (uppercase alnum)
        amountCents: 100_000,
        status: "unmatched",
        matchedFinancialsId: null,
      },
    ];
  }

  it("a VIN claimedRef matches the load carrying that VIN → exact + mark-paid card", async () => {
    seedVin(VIN);
    const { results } = await sweepEvidence("org1", ["evVin"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].matchedFinancialsId).toBe("finVin");
    expect(results[0].matchedLoadNumber).toBe("31579-66768"); // the matched load number is shown
    expect(evidence[0].status).toBe("matched");
    expect(agentActions[0].actionType).toBe("recon_mark_paid");
  });

  it("a VIN amount mismatch surfaces a short-pay (3-signal discipline unchanged)", async () => {
    seedVin(VIN);
    evidence[0].amountCents = 40_000; // short vs the $1,000 gross
    const { results } = await sweepEvidence("org1", ["evVin"]);
    expect(results[0].outcome).toBe("amount-mismatch");
    expect(agentActions[0].actionType).toBe("recon_short_pay");
  });

  it("a VIN ref on NO load → unmatched", async () => {
    seedVin("1FMSK7DH7MGA65707"); // the load has a DIFFERENT VIN
    const { results } = await sweepEvidence("org1", ["evVin"]);
    expect(results[0].outcome).toBe("unmatched");
    expect(evidence[0].status).toBe("unmatched");
  });

  it("a Cancelled VIN load is excluded (C-2) → unmatched, no mark-paid", async () => {
    seedVin(VIN);
    loads[0].status = "Cancelled";
    const { results } = await sweepEvidence("org1", ["evVin"]);
    expect(results[0].outcome).toBe("unmatched");
    expect(agentActions.some((a) => a.actionType === "recon_mark_paid")).toBe(false);
  });

  it("a LOWER/mixed-case stored VIN still matches an uppercased evidence VIN ref (finding: case-insensitive query)", async () => {
    // Load.vin is NOT normalized on write (validation.ts only length-checks it), so an
    // imported/backfilled VIN can be stored lower/mixed case. The evidence ref is uppercased
    // by normalizeRef; a case-SENSITIVE `vin IN (…)` would never fetch this load and the
    // match would silently fail. mode:"insensitive" is what makes it match.
    seedVin(VIN.toLowerCase()); // load stores "km8knddfxru281788"
    const { results } = await sweepEvidence("org1", ["evVin"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].matchedFinancialsId).toBe("finVin");
    expect(evidence[0].status).toBe("matched");
    expect(agentActions[0].actionType).toBe("recon_mark_paid");
  });

  it("a 17-char alphanumeric ORDER-ID ref (VIN-shaped) still matches a load by loadNumber (finding: VIN arm must not steal loadNumber refs)", async () => {
    // A 17-char alnum order id with no I/O/Q passes isVinShape but is a load NUMBER, not a
    // VIN. Routing it EXCLUSIVELY to the vin arm would drop its load from the candidate set;
    // a VIN-shaped ref must ALSO be queried by loadNumber. Here the ref matches a load's
    // loadNumber (its vin is unrelated) and must resolve.
    const REF17 = "ABCDEFGH12345678Z"; // 17 alnum, no I/O/Q → VIN-shaped, but it's a load number
    customers = [{ id: "cust_manheim", orgId: "org1", name: "Manheim", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: REF17, // the order id IS the load number here
        vin: "1FMSK7DH7MGA65707", // unrelated VIN
        customerId: "cust_manheim",
        customerName: "Manheim",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "fin17",
        grossRate: 100_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "ev17",
        orgId: "org1",
        payerLabel: "Manheim",
        customerId: "cust_manheim",
        claimedRef: REF17,
        normalizedRef: REF17,
        amountCents: 100_000,
        status: "unmatched",
        matchedFinancialsId: null,
      },
    ];
    const { results } = await sweepEvidence("org1", ["ev17"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].matchedFinancialsId).toBe("fin17");
    expect(results[0].matchedLoadNumber).toBe(REF17);
  });
});

// ── PR #223 noise-card self-cleanup (runReconAgent nightly sweep) ────────────────────────
describe("runReconAgent — noise needs-review self-cleanup (PR #223)", () => {
  /** Seed an OPEN needs-review card (entityType Document) with stored from/subject.
   *  intentFromAttachment models the poller's attachment-sourced-intent flag. */
  function seedNeedsReviewCard(id: string, from: string, subject: string, intentFromAttachment = false) {
    agentActions.push({
      id,
      orgId: "org1",
      // R11 spine identity: `sourceAgent` "recon" and `sourceType`
      // "gmail-message" (the card's SOURCE is the email; `entityType` stays
      // "Document" on the real row, but the noise sweeps select on sourceType).
      agent: RECON_SOURCE_AGENT,
      actionType: RECON_NEEDS_REVIEW_ACTION,
      status: "Proposed",
      entityType: RECON_MESSAGE_SOURCE_TYPE,
      entityId: `email:<${id}@x>`,
      payload: JSON.stringify({ actionType: RECON_NEEDS_REVIEW_ACTION, from, subject, tier: 1, intentFromAttachment }),
      reasoning: "collected but unparseable",
    });
  }

  it("an OTP-subject needs-review card is EXPIRED by the sweep (reclassified-noise)", async () => {
    seedNeedsReviewCard("otp", "no-reply@acertusdelivers.com", "Your authentication code");
    const res = await runReconAgent("org1");
    expect(res.noiseExpired).toBe(1);
    expect(agentActions.find((a) => a.id === "otp")!.status).toBe("Resolved");
  });

  it("a remittance-intent needs-review card is left UNTOUCHED", { timeout: 15000 }, async () => { // 15s: measured 3.5s of real work; module-load cost breaks the 5s default under CPU load
    seedNeedsReviewCard("remit", "pay@manheim.com", "Remittance advice — payment processed");
    const res = await runReconAgent("org1");
    expect(res.noiseExpired).toBe(0);
    expect(agentActions.find((a) => a.id === "remit")!.status).toBe("Proposed");
  });

  it("mixed batch: only the noise cards expire; intent cards survive", async () => {
    seedNeedsReviewCard("n1", "dispatch@acertusdelivers.com", "ACERTUS order available from NJ");
    seedNeedsReviewCard("n2", "transport@acvauctions.com", "ACV Transport Dispatch Confirmation");
    seedNeedsReviewCard("keep", "pay@syngin.com", "VENDPYMT 0098231 payment");
    const res = await runReconAgent("org1");
    expect(res.noiseExpired).toBe(2);
    expect(agentActions.find((a) => a.id === "n1")!.status).toBe("Resolved");
    expect(agentActions.find((a) => a.id === "n2")!.status).toBe("Resolved");
    expect(agentActions.find((a) => a.id === "keep")!.status).toBe("Proposed");
  });

  it("an ATTACHMENT-INTENT card with an ops-y subject is NOT expired (finding: subject-only sweep must not overrule an attachment signal)", async () => {
    // The poller carded this because it carried a remittance-shaped CSV/PDF the adapters
    // could not parse — its subject is pure ops noise ("TRANSPORT STATUS"). isStoredCardNoise
    // (from+subject only) would wrongly classify it as noise and expire it, destroying the
    // "real-but-unparseable remittance is never lost" guarantee. The intentFromAttachment
    // flag must keep it OPEN.
    seedNeedsReviewCard("attach", "carrier-support@syngin.com", "SYNGIN: TRANSPORT STATUS", true);
    const res = await runReconAgent("org1");
    expect(res.noiseExpired).toBe(0);
    expect(agentActions.find((a) => a.id === "attach")!.status).toBe("Proposed");
  });

  it("a card with the SAME ops subject but NO attachment intent IS expired (guard is scoped to attachment cards)", async () => {
    // Same ops subject, but intent came from the subject/body (a payment token), not an
    // attachment → the subject-only re-judge legitimately reclassifies it as noise.
    seedNeedsReviewCard("noattach", "carrier-support@syngin.com", "SYNGIN: TRANSPORT STATUS", false);
    const res = await runReconAgent("org1");
    expect(res.noiseExpired).toBe(1);
    expect(agentActions.find((a) => a.id === "noattach")!.status).toBe("Resolved");
  });

  it("a card with an unparseable payload is left alone (conservative)", async () => {
    agentActions.push({
      id: "bad",
      orgId: "org1",
      // R11 spine identity: `sourceAgent` "recon" and `sourceType`
      // "gmail-message" (the card's SOURCE is the email; `entityType` stays
      // "Document" on the real row, but the noise sweeps select on sourceType).
      agent: RECON_SOURCE_AGENT,
      actionType: RECON_NEEDS_REVIEW_ACTION,
      status: "Proposed",
      entityType: RECON_MESSAGE_SOURCE_TYPE,
      entityId: "email:<bad@x>",
      // R11: `proposedArgs` is real JSONB, so an UNPARSEABLE string is no longer
      // a reachable state — the database would refuse it. The equivalent
      // "nothing readable here" row is a payload that is valid JSON but not an
      // OBJECT, which `readCardMeta` still treats conservatively (leave the card
      // alone). The property under test is unchanged; only the way the tree can
      // actually be broken has.
      payload: JSON.stringify("not an object"),
      reasoning: "x",
    });
    const res = await runReconAgent("org1");
    expect(res.noiseExpired).toBe(0);
    expect(agentActions.find((a) => a.id === "bad")!.status).toBe("Proposed");
  });
});

// ── audit 2026-08-03: zero-pad prefilter must reach the LIVE matcher, not just the key ───
// The Step 2c zero-pad rule in normalizeRef made "10397324" and "00397324" produce the SAME
// match key ("397324"). But the DB prefilter's candidate set was built from that KEY against
// the RAW stored value — and it never added a zero-padded raw form, only the "10"-padded one.
// So a load stored "00397324" was never FETCHED as a candidate and the (correct) JS
// re-confirmation never got a row to confirm. This pins the PRODUCTION PATH (sweepEvidence,
// not just the normalizer/helper units) so a regression at the candidate-expansion call site
// is caught here, exactly where the original defect was invisible.
describe("sweepEvidence — zero-pad prefilter reaches the stored form (audit 2026-08-03 Syngin defect)", () => {
  function seedSyngin(evidenceRef: string, storedLoadNumber: string) {
    customers = [{ id: "cust_syngin", orgId: "org1", name: "Syngin", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: storedLoadNumber,
        vin: null,
        customerId: "cust_syngin",
        customerName: "Syngin",
        paymentMethod: "BILL",
        status: "Pending",
        hasFinancials: true,
        finId: "finSyn",
        grossRate: 120_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evSyn",
        orgId: "org1",
        payerLabel: "Syngin",
        customerId: "cust_syngin",
        claimedRef: evidenceRef,
        // normalizedRef is irrelevant to matching — run.ts re-derives from claimedRef at match
        // time (D-2026-0710-4) — but the fixture still needs a value on the row.
        normalizedRef: evidenceRef,
        amountCents: 120_000,
        status: "unmatched",
        matchedFinancialsId: null,
      },
    ];
  }

  it("Syngin's '10'-prefixed remittance ref matches a load stored ZERO-PADDED ('00397324') — the original defect", async () => {
    seedSyngin("10397324", "00397324");
    const { results } = await sweepEvidence("org1", ["evSyn"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].matchedFinancialsId).toBe("finSyn");
    expect(evidence[0].status).toBe("matched");
    expect(agentActions[0].actionType).toBe("recon_mark_paid");
  });

  it("REVERSE: a zero-padded remittance ref matches a load stored under the '10'-prefixed literal form", async () => {
    seedSyngin("00397324", "10397324");
    const { results } = await sweepEvidence("org1", ["evSyn"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].matchedFinancialsId).toBe("finSyn");
    expect(evidence[0].status).toBe("matched");
  });
});

// ── D-2026-0710-4: stored normalizedRef is STALE-able — match must re-derive ─────────────
describe("sweepEvidence — re-derives the match key from claimedRef (stored normalizedRef stale)", () => {
  it("the exact prod case: ACV '15751635-T' stored under OLD rules still matches load 15751635", async () => {
    customers = [{ id: "cust_acv", orgId: "org1", name: "ACV Auctions", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: "15751635",
        vin: null,
        customerId: "cust_acv",
        customerName: "ACV Auctions",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "finAcv",
        grossRate: 65_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evAcv",
        orgId: "org1",
        payerLabel: "ACV Auctions, Inc.",
        customerId: "cust_acv",
        claimedRef: "15751635-T",
        // STALE stored derivative: intake ran BEFORE the '-T' rule existed, so the stored
        // key still carries the suffix. Matching must re-normalize claimedRef under
        // TODAY's rules instead of trusting this frozen value.
        normalizedRef: "15751635-T",
        amountCents: 65_000,
        status: "unmatched",
        matchedFinancialsId: null,
      },
    ];
    const { results } = await sweepEvidence("org1", ["evAcv"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].matchedLoadNumber).toBe("15751635");
    expect(evidence[0].status).toBe("matched");
    expect(agentActions[0].actionType).toBe("recon_mark_paid");
  });

  it("PR-3 ROUND-TRIP: a stored rawExtract.amountUnverified=true row with a PERFECT 3-signal match is capped at ambiguous (never books)", async () => {
    // Skeptic finding (coverage gap): the stamp→store→read→demote wiring was only pinned at
    // the match.ts unit level. This exercises the REAL path: stored rawExtract JSON →
    // readAmountUnverified → EvidenceForMatch.amountUnverified → computeMatchesInTx →
    // demotion. Same perfect fixture as the ACV case above — only the flag differs.
    customers = [{ id: "cust_acv", orgId: "org1", name: "ACV Auctions", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: "15751635",
        vin: null,
        customerId: "cust_acv",
        customerName: "ACV Auctions",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "finAcv",
        grossRate: 65_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evUnv",
        orgId: "org1",
        payerLabel: "ACV Auctions, Inc.",
        customerId: "cust_acv",
        claimedRef: "15751635",
        normalizedRef: "15751635",
        amountCents: 65_000, // amount COINCIDES with gross — exactly the fabricated-number trap
        status: "unmatched",
        matchedFinancialsId: null,
        rawExtract: { amountUnverified: true },
      },
    ];
    const { results } = await sweepEvidence("org1", ["evUnv"]);
    expect(results[0].outcome).toBe("ambiguous");
    expect(agentActions[0].actionType).toBe("recon_ambiguous");
    const payload = JSON.parse(agentActions[0].payload as string) as { reason?: string };
    expect(payload.reason).toContain("could not be verified");
  });

  it("PR-7 ROUND-TRIP: a stored rawExtract.injectionFlags row with a PERFECT 3-signal match is capped at ambiguous (never books)", async () => {
    // The REAL path for the injection guard: stored rawExtract JSON → readInjectionSuspicious →
    // EvidenceForMatch.injectionSuspicious → computeMatchesInTx → cap. Same perfect fixture as the
    // ACV exact case — only the stamp differs. Proves the stamp→store→read→cap wiring end-to-end.
    customers = [{ id: "cust_acv", orgId: "org1", name: "ACV Auctions", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: "15751635",
        vin: null,
        customerId: "cust_acv",
        customerName: "ACV Auctions",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "finAcv",
        grossRate: 65_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evInj",
        orgId: "org1",
        payerLabel: "ACV Auctions, Inc.",
        customerId: "cust_acv",
        claimedRef: "15751635",
        normalizedRef: "15751635",
        amountCents: 65_000, // a perfect 3-signal coincidence — only the injection stamp caps it
        status: "unmatched",
        matchedFinancialsId: null,
        rawExtract: { injectionFlags: ["agent-directed: ignore-previous-instructions"] },
      },
    ];
    const { results } = await sweepEvidence("org1", ["evInj"]);
    expect(results[0].outcome).toBe("ambiguous");
    expect(agentActions[0].actionType).toBe("recon_ambiguous");
    const payload = JSON.parse(agentActions[0].payload as string) as { reason?: string };
    expect(payload.reason).toContain("prompt-injection");
  });

  it("PR-7 ROUND-TRIP: a stored rawExtract.emailAuth.downgrade row with a PERFECT match is capped at ambiguous (spoofed From)", async () => {
    customers = [{ id: "cust_acv", orgId: "org1", name: "ACV Auctions", quickPayFeePercent: null }];
    loads = [
      {
        orgId: "org1",
        loadNumber: "15751635",
        vin: null,
        customerId: "cust_acv",
        customerName: "ACV Auctions",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "finAcv",
        grossRate: 65_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evAuth",
        orgId: "org1",
        payerLabel: "ACV Auctions, Inc.",
        customerId: "cust_acv",
        claimedRef: "15751635",
        normalizedRef: "15751635",
        amountCents: 65_000,
        status: "unmatched",
        matchedFinancialsId: null,
        rawExtract: { emailAuth: { dkim: "fail", spf: "fail", dmarc: "fail", aligned: null, downgrade: true } },
      },
    ];
    const { results } = await sweepEvidence("org1", ["evAuth"]);
    expect(results[0].outcome).toBe("ambiguous");
    expect(agentActions[0].actionType).toBe("recon_ambiguous");
    const payload = JSON.parse(agentActions[0].payload as string) as { reason?: string };
    expect(payload.reason).toMatch(/email authentication/i);
  });
});
