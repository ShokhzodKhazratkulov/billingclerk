/**
 * GET /api/inbox/items — one page of the money-ranked inbox plus its envelope.
 *
 * THIN BY CONSTRUCTION: gate → parse → one read-service call → JSON. The sort,
 * the keyset traversal, the `asOf` snapshot and the envelope's totals all live
 * in `src/lib/inbox/read.ts`, because they are the parts that can be wrong in
 * ways a route test would not notice.
 *
 * READ-ONLY, AND THIS FILE IS THE PROOF (C-2): there is no `POST`, no `PATCH`
 * and no action endpoint anywhere under `/api/inbox` in this release. The
 * surface renders no buttons because there is nothing on the server to accept
 * one — a drawn-but-unenforced affordance is impossible when the handler does
 * not exist.
 *
 * WHO MAY READ: `INBOX_VIEW_ROLES` — the SAME constant the sidebar's
 * `NAV_ROUTE_GRANTS` entry and `/app/inbox/page.tsx` gate on, so the link, the
 * page and the data can never disagree about who is allowed in. NO feature flag
 * and NO org allowlist: the plan ships this surface unflagged (R2b/R4), and the
 * table it reads is empty until the R11 flip, so a flag would gate an empty list
 * behind a switch nobody could verify.
 */
import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { inboxViewRoles } from "@/lib/inbox/access";
import { InboxCursorRejectedError, listInboxItems } from "@/lib/inbox/read";
import { inboxListQuerySchema } from "@/lib/inbox/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireRole(inboxViewRoles());
  if (org instanceof NextResponse) return org;

  const params = new URL(request.url).searchParams;
  const query = parseOr400(
    inboxListQuerySchema,
    // `?kind=` (present but empty) must read as ABSENT, not as an empty string
    // that then fails `min(1)` — the browser emits that shape whenever a filter
    // is cleared without removing the key.
    Object.fromEntries([...params.entries()].filter(([, value]) => value !== ""))
  );
  if (query instanceof NextResponse) return query;

  try {
    const envelope = await listInboxItems({
      orgId: org.orgId,
      now: new Date(),
      // WHO is looking, for `allowedActions`. Taken from the RESOLVED session,
      // never from a query parameter — and the derivation re-reads this user's
      // live membership row rather than trusting the role the session carries.
      actor: org,
      limit: query.limit,
      cursor: query.cursor ?? null,
      filters: {
        view: query.view,
        ...(query.kind !== undefined ? { kind: query.kind } : {}),
        ...(query.sourceAgent !== undefined ? { sourceAgent: query.sourceAgent } : {}),
        ...(query.q !== undefined ? { q: query.q } : {}),
      },
    });
    return NextResponse.json(envelope);
  } catch (error) {
    if (error instanceof InboxCursorRejectedError) {
      // The status is carried through so a client can tell "start a fresh
      // traversal" apart from "your link was edited".
      return NextResponse.json(
        { error: "Invalid cursor", cursorStatus: error.status },
        { status: 400 }
      );
    }
    captureError(error, { scope: "api.inbox.items.GET" });
    return NextResponse.json({ error: "Failed to load the inbox" }, { status: 500 });
  }
}
