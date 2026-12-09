/**
 * Dunning Reply Agent — inbound webhook LOGIC (R1, SUBSTRATE ONLY, no LLM).
 *
 * The thin route (src/app/api/webhooks/resend-inbound/route.ts) verifies the Svix
 * signature and hands the raw body here. This module:
 *   1. parses Resend's `email.received` payload,
 *   2. resolves the tenant (org) — In-Reply-To → DunningEvent.messageId first,
 *      then a single-org fallback,
 *   3. idempotently claims the reply (BrokerReply @@unique(orgId, providerMessageId)),
 *   4. correlates it to the outbound touch (customerId / dunningEventId / sendId),
 *   5. files an AgentAction "reply-review" proposal for a human to triage,
 *   6. stamps agentActionId back on the reply.
 *
 * SERVER-ONLY: db / with-org. Never import from a client bundle (C-8). The Svix
 * verify helpers below are pure (node:crypto only) and separately unit-testable.
 *
 * RLS (C-1): under prod `rls_app` (NOBYPASSRLS), a bare query on a tenant table
 * with no GUC set sees 0 rows. So org resolution CANNOT bare-query DunningEvent by
 * messageId — the messageId lookup runs per-org inside withOrg. Organization is
 * bootstrap-exempt (no RLS) and IS readable bare, so we enumerate orgs first, then
 * probe each with its own GUC. Every data write here runs inside withOrg(orgId).
 */
import "server-only";
import crypto from "node:crypto";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { parseReply } from "@/lib/ar-agent/reply-parse";
import { decideReplyProposal } from "@/lib/ar-agent/reply-decide";
import { notifyOperator } from "@/lib/telegram/notify-operator";
import { esc } from "@/lib/telegram/format";
import { uploadDocumentBytes, createDocumentRow } from "@/lib/documents";
import { sha256Hex } from "@/lib/content-hash";
import type { Prisma } from "@prisma/client";
import { upsertInboxItem } from "@/lib/inbox/producers";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import { inboxProposalHash } from "@/lib/inbox/fingerprint";
import { AR_SOURCE_AGENT, AR_REPLY_SOURCE_TYPE } from "@/lib/ar-agent/dunning-payload";
import {
  normalizeMessageIds,
  parseAttachments,
  parseResendInbound,
  stripHtml,
  type ParsedAttachment,
  type ParsedInboundEmail,
} from "@/lib/ar-agent/inbound-parse";

/** The Resend wire-format half now lives in the PURE `./inbound-parse.ts` (this
 *  file sat exactly at its check-loc pin and the ratchet only tightens). Every
 *  public symbol is re-exported here, so the route and both test files import
 *  the same paths they always did. */
export {
  normalizeMessageIds,
  parseAttachments,
  parseResendInbound,
  stripHtml,
  type ParsedAttachment,
  type ParsedInboundEmail,
};

// ────────────────────────────────────────────────────────────────────────────
// Svix signature verification (pure — node:crypto only; unit-tested in isolation)
// ────────────────────────────────────────────────────────────────────────────

/** The three Svix headers a webhook delivery carries. */
export interface SvixHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

/** Result of a verification attempt — a discriminated reason so the route can map
 *  each failure to the right status (401 bad sig, 503 unconfigured). */
export type SvixVerifyResult =
  | { ok: true }
  | { ok: false; reason: "unconfigured" | "missing_headers" | "stale_timestamp" | "bad_signature" };

/** Max clock skew (seconds) between the delivery timestamp and now — replays or a
 *  wildly-off clock are rejected. Svix's own default is 5 minutes. */
const MAX_SKEW_SECONDS = 5 * 60;

/**
 * Verify a Svix (Resend) webhook signature with node:crypto (NO new dependency).
 *
 * Svix signs `${id}.${timestamp}.${rawBody}` with HMAC-SHA256 keyed on the raw
 * bytes of the secret's base64 portion (the part AFTER the "whsec_" prefix), and
 * emits the signature base64 in the `svix-signature` header as a SPACE-separated
 * list of `v1,<sig>` entries (a secret can be rotated → multiple valid sigs). We
 * recompute and constant-time compare against EACH entry; a match on any passes.
 *
 * Fails closed on every ambiguity: unset secret → "unconfigured"; a missing header
 * → "missing_headers"; a timestamp outside ±5min → "stale_timestamp"; no matching
 * v1 entry → "bad_signature".
 *
 * @param secret the RESEND_INBOUND_SECRET env value (e.g. "whsec_<base64>")
 * @param headers svix-id / svix-timestamp / svix-signature
 * @param rawBody the EXACT raw request body string (signature is over raw bytes)
 * @param nowSeconds injectable clock (unix seconds) for deterministic tests
 */
