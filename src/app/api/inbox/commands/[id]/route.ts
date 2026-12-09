/**
 * GET /api/inbox/commands/:id — the poll target `inboxCommandPollRef()` names.
 *
 * WHY IT EXISTS. Every `202 processing` receipt hands the client a `pollRef`, and
 * a poll reference that 404s is worse than no reference at all: it turns the one
 * honest "I don't know yet, ask again" answer into an apparent client bug, in
 * exactly the window — a remote send in flight, or a local effect committed and
 * awaiting its observation — where the caller most needs a truthful status. This
 * route is that answer.
 *
 * READ-ONLY, and deliberately narrow. It re-renders the STORED command row
 * through the same `replayInboxResult` the executor uses, so a poll and a replay
 * cannot disagree about what a row means. It executes nothing, dispatches
 * nothing, and reconciles nothing.
 *
 * TENANCY. The lookup is `withOrg`-scoped and `orgId`-predicated, so a command
 * id belonging to another tenant is indistinguishable from a missing one (404) —
 * the same rule the item detail route follows.
 *
 * IDENTITY CHECK. The replay is asked for the row's OWN `payloadHash`/`itemId`,
 * not the caller's: this is "tell me what this command became", not an
 * idempotency-key lookup, so a mismatch would be meaningless here. What the
 * caller is NOT allowed to do — decide anything, or address another tenant's
 * row — is enforced above by `requireRole` + the org scope.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { findInboxCommandById, loadInboxItem } from "@/lib/inbox/command-rows";
import { replayInboxResult } from "@/lib/inbox/action-replay";
import { httpStatusForInboxAction } from "@/lib/inbox/action-result";
import { INBOX_ACTION_ROLES } from "@/lib/inbox/actions/catalog";
import type { InboxItemState } from "@/lib/inbox/contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const org = await requireRole([...INBOX_ACTION_ROLES]);
  if (org instanceof NextResponse) return org;

  const commandId = (await params).id;
  if (typeof commandId !== "string" || commandId.length === 0 || commandId.length > 100) {
    return NextResponse.json({ error: "Invalid command id" }, { status: 400 });
  }

  try {
    const found = await withOrg(org.orgId, async (tx) => {
      const command = await findInboxCommandById(tx, org.orgId, commandId);
      if (command === null) return null;
      const item = await loadInboxItem(tx, org.orgId, command.itemId);
      return { command, itemState: (item?.state ?? null) as InboxItemState | null };
    });
    if (found === null) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const result = replayInboxResult(
      found.command,
      { payloadHash: found.command.payloadHash, itemId: found.command.itemId },
      found.itemState
    );
    // The SAME status mapping the action route uses: a poll that reported 200
    // for a still-`Processing` command would read as "done" to every client that
    // switches on the status code.
    return NextResponse.json(result, { status: httpStatusForInboxAction(result) });
  } catch (error) {
    captureError(error, { scope: "api.inbox.command.GET", extra: { orgId: org.orgId, commandId } });
    return NextResponse.json({ error: "Failed to load the command" }, { status: 500 });
  }
}
