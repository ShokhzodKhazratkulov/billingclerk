/**
 * Resend INBOUND email webhook — the Dunning Reply Agent's entry point (R1).
 *
 * Resend POSTs an `email.received` event here when a broker replies to a dunning
 * email (the reply-to address routes to Resend's inbound parsing). We:
 *   1. verify the Svix signature (the SERVER-SIDE gate — C-2: a display-only check
 *      would be trivially bypassable; this is the real authenticator),
 *   2. hand the raw body to inbound.ts, which parses, resolves the org, idempotently
 *      stores the reply, and files an AgentAction proposal.
 *
 * Response discipline — a DELIBERATE divergence from the telegram route's
 * always-200 (adjudicated): telegram swallows faults because Telegram retries for
 * days and a retry re-ingests a document (duplicate load); NEITHER applies here.
 * A broker reply is UNRECOVERABLE input — the sender never re-sends — so Resend's
 * bounded webhook retry is the only re-delivery mechanism, and the ingest is
 * idempotent (unique orgId+providerMessageId claim) + atomic (reply + proposal in
 * one tx), making a retry provably safe. Therefore:
 *   - HANDLED paths (stored / replay / deliberate drop) → 200 (no retry needed);
 *   - a GENUINE fault (DB outage, unexpected throw) → 500 so Resend RETRIES;
 *   - bad/missing signature → 401; unset secret → 503 (fail closed).
 * Every fault is captured to Sentry via captureError.
 *
 * Thin route: verify → delegate to inbound.ts → map result to a status. No business
 * logic here (it lives in src/lib/ar-agent/inbound.ts).
 */
import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { verifySvixSignature, handleInboundReply } from "@/lib/ar-agent/inbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  const secret = process.env.RESEND_INBOUND_SECRET;
  if (!secret) {
    // Fail closed, loud — mirror the telegram route's unconfigured refusal.
    console.error("RESEND_INBOUND_SECRET unset — refusing inbound webhook.");
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  // The signature is over the EXACT raw body bytes — read it as text ONCE, before
  // any JSON parse, and verify against that same string.
  const rawBody = await request.text();
  const verify = verifySvixSignature(
    secret,
    {
      id: request.headers.get("svix-id"),
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
    },
    rawBody
  );
  if (!verify.ok) {
    if (verify.reason === "unconfigured") {
      return NextResponse.json({ error: "Not configured" }, { status: 503 });
    }
    // Missing headers / stale timestamp / bad signature → 401 (unauthenticated).
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await handleInboundReply(rawBody);
    // 200 on every HANDLED path (stored / replay / deliberate drop) — Resend must
    // not retry a reply we've already accepted or deliberately dropped.
    return NextResponse.json({ ok: true, result: result.kind }, { status: 200 });
  } catch (e) {
    // A GENUINE fault (e.g. a DB outage): capture + 500 so Resend RETRIES the
    // delivery. Deliberate divergence from telegram/route.ts's swallow-and-200
    // (see header): a broker reply is unrecoverable input, Resend's retries are
    // bounded, and the idempotent+atomic ingest makes re-delivery provably safe —
    // a swallowed fault would silently lose the reply forever.
    captureError(e, { scope: "webhooks.resend-inbound" });
    return NextResponse.json({ ok: false, result: "error" }, { status: 500 });
  }
}