export function verifySvixSignature(
  secret: string | undefined,
  headers: SvixHeaders,
  rawBody: string,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): SvixVerifyResult {
  if (!secret) return { ok: false, reason: "unconfigured" };
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing_headers" };

  // Reject a stale/absurd timestamp (replay + skew guard). A non-numeric timestamp
  // fails the isFinite check → treated as bad (fail closed).
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > MAX_SKEW_SECONDS) {
    return { ok: false, reason: "stale_timestamp" };
  }

  // The signing secret is base64 AFTER the "whsec_" prefix (Svix format). If the
  // prefix is absent, treat the whole value as the base64 body (defensive).
  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signedContent = `${id}.${timestamp}.${rawBody}`;
  const expected = crypto.createHmac("sha256", secretBytes).update(signedContent).digest("base64");
  const expectedBuf = Buffer.from(expected);

  // The header is a space-separated list of "v1,<sig>" (rotation → multiple).
  for (const entry of signature.split(" ")) {
    const comma = entry.indexOf(",");
    if (comma === -1) continue;
    const version = entry.slice(0, comma);
    const sig = entry.slice(comma + 1);
    if (version !== "v1" || !sig) continue;
    const sigBuf = Buffer.from(sig);
    // timingSafeEqual throws on unequal lengths — guard first (a length mismatch IS
    // a mismatch, but must not throw). Equal-length compare stays constant-time.
    if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return { ok: true };
    }
  }
  return { ok: false, reason: "bad_signature" };
}

// ────────────────────────────────────────────────────────────────────────────
// Payload parsing (pure)
// ────────────────────────────────────────────────────────────────────────────
// Org resolution + ingest (server — withOrg/db)
// ────────────────────────────────────────────────────────────────────────────

/** The correlation a reply resolves to (any field may stay null when unmatched). */
interface Correlation {
  customerId: string | null;
  dunningEventId: string | null;
  sendId: string | null;
}

/**
 * Resolve the tenant + correlation for an inbound reply.
 *
 * Strategy (spec): DO NOT hardcode a single org.
 *  1. If the reply carries In-Reply-To/References ids, probe each org for a
 *     DunningEvent whose messageId matches — a hit gives the org AND the full
 *     correlation (customerId / dunningEventId / sendId). This is authoritative.
 *  2. Otherwise fall back by SENDER: probe each org for a Customer whose email
 *     matches (case-insensitive) — gives the org + customerId (no event/sendId).
 *  3. If neither matched, attribute to the org that owns AR: when EXACTLY ONE
 *     Organization exists, use it (unmatched — customerId null). When MULTIPLE
 *     exist and nothing matched, return null → the route logs + drops with 200
 *     (a non-2xx would make Resend retry a reply we can't route).
 *
 * LIMITATION (documented): the email fallback probes orgs in id order and takes
 * the FIRST org with a matching customer email. In a true multi-org deployment
 * two tenants could share a broker address on the same inbound domain, so this
 * could misattribute; today's deployment is effectively single-org, and the
 * In-Reply-To path (step 1) is exact and preferred. R2+ should scope the inbound
 * address per-org to remove the ambiguity.
 */
export async function resolveInboundOrg(
  email: ParsedInboundEmail
): Promise<{ orgId: string; correlation: Correlation } | null> {
  const orgs = await prisma.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  if (orgs.length === 0) return null;

  // Step 1 — In-Reply-To → DunningEvent.messageId (exact, authoritative).
  if (email.inReplyTo.length > 0) {
    for (const { id: orgId } of orgs) {
      const event = await withOrg(orgId, (tx) =>
        tx.dunningEvent.findFirst({
          where: { orgId, messageId: { in: email.inReplyTo } },
          orderBy: { sentAt: "desc" },
          select: { id: true, customerId: true, sendId: true },
        })
      );
      if (event) {
        return {
          orgId,
          correlation: { customerId: event.customerId, dunningEventId: event.id, sendId: event.sendId ?? null },
        };
      }
    }
  }

  // Step 2 — sender email → Customer.email (case-insensitive), per-org probe.
  if (email.from) {
    for (const { id: orgId } of orgs) {
      const customer = await withOrg(orgId, (tx) =>
        tx.customer.findFirst({
          where: { orgId, email: { equals: email.from, mode: "insensitive" } },
          select: { id: true },
        })
      );
      if (customer) {
        return { orgId, correlation: { customerId: customer.id, dunningEventId: null, sendId: null } };
      }
    }
  }

  // Step 3 — no match. Single-org → attribute there (unmatched). Multi-org → drop.
  if (orgs.length === 1) {
    return { orgId: orgs[0].id, correlation: { customerId: null, dunningEventId: null, sendId: null } };
  }
  return null;
}

