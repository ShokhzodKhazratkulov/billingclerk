import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "node:crypto";

/**
 * inbound.ts — the Dunning Reply Agent's inbound substrate (R1). Pins:
 *  - Svix signature verify: valid pass, bad sig, stale timestamp, unset secret,
 *    missing headers, rotated (multi-sig) header.
 *  - payload parse: text vs stripped-html fallback, In-Reply-To/References ids,
 *    "Name <addr>" from, missing message id → null.
 *  - correlation ingest: In-Reply-To match, email fallback, unmatched (single-org),
 *    multi-org drop, replay dedup — all through a fake withOrg tx.
 */

// ── Fake DB + withOrg seam (declared before importing the SUT) ────────────────
interface OrgRow { id: string }
interface DunningEventRow { id: string; orgId: string; customerId: string; sendId: string | null; messageId: string | null; sentAt: Date }
interface CustomerRow { id: string; orgId: string; email: string | null; name: string }
interface BrokerReplyRow { id: string; orgId: string; providerMessageId: string; agentActionId: string | null; [k: string]: unknown }
interface AgentActionRow { id: string; orgId: string; entityType: string; actionType: string; entityId: string; payload: string; reasoning: string; status: string }

let orgs: OrgRow[];
let dunningEvents: DunningEventRow[];
let customers: CustomerRow[];
let brokerReplies: BrokerReplyRow[];
let agentActions: AgentActionRow[];
let idSeq: number;
/** When set, the NEXT brokerReply.create throws it (simulates a genuine DB fault —
 *  NOT a unique violation — so the fault-vs-replay discrimination is testable). */
let failNextReplyCreate: Error | null;

/** Postgres unique-violation shape isUniqueViolation() recognizes (P2002). */
class FakeUnique extends Error {
  code = "P2002";
  constructor() { super("duplicate key value violates unique constraint"); }
}

const fakeTx = {
  dunningEvent: {
    findFirst: async ({ where }: { where: { orgId: string; messageId: { in: string[] } } }) => {
      const hits = dunningEvents
        .filter((e) => e.orgId === where.orgId && e.messageId != null && where.messageId.in.includes(e.messageId))
        .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
      return hits[0] ?? null;
    },
  },
  customer: {
    findFirst: async ({ where }: { where: { orgId: string; id?: string; email?: { equals: string; mode: string } } }) => {
      return (
        customers.find((c) => {
          if (c.orgId !== where.orgId) return false;
          if (where.id) return c.id === where.id;
          if (where.email) return (c.email ?? "").toLowerCase() === where.email.equals.toLowerCase();
          return false;
        }) ?? null
      );
    },
  },
  brokerReply: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (failNextReplyCreate) {
        const e = failNextReplyCreate;
        failNextReplyCreate = null;
        throw e;
      }
      const dup = brokerReplies.find(
        (r) => r.orgId === data.orgId && r.providerMessageId === data.providerMessageId
      );
      if (dup) throw new FakeUnique();
      const row: BrokerReplyRow = { id: `br_${idSeq++}`, agentActionId: null, ...(data as object) } as BrokerReplyRow;
      brokerReplies.push(row);
      return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = brokerReplies.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
  },
  // R11: the triage card is an `InboxItem`. The delegate keeps the fixture's
  // `agentActions` array (the assertions read it) and speaks the spine's columns.
  inboxItem: {
    findFirst: async () => null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `aa_${idSeq++}`,
        ...(data as object),
        // The legacy field names the assertions use, derived from the spine's.
        agent: data.sourceAgent as string,
        // The card CLASS is `kind`; the classifier's VERB rides in
        // `proposedArgs.replyAction`. Exposed as `actionType` so these
        // assertions keep testing WHICH verb was chosen, not the constant class.
        actionType: (data.proposedArgs as { replyAction?: string })?.replyAction ?? (data.kind as string),
        status: "Proposed",
        entityId: data.sourceId as string,
        payload: JSON.stringify(data.proposedArgs ?? {}),
        reasoning: data.reasonCode as string,
      } as unknown as AgentActionRow;
      agentActions.push(row);
      return row;
    },
    updateMany: async () => ({ count: 1 }),
  },
  // Priced at creation (D6); a reply card has no invoice, so it lands UNPRICED
  // — a finding, never a zero (C-5).
  financials: { findMany: async () => [] },
  $executeRawUnsafe: async () => 0,
};

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn(fakeTx),
}));
vi.mock("@/lib/db", () => ({
  default: {
    organization: {
      findMany: async () => orgs.map((o) => ({ id: o.id })),
    },
  },
}));

