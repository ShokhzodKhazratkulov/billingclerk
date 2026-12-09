import "server-only";

import { NextResponse } from "next/server";
import type { OperationsInboxSendFailureReason } from "./send";

/**
 * The ONE refusal→HTTP mapping for an operations-message send.
 *
 * It lived inline in `src/app/api/mobile/v1/operations/inbox/route.ts` while
 * the native app was the only transport. The web transport refuses for the
 * SAME reasons, and a second hand-maintained copy of a status-code table is
 * exactly how two surfaces start disagreeing about what "409" means (C-73).
 * Both routes now call this; every status code and message for a reason the
 * native route can produce is unchanged from that inline version.
 *
 * `conversation_not_found` is reachable only from the web addressing mode. It
 * maps to 404, the same information-free answer a foreign conversation id gets
 * (C-6) — the client cannot tell "no such thread" from "not your thread".
 *
 * The parameter is the WIDER union on purpose: the native route passes its
 * narrower one and is unaffected, and the switch stays exhaustive, so adding a
 * refusal reason anywhere fails `tsc` here instead of silently returning
 * `undefined` where a Response was expected.
 */
export function operationsSendFailureResponse(result: {
  ok: false;
  reason: OperationsInboxSendFailureReason;
}): NextResponse {
  // `code` is the MACHINE half of every refusal, carried alongside the human
  // `error`. A client that wants its own copy for "that driver is no longer on
  // this load" has to switch on something; without a code its only option is
  // matching the English sentence, so today's surfaces show the raw developer
  // string to a dispatcher. Added to EVERY reason, never a subset — a code that
  // is present for some refusals is a client branch that silently falls through
  // for the rest.
  //
  // ADDITIVE for the native transport, which shares this module: measured in
  // `apps/mobile/src/lib/api.ts`, both error paths read only
  // `'error' in raw && typeof raw.error === 'string'` and keep the parsed body
  // as an opaque field — no schema parse, no unknown-key rejection. The mobile
  // app is not modified by this change.
  const code = result.reason;
  switch (result.reason) {
    case "forbidden":
      return NextResponse.json({ error: "Forbidden", code }, { status: 403 });
    case "target_required":
      return NextResponse.json(
        { error: "Select an assigned driver or load.", code },
        { status: 409 }
      );
    case "driver_not_found":
      return NextResponse.json(
        { error: "The active driver could not be found.", code },
        { status: 404 }
      );
    case "load_not_found":
      return NextResponse.json({ error: "Load not found", code }, { status: 404 });
    case "conversation_not_found":
      return NextResponse.json(
        { error: "Conversation not found", code },
        { status: 404 }
      );
    case "assignment_conflict":
      return NextResponse.json(
        { error: "That driver is not assigned to this load.", code },
        { status: 409 }
      );
    case "idempotency_collision":
      return NextResponse.json(
        { error: "This request ID was already used for another message.", code },
        { status: 409 }
      );
  }
}