/** The outcome the route turns into a response + a log line. Always a 200-mapped
 *  outcome except a bad signature (handled in the route before we get here). */
export type IngestResult =
  | {
      kind: "stored";
      orgId: string; // D2: carried out so persistReplyAttachments can key its withOrg writes
      brokerReplyId: string;
      agentActionId: string;
      matched: boolean;
      // R4 notify fields — the display bits handleInboundReply needs to push a
      // Telegram ping to the operator AFTER this tx commits. Not persisted
      // anywhere new; just carried out of the tx alongside the ids already
      // returned so the notify call needs no second query.
      brokerName?: string;
      fromEmail: string;
      subject: string | null;
      parsedKind?: string | null;
    }
  | { kind: "replay" } // idempotent duplicate — nothing created
  | { kind: "dropped"; reason: "unparseable" | "no_org" };

/** First N chars of the reply body for the proposal card excerpt. */
function excerpt(text: string, n = 500): string {
  const t = text.trim();
  return t.length <= n ? t : t.slice(0, n);
}

/**
 * Ingest one already-verified inbound reply: resolve org, idempotently claim the
 * BrokerReply, correlate, file the "reply-review" AgentAction proposal, and stamp
 * agentActionId back on the reply — ALL of the tenant writes inside withOrg(orgId).
 *
 * Idempotent (C-7): the BrokerReply create is guarded by @@unique(orgId,
 * providerMessageId); a replayed delivery hits it → we catch the unique violation
 * and return { kind: "replay" } (no proposal, no double-file). The proposal create
 * + agentActionId stamp are in the SAME withOrg tx as the reply insert, so a reply
 * row can never exist without its proposal (they commit together or not at all).
 *
 * @param now THIS INGEST'S frozen instant, defaulted here because this is an
 *   entry point (the idiom `verifyInboundSignature`'s `nowSeconds` uses). NOT
 *   `email.receivedAt` (2B review F5): that is a PROVIDER-SUPPLIED wire
 *   timestamp, and the projection feeds `now` to the signed priority policy —
 *   a delivery stamped days off would classify the card against a clock nobody
 *   here is on. `receivedAt` stays the reply's recorded arrival time.
 */
