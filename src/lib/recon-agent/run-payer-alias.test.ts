import { describe, it, expect, vi, beforeEach } from "vitest";
import { inboxDedupeKey } from "@/lib/inbox/contract";

/**
 * PAYER ALIASES against the sweep (recall fix F3) — the recall audit's own fixture, end to end.
 *
 * Split out of run.test.ts rather than appended to it: that file is at its LOC ratchet pin, and
 * this suite needs a fixture the sweep tests do not (a payer whose NAME is not the customer's).
 * The fake tx below is deliberately the NARROW one this suite needs — the broad sweep harness
 * (VIN paths, noise cleanup, P2002 races) stays in run.test.ts.
 *
 * WHAT IT PINS. The audit measured 22 real payments ($10,285 over 36 days) refused because the
 * payer NAME on the remittance is not the customer name in the book — canonically "TR EXPRESS
 * INC" paying loads booked under "Auto Express TR Express", ref and amount both green, signal 2
 * unresolved, and the same refusal repeating on every later payment from that payer. These tests
 * hold the whole loop: refused without an alias, matched with one, reverted when the row is
 * removed (the negative control), and the payer SUGGESTION never doing the matching itself.
 */
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/recon-agent/llm-adjudicate", () => ({
  adjudicateUnmatched: vi.fn(async () => ({ considered: 0, suggested: 0, calls: 0, failures: 0 })),
}));
vi.mock("@/lib/recon-agent/source-unavailable", () => ({
  archiveSourceUnavailableEvidence: async () => ({
    archived: 0, evidenceIds: [], cardsClosed: 0, cardsDeferred: 0,
  }),
  findActiveSourceUnavailableEvidenceIds: async () => [],
}));
vi.mock("@/lib/audit", () => ({
  logAction: vi.fn().mockResolvedValue(undefined),
  systemActor: (orgId: string, label: string) => ({ orgId, userId: `system:${label}`, email: `${label}@x`, role: "system" }),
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
}
interface CustomerRow {
  id: string;
  orgId: string;
  name: string;
  quickPayFeePercent: number | null;
}
/** A learned payer alias row — the CustomerPayerAlias table, as data. */
interface AliasRow {
  orgId: string;
  normalizedKey: string;
  customerId: string;
  source: "seed" | "human";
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
let aliases: AliasRow[];
let loads: LoadRow[];
let agentActions: AAgent[];
let idSeq: number;

const fakeTx = {
  $executeRaw: async () => 0,
  paymentEvidence: {
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      evidence
        .filter((e) => e.orgId === where.orgId)
        .filter((e) => {
          const idIn = where.id as { in: string[] } | undefined;
          return idIn ? idIn.in.includes(e.id) : true;
        })
        .map((e) => ({
          id: e.id,
          payerLabel: e.payerLabel,
          customerId: e.customerId,
          claimedRef: e.claimedRef,
          normalizedRef: e.normalizedRef,
          amountCents: e.amountCents,
          rawExtract: null,
        })),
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
  customer: {
    findMany: async ({ where }: { where: { orgId: string } }) =>
      customers.filter((c) => c.orgId === where.orgId).map((c) => ({ id: c.id, name: c.name })),
  },
  // THE table this suite is about: the matcher reads it on every sweep, and a row in it is what
  // flips the outcome from refused to exact.
  customerPayerAlias: {
    findMany: async ({ where }: { where: { orgId: string } }) =>
      aliases
        .filter((a) => a.orgId === where.orgId)
        .map((a) => ({
          normalizedKey: a.normalizedKey,
          customerId: a.customerId,
          source: a.source,
        })),
  },
  load: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      const statusNot = (where.status as { not?: string } | undefined)?.not;
      const orArms = (where.OR as Array<Record<string, unknown>> | undefined) ?? [];
      const loadNumberIn = orArms.find((a) => a.loadNumber)?.loadNumber as { in: string[] } | undefined;
      return loads
        .filter((l) => l.orgId === where.orgId && l.paymentMethod === "BILL" && l.loadNumber != null && l.hasFinancials)
        .filter((l) => (statusNot != null ? l.status !== statusNot : true))
        .filter((l) => (loadNumberIn == null ? orArms.length === 0 : loadNumberIn.in.includes(l.loadNumber!)))
        .map((l) => ({
          loadNumber: l.loadNumber,
          vin: l.vin,
          customerId: l.customerId,
          customerName: l.customerName,
          financials: { id: l.finId, grossRate: l.grossRate, invoiceStatus: l.invoiceStatus, paidDate: l.paidDate },
          customer: { quickPayFeePercent: customers.find((c) => c.id === l.customerId)?.quickPayFeePercent ?? null },
        }));
    },
  },
  // R11: the cards are `InboxItem` rows. Same translating-delegate shape as
  // `run.test.ts` — the fixture rows keep their legacy field NAMES because the
  // assertions read them; the delegate speaks the spine's columns, so the code
  // under test sees exactly what Postgres would.
  inboxItem: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      const srcIn = where.sourceId as { in: string[] } | undefined;
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      return agentActions
        .filter((a) => a.orgId === where.orgId && a.agent === where.sourceAgent)
        .filter((a) => (stateNot != null ? a.status !== stateNot : true))
        .filter((a) => (srcIn ? srcIn.in.includes(a.entityId) : true))
        .map((a) => ({
          id: a.id,
          sourceId: a.entityId,
          kind: a.actionType,
          dedupeKey: inboxDedupeKey.recon(a.entityId),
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
          (dedupeKey === undefined || inboxDedupeKey.recon(a.entityId) === dedupeKey) &&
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
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const stateNot = (where.state as { not?: string } | undefined)?.not;
      let count = 0;
      for (const a of agentActions) {
        if (a.orgId === where.orgId && a.id === where.id && (stateNot == null || a.status !== stateNot)) {
          if (typeof data.state === "string") a.status = data.state;
          if (typeof data.kind === "string") a.actionType = data.kind;
          if (data.proposedArgs !== undefined) a.payload = JSON.stringify(data.proposedArgs);
          count++;
        }
      }
      return { count };
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row: AAgent = {
        id: `aa${idSeq++}`,
        orgId: data.orgId as string,
        agent: data.sourceAgent as string,
        actionType: data.kind as string,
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
  // The producer PRICES at creation (`deriveExposure`, owner ruling D6). This
  // suite's fixtures carry no invoices, so an empty result is the honest answer
  // and the card lands UNPRICED — a finding to surface, never a zero (C-5).
  financials: { findMany: async () => [] },
  auditLog: { create: async () => ({ id: "audit" }) },
  $executeRawUnsafe: async () => 0,
};

/** The frozen match fingerprint inside a stored card payload. */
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

import { sweepEvidence } from "./run";

beforeEach(() => {
  evidence = [];
  customers = [];
  aliases = [];
  loads = [];
  agentActions = [];
  idSeq = 1;
});

/** The audit's TR EXPRESS shape: one BILL load owned by "Auto Express TR Express", one
 *  remittance line signed "TR EXPRESS INC" whose ref and amount both agree. */
function seedTrExpress(): void {
  customers = [
    { id: "cust_tr", orgId: "org1", name: "Auto Express TR Express", quickPayFeePercent: null },
    { id: "cust_montway", orgId: "org1", name: "Montway Auto Transport", quickPayFeePercent: null },
  ];
  loads = [
    {
      orgId: "org1",
      loadNumber: "884412",
      vin: null,
      customerId: "cust_tr",
      customerName: "Auto Express TR Express",
      paymentMethod: "BILL",
      status: "Delivered",
      hasFinancials: true,
      finId: "finTr",
      grossRate: 92_500,
      invoiceStatus: "Sent",
      paidDate: null,
    },
  ];
  evidence = [
    {
      id: "evTr",
      orgId: "org1",
      payerLabel: "TR EXPRESS INC",
      // NULL, exactly as intake stores it when the payer name matched no customer.
      customerId: null,
      claimedRef: "884412",
      normalizedRef: "884412",
      amountCents: 92_500,
      status: "unmatched",
      matchedFinancialsId: null,
    },
  ];
}

/** Reset the mutable per-evidence state the sweep writes, so the SAME fixture can be swept
 *  again after the alias is added or removed (the negative control). */
function resetSweepState(): void {
  evidence[0].status = "unmatched";
  evidence[0].matchedFinancialsId = null;
  agentActions = [];
}

describe("sweepEvidence — payer alias resolves the audit's refused payments", () => {
  it("WITHOUT an alias: ref + amount agree, payer does not → refused as ambiguous (the 36-day defect)", async () => {
    seedTrExpress();
    const { results } = await sweepEvidence("org1", ["evTr"]);
    expect(results[0].outcome).toBe("ambiguous");
    expect(results[0].signals.ref).toBe("matched");
    expect(results[0].signals.payer).toBe("unresolved");
    expect(agentActions[0].actionType).toBe("recon_ambiguous");
    expect(evidence[0].status).toBe("held");
  });

  it("WITH the alias row: the same evidence matches exactly and offers a mark-paid card", async () => {
    seedTrExpress();
    aliases = [
      { orgId: "org1", normalizedKey: "TREXPRESS", customerId: "cust_tr", source: "human" },
    ];
    const { results } = await sweepEvidence("org1", ["evTr"]);
    expect(results[0].outcome).toBe("exact");
    expect(results[0].signals.payer).toBe("matched");
    expect(results[0].matchedFinancialsId).toBe("finTr");
    expect(agentActions[0].actionType).toBe("recon_mark_paid");
    expect(evidence[0].status).toBe("matched");
  });

  it("NEGATIVE CONTROL: removing the alias reverts the match to refused; restoring it re-matches", async () => {
    seedTrExpress();
    aliases = [
      { orgId: "org1", normalizedKey: "TREXPRESS", customerId: "cust_tr", source: "human" },
    ];
    expect((await sweepEvidence("org1", ["evTr"])).results[0].outcome).toBe("exact");

    // Remove the row — nothing else changes. The match must fall back to refused.
    aliases = [];
    resetSweepState();
    expect((await sweepEvidence("org1", ["evTr"])).results[0].outcome).toBe("ambiguous");

    // Restore it — green again. This is what proves the ALIAS is doing the work, and not some
    // unrelated change to the fixture, the normalizer, or the candidate prefilter.
    aliases = [
      { orgId: "org1", normalizedKey: "TREXPRESS", customerId: "cust_tr", source: "human" },
    ];
    resetSweepState();
    expect((await sweepEvidence("org1", ["evTr"])).results[0].outcome).toBe("exact");
  });

  it("an alias for ANOTHER customer does not confirm this load (signal 2 still kills the ref hit)", async () => {
    seedTrExpress();
    aliases = [
      {
        orgId: "org1",
        normalizedKey: "TREXPRESS",
        customerId: "cust_montway",
        source: "human",
      },
    ];
    const { results } = await sweepEvidence("org1", ["evTr"]);
    expect(results[0].outcome).toBe("ambiguous");
    expect(results[0].signals.payer).toBe("mismatch");
    expect(evidence[0].status).toBe("held");
  });

  it("ignores an intake-time customer snapshot after a later Customer makes its seed family ambiguous", async () => {
    customers = [
      { id: "cust_ready", orgId: "org1", name: "Ready Logistics", quickPayFeePercent: null },
      { id: "cust_manheim", orgId: "org1", name: "Manheim", quickPayFeePercent: null },
    ];
    aliases = [
      { orgId: "org1", normalizedKey: "COX", customerId: "cust_ready", source: "seed" },
    ];
    loads = [
      {
        orgId: "org1",
        loadNumber: "991234",
        vin: null,
        customerId: "cust_ready",
        customerName: "Ready Logistics",
        paymentMethod: "BILL",
        status: "Delivered",
        hasFinancials: true,
        finId: "finCoxStale",
        grossRate: 75_000,
        invoiceStatus: "Sent",
        paidDate: null,
      },
    ];
    evidence = [
      {
        id: "evCoxStale",
        orgId: "org1",
        payerLabel: "Cox",
        // Intake ran before Manheim existed and froze this once-valid seed resolution.
        customerId: "cust_ready",
        claimedRef: "991234",
        normalizedRef: "991234",
        amountCents: 75_000,
        status: "unmatched",
        matchedFinancialsId: null,
      },
    ];

    const { results } = await sweepEvidence("org1", ["evCoxStale"]);
    expect(results[0].outcome).toBe("ambiguous");
    expect(results[0].signals.payer).toBe("unresolved");
    expect(agentActions[0].actionType).toBe("recon_ambiguous");
  });

  it("the refused card carries a PROPOSE-ONLY payer suggestion for the one-click link", async () => {
    seedTrExpress();
    await sweepEvidence("org1", ["evTr"]);
    const payload = JSON.parse(agentActions[0].payload as string) as {
      payerSuggestion?: { payerKey: string; customerId: string; customerName: string } | null;
    };
    expect(payload.payerSuggestion).toEqual({
      payerKey: "TREXPRESS",
      customerId: "cust_tr",
      customerName: "Auto Express TR Express",
    });
  });

  it("the suggestion NEVER matches on its own — a suggested card is still refused, evidence unresolved", async () => {
    seedTrExpress();
    const { results } = await sweepEvidence("org1", ["evTr"]);
    // The suggestion exists (previous test) AND the outcome is still ambiguous: it informs a
    // human, it does not feed payerAgrees. The card offered is the refusal, never a bookable
    // mark-paid, and the evidence stays HELD rather than reflecting as matched.
    expect(results[0].outcome).toBe("ambiguous");
    expect(results[0].signals.payer).toBe("unresolved");
    expect(evidence[0].status).toBe("held");
    expect(agentActions.map((a) => a.actionType)).toEqual(["recon_ambiguous"]);
  });

  it("NO suggestion when two customers are plausible (the AUTO EXPRESS trap)", async () => {
    seedTrExpress();
    customers.push({
      id: "cust_other",
      orgId: "org1",
      name: "TR Express Logistics",
      quickPayFeePercent: null,
    });
    await sweepEvidence("org1", ["evTr"]);
    const payload = JSON.parse(agentActions[0].payload as string) as {
      payerSuggestion?: unknown;
    };
    expect(payload.payerSuggestion).toBeNull();
  });
});