/** R4 Telegram ping seam — a spy so tests can assert WHEN it fires (after a
 *  "stored" outcome, never for replay/dropped) without touching the real bot/
 *  network. notify-operator.ts's OWN never-throws contract is tested in its
 *  own suite; here we only pin the call-site discipline. */
vi.mock("@/lib/telegram/notify-operator", () => ({ notifyOperator: vi.fn(async () => {}) }));

/** R2 classifier seam. Each test sets `parseReplyResult` (a ParsedReply | null) or
 *  `parseReplyThrows` (to prove a classifier throw can't break ingest — even though
 *  parseReply's real contract never throws). */
import type { ParsedReply } from "./reply-parse";
let parseReplyResult: ParsedReply | null;
let parseReplyThrows: Error | null;
vi.mock("./reply-parse", () => ({
  parseReply: vi.fn(async () => {
    if (parseReplyThrows) throw parseReplyThrows;
    return parseReplyResult;
  }),
}));

import {
  verifySvixSignature,
  parseResendInbound,
  normalizeMessageIds,
  stripHtml,
  handleInboundReply,
  ingestInboundReply,
  type ParsedInboundEmail,
} from "./inbound";
import { notifyOperator } from "@/lib/telegram/notify-operator";

const mockNotifyOperator = notifyOperator as unknown as ReturnType<typeof vi.fn>;

// ── Svix signature helpers ────────────────────────────────────────────────────

const SECRET_B64 = Buffer.from("super-secret-signing-key").toString("base64");
const SECRET = `whsec_${SECRET_B64}`;

/** Build a valid v1 signature over `${id}.${ts}.${body}` the way Svix does. */
function sign(id: string, ts: number, body: string, secret = SECRET): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = crypto.createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return `v1,${sig}`;
}