export async function ingestInboundReply(
  email: ParsedInboundEmail,
  now: Date = new Date()
): Promise<IngestResult> {
  const resolved = await resolveInboundOrg(email);
  if (!resolved) return { kind: "dropped", reason: "no_org" };
  const { orgId, correlation } = resolved;

  // R2: classify the reply via the LLM edge — OUTSIDE the tx (a withOrg tx must
  // never stay open across a network call). parseReply's CONTRACT is never-throws
  // (null on any failure: key unset, timeout, HTTP error, schema mismatch), and a
  // null parse degrades to the R1 raw "reply-review" card. The LLM decides NOTHING
  // here — decideReplyProposal maps the (kind, confidence, correlation) to an
  // actionType DETERMINISTICALLY in code.
  //
  // DEFENSE-IN-DEPTH: that never-throws contract is load-bearing for ingest — a
  // parse failure must degrade to the raw review card, never 500-loop the webhook
  // (an escaped throw here would propagate → route 500 → Resend retries → the same
  // deterministic throw on every redelivery → the reply is NEVER filed). So ingest
  // doesn't TRUST the contract, it ENFORCES it: any throw is captured and treated
  // as parsed = null.
  let parsed: Awaited<ReturnType<typeof parseReply>> = null;
  try {
    parsed = await parseReply({
      rawText: email.text,
      subject: email.subject,
      receivedAt: email.receivedAt,
    });
  } catch (e) {
    captureError(e, {
      scope: "ar-agent.inbound.parse-reply",
      extra: { providerMessageId: email.providerMessageId, from: email.from },
    });
  }
  const decision = decideReplyProposal(parsed, correlation.customerId != null);

  try {
    return await withOrg(orgId, async (tx) => {
      // 1. Claim the reply (idempotency guard is the @@unique below), stamping the
      //    parsed fields (null when unclassified — same as R1).
      const reply = await tx.brokerReply.create({
        data: {
          orgId,
          customerId: correlation.customerId,
          dunningEventId: correlation.dunningEventId,
          sendId: correlation.sendId,
          fromEmail: email.from,
          subject: email.subject,
          rawText: email.text,
          receivedAt: email.receivedAt,
          providerMessageId: email.providerMessageId,
          // R2 parse fields — the classifier's validated output (or null).
          parsedKind: decision.parsedKind,
          parsedConfidence: decision.parsedConfidence,
          parsedPromisedDate: decision.parsedPromisedDate ? new Date(decision.parsedPromisedDate) : null,
        },
      });

      // 2. Look up the broker name for the proposal card (best-effort — a null
      //    customerId or a since-deleted customer just leaves it undefined).
      let brokerName: string | undefined;
      if (correlation.customerId) {
        const customer = await tx.customer.findFirst({
          where: { id: correlation.customerId, orgId },
          select: { name: true },
        });
        brokerName = customer?.name ?? undefined;
      }

      // 3. File the proposal. entityType "BrokerReply" is NEW — the /agents inbox
      //    tolerates it (parseAgentActionPayload returns null → the card renders
      //    minimally off `reasoning`; mapAgentActionsByFinancialsId only keys
      //    Customer/Financials, so this contributes no billing-row keys). The
      //    actionType is decideReplyProposal's deterministic choice: "reply-review"
      //    by default, or a specific reply-* verb when a high-confidence classified
      //    kind is correlated to a customer. The reasoning gets a DETERMINISTIC
      //    suffix (enum + extracted date only — never raw model prose). Approving
      //    ANY reply-* actionType today fails safe as "malformed" in execute.ts
      //    (its payload isn't a DunningPayload → no email is ever sent); R3 wires
      //    the real approval behavior.
      const matchedLabel = correlation.customerId ? (brokerName ?? "a known broker") : "an unmatched sender";
      const reasoning =
        `Broker reply received from ${email.from} (${matchedLabel})` +
        `${email.subject ? ` — "${email.subject}"` : ""}. Review and decide next step.` +
        decision.reasoningSuffix;
      const proposalPayload = JSON.stringify({
        brokerReplyId: reply.id,
        customerId: correlation.customerId,
        ...(brokerName ? { brokerName } : {}),
        fromEmail: email.from,
        subject: email.subject,
        excerpt: excerpt(email.text),
        receivedAt: email.receivedAt.toISOString(),
        // Parsed fields on the payload ONLY when the classification steered a
        // specific reply-* actionType (a raw review card carries none) — R3's
        // approval UI reads these; the deterministic enum kind + validated date +
        // clamped confidence, never any model prose.
        ...(decision.actionType !== "reply-review"
          ? {
              parsedKind: decision.parsedKind,
              confidence: decision.parsedConfidence,
              promisedDate: decision.parsedPromisedDate,
            }
          : {}),
      });
      // R11: ONE producer call, in the SAME tx as the `BrokerReply` create, so a
      // reply can never exist without its card (or vice versa). Channel "agent":
      // this is the INBOUND WEBHOOK only — no human and no MCP credential
      // produced it (C-19). `sourceFingerprint` is the reply's own identity: a
      // broker reply is an IMMUTABLE fact that arrived once, so nothing about it
      // can drift and nothing may ever bump this card's `version` (§1.3).
      const card = await upsertInboxItem(tx, orgId, now, {
        sourceAgent: AR_SOURCE_AGENT,
        // Keyed by the BROKER REPLY id, not the provider's message id: the
        // `@@unique(orgId, providerMessageId)` on `BrokerReply` above already
        // made re-delivery a no-op before this line runs, and the reply row is
        // the identity every downstream reader (follow-ups, disputes) joins on.
        dedupeKey: inboxDedupeKey.arReply(reply.id),
        sourceType: AR_REPLY_SOURCE_TYPE,
        sourceId: reply.id,
        // THE CARD CLASS is `ar_reply_triage`, one of the closed
        // `INBOX_ITEM_KINDS` the registry and the totality guard reason about.
        // The CLASSIFIER'S VERB (`reply-promise`, `reply-review`, …) is NOT
        // lost — it rides in `proposedArgs.replyAction`. Promoting the verb to a
        // `kind` would have minted four card classes with no registered action,
        // i.e. four fake-actionable classes, which R7's guard exists to refuse.
        kind: "ar_reply_triage",
        reason: reasoning,
        entityType: "BrokerReply",
        entityId: reply.id,
        customerId: correlation.customerId,
        proposedArgs: {
          ...(JSON.parse(proposalPayload) as Record<string, unknown>),
          replyAction: decision.actionType,
        } as Prisma.InputJsonValue,
        proposalHash: inboxProposalHash(JSON.parse(proposalPayload)),
        sourceFingerprint: `v1:broker-reply:${reply.id}`,
      });

      // 4. Stamp the card id back on the reply (same tx). `agentActionId` is
      //    LEFT ALONE: it is a pre-flip reply's only link to the decision history
      //    now in `AgentActionArchive` (D8). `inboxItemId` is the new pointer.
      if (card.itemId !== null) {
        await tx.brokerReply.update({
          where: { id: reply.id },
          data: { inboxItemId: card.itemId },
        });
      }

      return {
        kind: "stored" as const,
        orgId,
        brokerReplyId: reply.id,
        agentActionId: card.itemId ?? "",
        matched: correlation.customerId != null,
        brokerName,
        fromEmail: email.from,
        subject: email.subject,
        parsedKind: decision.actionType !== "reply-review" ? decision.parsedKind : null,
      };
    });
  } catch (e) {
    // Replay: the @@unique(orgId, providerMessageId) rejected a duplicate delivery.
    // That's the idempotent no-op path, not an error — return cleanly.
    if (isUniqueViolation(e)) return { kind: "replay" };
    throw e;
  }
}

/**
 * Persist an inbound reply's attachments as Document rows (source "email"),
 * tied to the BrokerReply — best-effort SUPPLEMENTARY evidence, run AFTER the
 * ingest tx has committed (never inside it). The reply row must NEVER be held
 * hostage by attachment persistence, so this is entirely detached: it takes the
 * already-committed brokerReplyId + org, and any failure is captured, never
 * thrown (an escaped throw would 500 the webhook post-commit → Resend retries →
 * the idempotent reply ingest replays but the reply is already stored).
 *
 * Ordering (D1 contract): the R2 write (uploadDocumentBytes) is a NETWORK op and
 * runs OUTSIDE any tx; the Document row (createDocumentRow) is written INSIDE a
 * withOrg tx. One withOrg tx per attachment keeps a single bad row from rolling
 * back the others.
 *
 * Idempotency (C-7): a webhook redelivery re-enters here with the SAME
 * brokerReplyId + the same attachment bytes. Dedupe on (orgId, brokerReplyId,
 * sha256) via a pre-insert existence check so a replay never creates duplicate
 * Document rows. (The reply row itself is deduped by @@unique in the tx; this is
 * the parallel guard for its attachments.)
 *
 * @returns the count of Document rows actually created (0 when none/deduped/off)
 */
export async function persistReplyAttachments(
  orgId: string,
  brokerReplyId: string,
  attachments: ParsedAttachment[]
): Promise<number> {
  if (attachments.length === 0) return 0;
  let created = 0;
  for (const att of attachments) {
    try {
      // Fingerprint the RAW bytes first — the dedupe key AND the Document.sha256.
      // (uploadDocumentBytes also hashes the stored bytes; we hash here too so the
      // pre-insert dedupe check can run even if the R2 write is skipped/fails.)
      const sha256 = sha256Hex(att.bytes);

      // Pre-insert dedupe: has THIS reply already captured an attachment with these
      // exact bytes? A redelivery hits this → skip (no duplicate row). Runs inside
      // withOrg so the tenant-scoped read carries the GUC (C-1).
      const existing = await withOrg(orgId, (tx) =>
        tx.document.findFirst({
          where: { orgId, brokerReplyId, sha256 },
          select: { id: true },
        })
      );
      if (existing) continue;

      // R2 write OUTSIDE the tx (network op, best-effort — null on outage/off).
      const uploaded = await uploadDocumentBytes(att.bytes, {
        orgId,
        filename: att.filename ?? undefined,
        contentType: att.contentType,
      });
      if (!uploaded) continue; // storage off / write failed → no Document row (parity with upload route)

      await withOrg(orgId, (tx) =>
        createDocumentRow(tx, {
          orgId,
          key: uploaded.key,
          sha256: uploaded.sha256,
          source: "email",
          mime: att.contentType,
          sizeBytes: uploaded.sizeBytes,
          filename: att.filename,
          loadId: null, // email attachments aren't load-linked in D2
          brokerReplyId,
          uploadedById: null, // inbound webhook has no web user
          // NOT parsed in D2 — no parsedData / parsedGrossCents (leave NULL).
        })
      );
      created += 1;
    } catch (e) {
      // One bad attachment never stops the rest, and NEVER propagates (would 500
      // the webhook post-commit). Capture + continue.
      captureError(e, {
        scope: "ar-agent.inbound.attachments",
        extra: { orgId, brokerReplyId },
      });
    }
  }
  return created;
}