describe("verifySvixSignature", () => {
  const NOW = 1_800_000_000; // fixed unix seconds
  const ID = "msg_2abc";
  const BODY = JSON.stringify({ type: "email.received", data: { email_id: "e1" } });

  it("accepts a valid signature within the skew window", () => {
    const headers = { id: ID, timestamp: String(NOW), signature: sign(ID, NOW, BODY) };
    expect(verifySvixSignature(SECRET, headers, BODY, NOW)).toEqual({ ok: true });
  });

  it("rejects a bad signature", () => {
    const headers = { id: ID, timestamp: String(NOW), signature: "v1,not-the-real-signature" };
    expect(verifySvixSignature(SECRET, headers, BODY, NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a body that doesn't match the signed content (tamper)", () => {
    const headers = { id: ID, timestamp: String(NOW), signature: sign(ID, NOW, BODY) };
    expect(verifySvixSignature(SECRET, headers, BODY + "tampered", NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("rejects a stale timestamp (>5min skew)", () => {
    const stale = NOW - 6 * 60;
    const headers = { id: ID, timestamp: String(stale), signature: sign(ID, stale, BODY) };
    expect(verifySvixSignature(SECRET, headers, BODY, NOW)).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it("rejects a non-numeric timestamp", () => {
    const headers = { id: ID, timestamp: "not-a-number", signature: sign(ID, NOW, BODY) };
    expect(verifySvixSignature(SECRET, headers, BODY, NOW)).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it("returns 'unconfigured' when the secret is unset", () => {
    const headers = { id: ID, timestamp: String(NOW), signature: sign(ID, NOW, BODY) };
    expect(verifySvixSignature(undefined, headers, BODY, NOW)).toEqual({ ok: false, reason: "unconfigured" });
  });

  it("returns 'missing_headers' when a header is absent", () => {
    expect(
      verifySvixSignature(SECRET, { id: null, timestamp: String(NOW), signature: sign(ID, NOW, BODY) }, BODY, NOW)
    ).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("accepts when the header carries multiple space-separated sigs (rotation)", () => {
    const good = sign(ID, NOW, BODY);
    const headers = { id: ID, timestamp: String(NOW), signature: `v1,stale-old-key ${good}` };
    expect(verifySvixSignature(SECRET, headers, BODY, NOW)).toEqual({ ok: true });
  });
});

// ── Parsing helpers ───────────────────────────────────────────────────────────

describe("normalizeMessageIds", () => {
  it("strips angle brackets and splits lists", () => {
    expect(normalizeMessageIds("<a@x> <b@x>")).toEqual(["a@x", "b@x"]);
    expect(normalizeMessageIds("a@x, b@x")).toEqual(["a@x", "b@x"]);
    expect(normalizeMessageIds(undefined)).toEqual([]);
    expect(normalizeMessageIds(["<a@x>", "<a@x>"])).toEqual(["a@x"]); // dedupe
  });
});

describe("stripHtml", () => {
  it("removes tags and collapses whitespace", () => {
    expect(stripHtml("<p>Hello&nbsp;<b>world</b></p>\n<div>ok</div>")).toBe("Hello world ok");
  });
});

describe("parseResendInbound", () => {
  it("parses a text reply with In-Reply-To + References into the R1 fields", () => {
    const body = JSON.stringify({
      type: "email.received",
      data: {
        email_id: "e-123",
        from: "Acme AP <ap@acme.co>",
        to: ["replies@ar.example"],
        subject: "Re: Past due invoice",
        text: "We'll pay Friday.",
        headers: {
          "Message-Id": "<inbound-9@acme.co>",
          "In-Reply-To": "<out-5@ar.example>",
          References: "<out-1@ar.example> <out-5@ar.example>",
        },
        created_at: "2026-07-09T10:00:00Z",
      },
    });
    const parsed = parseResendInbound(body);
    expect(parsed).not.toBeNull();
    expect(parsed!.providerMessageId).toBe("inbound-9@acme.co");
    expect(parsed!.from).toBe("ap@acme.co");
    expect(parsed!.subject).toBe("Re: Past due invoice");
    expect(parsed!.text).toBe("We'll pay Friday.");
    expect(parsed!.inReplyTo).toContain("out-5@ar.example");
    expect(parsed!.inReplyTo).toContain("out-1@ar.example");
  });

  it("falls back to stripped html when text is absent", () => {
    const body = JSON.stringify({
      type: "email.received",
      data: { email_id: "e-2", from: "x@y.co", html: "<p>Paid <b>already</b>.</p>", headers: {} },
    });
    const parsed = parseResendInbound(body);
    // Tag boundaries insert whitespace (a period after a closing tag reads as
    // "already ."); that's an acceptable substrate excerpt — R2 does real parsing.
    expect(parsed!.text).toBe("Paid already .");
    expect(parsed!.providerMessageId).toBe("e-2"); // no header id → provider email_id
  });

  it("returns null when there is no message id to key idempotency on", () => {
    const body = JSON.stringify({ type: "email.received", data: { from: "x@y.co", text: "hi" } });
    expect(parseResendInbound(body)).toBeNull();
  });

  it("returns null on non-JSON", () => {
    expect(parseResendInbound("not json")).toBeNull();
  });
});

// ── Ingest / correlation ──────────────────────────────────────────────────────

function baseEmail(over: Partial<ParsedInboundEmail> = {}): ParsedInboundEmail {
  return {
    providerMessageId: "inbound-1",
    from: "ap@acme.co",
    to: ["replies@ar.example"],
    subject: "Re: Past due",
    text: "We'll pay next week.",
    inReplyTo: [],
    receivedAt: new Date("2026-07-09T10:00:00Z"),
    attachments: [],
    ...over,
  };
}

describe("ingestInboundReply — correlation", () => {
  beforeEach(() => {
    orgs = [{ id: "org1" }];
    dunningEvents = [];
    customers = [];
    brokerReplies = [];
    agentActions = [];
    idSeq = 1;
    failNextReplyCreate = null;
    parseReplyResult = null;
    parseReplyThrows = null;
  });

  it("matches In-Reply-To → DunningEvent.messageId (org, customer, event, sendId)", async () => {
    dunningEvents.push({
      id: "de1", orgId: "org1", customerId: "cust1", sendId: "send-abc",
      messageId: "out-5@ar.example", sentAt: new Date("2026-07-08T00:00:00Z"),
    });
    const res = await ingestInboundReply(baseEmail({ inReplyTo: ["out-5@ar.example"] }));
    expect(res.kind).toBe("stored");
    if (res.kind !== "stored") throw new Error("unreachable");
    expect(res.matched).toBe(true);
    const reply = brokerReplies[0];
    expect(reply.orgId).toBe("org1");
    expect(reply.customerId).toBe("cust1");
    expect(reply.dunningEventId).toBe("de1");
    expect(reply.sendId).toBe("send-abc");
    // Card filed + stamped back in the SAME transaction. R11 writes
    // `inboxItemId`; `agentActionId` stays NULL on new rows because it points at
    // `AgentActionArchive` — a pre-flip reply's only link to its history (D8).
    expect(reply.inboxItemId).toBe(res.agentActionId);
    expect(reply.agentActionId).toBeNull();
    const action = agentActions[0];
    expect(action.actionType).toBe("reply-review");
    expect(action.entityType).toBe("BrokerReply");
    expect(action.entityId).toBe(reply.id);
    expect(action.status).toBe("Proposed");
  });

  it("falls back to sender email → Customer.email (case-insensitive) when no In-Reply-To match", async () => {
    customers.push({ id: "custX", orgId: "org1", email: "AP@Acme.co", name: "Acme" });
    const res = await ingestInboundReply(baseEmail({ from: "ap@acme.co", inReplyTo: ["unknown@nowhere"] }));
    expect(res.kind).toBe("stored");
    if (res.kind !== "stored") throw new Error("unreachable");
    expect(res.matched).toBe(true);
    expect(brokerReplies[0].customerId).toBe("custX");
    expect(brokerReplies[0].dunningEventId).toBeNull();
  });

  it("stores an UNMATCHED reply (customerId null) in a single-org deployment", async () => {
    const res = await ingestInboundReply(baseEmail({ from: "stranger@nowhere.co" }));
    expect(res.kind).toBe("stored");
    if (res.kind !== "stored") throw new Error("unreachable");
    expect(res.matched).toBe(false);
    expect(brokerReplies[0].customerId).toBeNull();
    // A proposal is still filed so a human sees the unmatched reply.
    expect(agentActions).toHaveLength(1);
  });

  it("DROPS an unmatched reply when multiple orgs exist (no safe attribution)", async () => {
    orgs = [{ id: "org1" }, { id: "org2" }];
    const res = await ingestInboundReply(baseEmail({ from: "stranger@nowhere.co" }));
    expect(res).toEqual({ kind: "dropped", reason: "no_org" });
    expect(brokerReplies).toHaveLength(0);
    expect(agentActions).toHaveLength(0);
  });

  it("is idempotent: a replayed provider message id creates nothing the second time", async () => {
    const email = baseEmail({ providerMessageId: "dup-1", from: "stranger@nowhere.co" });
    const first = await ingestInboundReply(email);
    expect(first.kind).toBe("stored");
    const second = await ingestInboundReply(email);
    expect(second).toEqual({ kind: "replay" });
    expect(brokerReplies).toHaveLength(1);
    expect(agentActions).toHaveLength(1);
  });

  it("In-Reply-To wins over the email fallback when both could match", async () => {
    dunningEvents.push({
      id: "de9", orgId: "org1", customerId: "custEvent", sendId: "s9",
      messageId: "out-9@ar.example", sentAt: new Date("2026-07-08T00:00:00Z"),
    });
    customers.push({ id: "custEmail", orgId: "org1", email: "ap@acme.co", name: "Acme" });
    const res = await ingestInboundReply(baseEmail({ inReplyTo: ["out-9@ar.example"], from: "ap@acme.co" }));
    if (res.kind !== "stored") throw new Error("unreachable");
    expect(brokerReplies[0].customerId).toBe("custEvent"); // event match, not email
  });
});

// ── R2 — classification wired through ingest ───────────────────────────────────

describe("ingestInboundReply — R2 classification", () => {
  beforeEach(() => {
    orgs = [{ id: "org1" }];
    dunningEvents = [];
    customers = [];
    brokerReplies = [];
    agentActions = [];
    idSeq = 1;
    failNextReplyCreate = null;
    parseReplyResult = null;
    parseReplyThrows = null;
  });

  it("a correlated promise_to_pay files reply-promise, stamps parsed fields + payload", async () => {
    dunningEvents.push({
      id: "de1", orgId: "org1", customerId: "cust1", sendId: "s1",
      messageId: "out-5@ar.example", sentAt: new Date("2026-07-08T00:00:00Z"),
    });
    parseReplyResult = { kind: "promise_to_pay", promisedDate: "2026-07-15", confidence: 0.85 };

    const res = await ingestInboundReply(baseEmail({ inReplyTo: ["out-5@ar.example"] }));
    expect(res.kind).toBe("stored");

    const reply = brokerReplies[0];
    expect(reply.parsedKind).toBe("promise_to_pay");
    expect(reply.parsedConfidence).toBe(0.85);
    // Stored as a Date on the row (ISO string → Date in ingest).
    expect(reply.parsedPromisedDate).toBeInstanceOf(Date);
    expect((reply.parsedPromisedDate as Date).toISOString().slice(0, 10)).toBe("2026-07-15");

    const action = agentActions[0];
    expect(action.actionType).toBe("reply-promise");
    expect(action.reasoning).toContain("Parsed: promise to pay by 2026-07-15 (confidence 0.85).");
    const payload = JSON.parse(action.payload);
    expect(payload.parsedKind).toBe("promise_to_pay");
    expect(payload.confidence).toBe(0.85);
    expect(payload.promisedDate).toBe("2026-07-15");
  });

  it("a null parse falls back to reply-review with null parsed fields (unchanged R1)", async () => {
    dunningEvents.push({
      id: "de1", orgId: "org1", customerId: "cust1", sendId: "s1",
      messageId: "out-5@ar.example", sentAt: new Date("2026-07-08T00:00:00Z"),
    });
    parseReplyResult = null;

    const res = await ingestInboundReply(baseEmail({ inReplyTo: ["out-5@ar.example"] }));
    expect(res.kind).toBe("stored");
    expect(brokerReplies[0].parsedKind).toBeNull();
    expect(brokerReplies[0].parsedPromisedDate).toBeNull();
    const action = agentActions[0];
    expect(action.actionType).toBe("reply-review");
    const payload = JSON.parse(action.payload);
    expect(payload.parsedKind).toBeUndefined(); // no parse fields on a raw review card
  });

  it("an UNCORRELATED promise stays reply-review (single-org, no customer)", async () => {
    // No dunning event, no matching customer → single-org unmatched attribution.
    parseReplyResult = { kind: "promise_to_pay", promisedDate: "2026-07-15", confidence: 0.95 };
    const res = await ingestInboundReply(baseEmail({ from: "stranger@nowhere.co" }));
    expect(res.kind).toBe("stored");
    expect(brokerReplies[0].customerId).toBeNull();
    // Kind is RECORDED even though it didn't steer the action.
    expect(brokerReplies[0].parsedKind).toBe("promise_to_pay");
    expect(agentActions[0].actionType).toBe("reply-review");
  });

  it("a classifier THROW is ENFORCED to parsed=null — reply stored as a reply-review card, ingest returns normally, fault captured", async () => {
    // Defense-in-depth (adversarial CRITICAL fix): parseReply's contract is
    // never-throws, but ingest doesn't TRUST it — it enforces it. An escaped throw
    // would propagate → route 500 → Resend retries → the SAME deterministic throw
    // on every redelivery (temperature 0) → the reply is NEVER filed, forever.
    // Unlike a transient DB fault (where a retry can succeed), a parse throw is
    // deterministic on the same input, so the only correct move is capture +
    // degrade to the raw review card.
    parseReplyThrows = new Error("classifier regression");
    const res = await ingestInboundReply(baseEmail({ from: "stranger@nowhere.co" }));
    expect(res.kind).toBe("stored");
    expect(brokerReplies).toHaveLength(1);
    expect(brokerReplies[0].parsedKind).toBeNull(); // no classification stamped
    expect(agentActions).toHaveLength(1);
    expect(agentActions[0].actionType).toBe("reply-review"); // raw review card
    const { captureError } = await import("@/lib/observe");
    expect(vi.mocked(captureError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "ar-agent.inbound.parse-reply" })
    );
  });

  it("a below-threshold correlated classification files reply-review but records the kind", async () => {
    customers.push({ id: "custX", orgId: "org1", email: "ap@acme.co", name: "Acme" });
    parseReplyResult = { kind: "dispute", promisedDate: null, confidence: 0.4 };
    const res = await ingestInboundReply(baseEmail({ from: "ap@acme.co" }));
    expect(res.kind).toBe("stored");
    expect(brokerReplies[0].parsedKind).toBe("dispute");
    expect(brokerReplies[0].parsedConfidence).toBe(0.4);
    expect(agentActions[0].actionType).toBe("reply-review");
  });
});

describe("handleInboundReply — parse + ingest end to end", () => {
  beforeEach(() => {
    orgs = [{ id: "org1" }];
    dunningEvents = [];
    customers = [];
    brokerReplies = [];
    agentActions = [];
    idSeq = 1;
    failNextReplyCreate = null;
    parseReplyResult = null;
    parseReplyThrows = null;
    mockNotifyOperator.mockClear();
  });

  /** A valid single-reply Resend event body. */
  function eventBody(msgId = "in-77@acme.co"): string {
    return JSON.stringify({
      type: "email.received",
      data: {
        email_id: "e-77",
        from: "ap@acme.co",
        text: "Confirmed, paying today.",
        headers: { "Message-Id": `<${msgId}>` },
      },
    });
  }

  it("drops an unparseable body without throwing", async () => {
    const res = await handleInboundReply("not json");
    expect(res).toEqual({ kind: "dropped", reason: "unparseable" });
  });

  it("parses a Resend event and stores the reply", async () => {
    const res = await handleInboundReply(eventBody());
    expect(res.kind).toBe("stored");
    expect(brokerReplies[0].providerMessageId).toBe("in-77@acme.co");
  });

  it("RE-THROWS a genuine (non-unique) ingest fault after capturing it — never mislabels it a drop", async () => {
    // Adjudicated fault discipline: the route must 500 on this so Resend retries
    // (a broker reply is unrecoverable input; the idempotent claim makes the
    // retry safe). A swallowed fault would lose the reply forever as "no_org".
    const dbFault = new Error("connection terminated unexpectedly");
    failNextReplyCreate = dbFault;
    await expect(handleInboundReply(eventBody())).rejects.toThrow("connection terminated unexpectedly");
    const { captureError } = await import("@/lib/observe");
    expect(vi.mocked(captureError)).toHaveBeenCalledWith(
      dbFault,
      expect.objectContaining({ scope: "ar-agent.inbound.ingest" })
    );
    // Nothing landed — the retryable delivery re-ingests from scratch.
    expect(brokerReplies).toHaveLength(0);
    expect(agentActions).toHaveLength(0);
  });

  it("a retry AFTER a fault succeeds (fault → 500 → Resend redelivers → stored)", async () => {
    failNextReplyCreate = new Error("transient outage");
    await expect(handleInboundReply(eventBody())).rejects.toThrow("transient outage");
    // Resend redelivers the same event; the fault has cleared.
    const res = await handleInboundReply(eventBody());
    expect(res.kind).toBe("stored");
    expect(brokerReplies).toHaveLength(1);
  });

  it("a replay (duplicate delivery) still returns normally — NOT a throw", async () => {
    const first = await handleInboundReply(eventBody("dup-9@acme.co"));
    expect(first.kind).toBe("stored");
    const second = await handleInboundReply(eventBody("dup-9@acme.co"));
    expect(second).toEqual({ kind: "replay" });
    expect(brokerReplies).toHaveLength(1);
  });
});

describe("handleInboundReply — R4 Telegram operator ping", () => {
  beforeEach(() => {
    orgs = [{ id: "org1" }];
    dunningEvents = [];
    customers = [];
    brokerReplies = [];
    agentActions = [];
    idSeq = 1;
    failNextReplyCreate = null;
    parseReplyResult = null;
    parseReplyThrows = null;
    mockNotifyOperator.mockClear();
  });

  function eventBody(over: Partial<{ msgId: string; from: string; subject: string }> = {}): string {
    return JSON.stringify({
      type: "email.received",
      data: {
        email_id: "e-ping",
        from: over.from ?? "ap@acme.co",
        subject: over.subject ?? "RE: Invoice 123",
        text: "Confirmed, paying today.",
        headers: { "Message-Id": `<${over.msgId ?? "in-ping@acme.co"}>` },
      },
    });
  }

  it("fires notifyOperator with the broker/subject AFTER a stored outcome (fire-and-forget, so flush a tick)", async () => {
    customers = [{ id: "cust1", orgId: "org1", email: "ap@acme.co", name: "Acme Logistics" }];
    const res = await handleInboundReply(eventBody());
    expect(res.kind).toBe("stored");
    await Promise.resolve(); // flush the un-awaited notifyOperator() microtask
    expect(mockNotifyOperator).toHaveBeenCalledTimes(1);
    const text = mockNotifyOperator.mock.calls[0][0] as string;
    expect(text).toContain("Broker reply");
    expect(text).toContain("Acme Logistics"); // correlated → broker name, not the bare email
    expect(text).toContain("RE: Invoice 123");
  });

  it("falls back to the bare fromEmail when uncorrelated (no matching customer)", async () => {
    const res = await handleInboundReply(eventBody({ from: "unknown@stranger.co" }));
    expect(res.kind).toBe("stored");
    await Promise.resolve();
    expect(mockNotifyOperator).toHaveBeenCalledTimes(1);
    const text = mockNotifyOperator.mock.calls[0][0] as string;
    expect(text).toContain("unknown@stranger.co");
  });

  it("does NOT ping on a replay (nothing new happened)", async () => {
    await handleInboundReply(eventBody({ msgId: "dup-ping@acme.co" }));
    await Promise.resolve();
    mockNotifyOperator.mockClear();
    const second = await handleInboundReply(eventBody({ msgId: "dup-ping@acme.co" }));
    expect(second).toEqual({ kind: "replay" });
    await Promise.resolve();
    expect(mockNotifyOperator).not.toHaveBeenCalled();
  });

  it("does NOT ping on an unparseable drop", async () => {
    const res = await handleInboundReply("not json");
    expect(res).toEqual({ kind: "dropped", reason: "unparseable" });
    await Promise.resolve();
    expect(mockNotifyOperator).not.toHaveBeenCalled();
  });

  it("does NOT ping when the ingest throws (fault path — notify only follows a committed store)", async () => {
    failNextReplyCreate = new Error("connection reset");
    await expect(handleInboundReply(eventBody())).rejects.toThrow("connection reset");
    await Promise.resolve();
    expect(mockNotifyOperator).not.toHaveBeenCalled();
  });

  it("a notifyOperator rejection never escapes handleInboundReply (fire-and-forget swallows it)", async () => {
    mockNotifyOperator.mockRejectedValueOnce(new Error("telegram down"));
    const res = await handleInboundReply(eventBody({ msgId: "ping-throws@acme.co" }));
    expect(res.kind).toBe("stored");
    // The rejection is on an un-awaited promise; asserting no throw reached here
    // (the await above already proves it) is the whole contract under test.
  });
});