/** Human-readable label for a classified reply kind, for the operator ping only
 *  (never shown to the broker). Falls back to the raw string for a future kind
 *  reply-parse might add that this module doesn't know about yet. */
const PARSED_KIND_LABEL: Record<string, string> = {
  promise: "promise to pay",
  "claims-paid": "claims already paid",
  dispute: "dispute",
};

/**
 * Top-level handler: parse → ingest. Signature verification happens in the route
 * BEFORE this is called.
 *
 * Fault discipline (deliberate — adjudicated): HANDLED outcomes return normally
 * (stored / replay / a legitimate no-attribution or unparseable drop). A GENUINE
 * fault (DB outage, unexpected throw) is captured to Sentry and RE-THROWN so the
 * route can 500 and Resend RETRIES the delivery — a broker reply is unrecoverable
 * input (the sender never re-sends), so the webhook retry is the only re-delivery
 * mechanism, and the ingest is idempotent (unique orgId+providerMessageId claim)
 * + atomic (reply + proposal in one tx), which makes a retry provably safe.
 * Never mislabel a fault as a drop: a swallowed fault here would silently lose
 * the reply forever AND misreport its reason as "no_org".
 *
 * R4: after a "stored" outcome (i.e. AFTER the ingest tx has committed — never
 * inside it, same discipline as notifyDriverAssigned), fire a best-effort
 * Telegram ping to the operator. notifyOperator() never throws (unconfigured/
 * network/blocked-bot all degrade silently + captureError) — this can NEVER
 * turn a successful ingest into a 500, and a "replay"/"dropped" outcome never
 * pings (nothing NEW happened, so nothing to tell the operator).
 */
export async function handleInboundReply(rawBody: string): Promise<IngestResult> {
  const email = parseResendInbound(rawBody);
  if (!email) return { kind: "dropped", reason: "unparseable" };
  let result: IngestResult;
  try {
    result = await ingestInboundReply(email);
  } catch (e) {
    captureError(e, {
      scope: "ar-agent.inbound.ingest",
      extra: { providerMessageId: email.providerMessageId, from: email.from },
    });
    throw e; // → route 500 → Resend retries; the idempotent ingest absorbs the replay
  }

  if (result.kind === "stored") {
    // D2: persist any inbound attachments as Document rows AFTER the ingest tx has
    // committed (best-effort supplementary evidence). persistReplyAttachments never
    // throws — a storage/DB hiccup here must not turn a stored reply into a 500 (a
    // 500 → Resend retries → the idempotent reply ingest replays; the attachment
    // dedupe on (orgId, brokerReplyId, sha256) makes that replay safe too). We
    // await it (before the fire-and-forget ping) so the webhook response only
    // returns once the evidence is durably captured or cleanly skipped.
    try {
      await persistReplyAttachments(result.orgId, result.brokerReplyId, email.attachments);
    } catch (e) {
      // Defense-in-depth: the function is already total, but never let attachment
      // handling escape and 500 the webhook post-commit.
      captureError(e, {
        scope: "ar-agent.inbound.attachments.handle",
        extra: { providerMessageId: email.providerMessageId },
      });
    }

    const who = result.brokerName ?? result.fromEmail;
    const kindLabel = result.parsedKind ? PARSED_KIND_LABEL[result.parsedKind] ?? result.parsedKind : null;
    const subjectLine = result.subject ? esc(result.subject) : "(no subject)";
    const text =
      `📨 <b>Broker reply</b> — ${esc(who)}: ${subjectLine}` + (kindLabel ? `\n<i>${esc(kindLabel)}</i>` : "");
    // Fire-and-forget: never await-block the webhook response on a Telegram
    // round trip, and notifyOperator's own contract never throws regardless.
    void notifyOperator(text);
  }

  return result;
}
