/**
 * `allowedActions` — WHICH BUTTONS THIS CARD GETS, DECIDED ON THE SERVER.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS IS NOT A COMPONENT CONCERN (DEFECT_LOG C-2, the top offender)
 * ────────────────────────────────────────────────────────────────────────────
 * The card renderer could compute this: the catalog is client-safe, and the
 * item's `kind`, `state` and the user's role are all on the wire. It must not.
 * A client that decides which actions exist decides it from a role string the
 * request handed it, from a state that may be seconds stale, and from no
 * knowledge whatsoever of whether the underlying invoice is still open. Every
 * one of those is a way to draw a button that books money the server would
 * refuse — and the operator learns the difference by clicking it.
 *
 * So the list is computed HERE, from four facts, in this order:
 *   1. `appliesToKinds` — does this action even belong on this card class?
 *   2. `fromStates`     — is the item in a state the action may be claimed from?
 *   3. the LIVE MEMBERSHIP ROW — the role and status read from the database in
 *      this request, NOT the role the session object was minted with. A revoked
 *      admin stops seeing money buttons on their next page load.
 *   4. a PRECONDITION DRY-RUN — the handler's own live re-derive, run read-only,
 *      so a card whose invoice was paid in another tab stops offering to book it.
 *
 * AND IT IS STILL NOT THE GATE. The executor re-reads the membership under `FOR
 * UPDATE` inside the effect transaction, re-runs the CAS, and re-runs the same
 * `preconditions()` against live rows before any effect. This module exists to
 * stop drawing dead controls, not to authorize anything. That distinction is
 * why a drawn button is safe here at all: BOTH sides read one declaration, and
 * the server's copy is the one in the `UPDATE … WHERE`.
 *
 * SERVER-ONLY (C-8): it imports the handler registry.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { INBOX_ACTIONS, inboxActionAppliesToKind, type InboxActionDefinition } from "./actions/catalog";
import { findInboxHandler } from "./actions/handlers";
import { INBOX_ITEM_SELECT, type InboxItemRow } from "./command-rows";
import { INBOX_ITEM_KINDS } from "./contract";
import { INBOX_LIST_MAX_PAGE_SIZE } from "./list-types";

/**
 * The MOST domain-subject actions any single card class can attract, DERIVED
 * from the catalog at module load.
 *
 * Derived rather than counted by hand for the usual reason: a hardcoded number
 * rots the moment a tenth action is registered, and it rots in the direction
 * that silently drops buttons off the end of a page.
 */
export const MAX_DRY_RUNS_PER_ITEM: number = Math.max(
  0,
  ...INBOX_ITEM_KINDS.map(
    (kind) =>
      INBOX_ACTIONS.filter((def) => inboxActionAppliesToKind(def, kind) && hasDomainSubject(def))
        .length
  )
);

/**
 * How many precondition dry-runs one page may spend.
 *
 * A dry-run is a real live re-derive — `recon.book_payment`'s re-runs the whole
 * three-signal matcher for its evidence row — so it is bounded rather than
 * unbounded.
 *
 * ⚠️ THE PREVIOUS FIXED 60 WAS A FALSE CLAIM, and the comment attached to it
 * said "at the default page size of 25 this budget does not bind" while the
 * arithmetic said otherwise (R7 panel finding): 25 cards each attracting 3
 * domain-subject candidates is 75 dry-runs, so the tail of a perfectly ordinary
 * page silently lost its buttons. A budget whose comment and whose arithmetic
 * disagree is worse than no budget, because it is trusted.
 *
 * So it is now DERIVED to cover the worst possible page: the largest page the
 * read path will return (`MAX_PAGE_SIZE`) times the most domain-subject actions
 * any one card class can attract. Exhaustion is therefore unreachable through
 * `listInboxItems`, and `allowed-actions.db.test.ts` asserts that arithmetic
 * rather than restating it in prose.
 *
 * IF IT IS EVER HIT ANYWAY (a caller passing more subjects than a page holds),
 * the remaining candidates are OMITTED and the exhaustion is REPORTED. Omission
 * fails CLOSED — the operator sees fewer buttons and opens the card, which is a
 * nuisance; the other direction draws a control the server will refuse, which
 * is the defect class this module exists to avoid.
 */
export const ALLOWED_ACTIONS_DRY_RUN_BUDGET: number =
  INBOX_LIST_MAX_PAGE_SIZE * Math.max(MAX_DRY_RUNS_PER_ITEM, 1);

/** The item facts this derivation needs. A subset of the list row, so the read
 *  path can pass what it already selected. */
export interface AllowedActionsSubject {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
}

/**
 * Does this action carry a DOMAIN subject whose liveness the card cannot see?
 *
 * DERIVED, never hand-listed. An action that writes only `InboxItem` has no
 * subject outside the spine, so its precondition is the base re-read the list
 * query already satisfied — spending a dry-run on it buys nothing. Anything that
 * names another table (`Financials`, `PaymentEvidence`, `ArFollowUp`, …) has a
 * world that can move underneath the card, and that is exactly what a dry-run
 * exists to check.
 *
 * A hardcoded list of "the expensive ones" would rot in the dangerous direction:
 * a future money action nobody added to it would be drawn unconditionally.
 */
function hasDomainSubject(def: InboxActionDefinition): boolean {
  return def.mutates.some((table) => table !== "InboxItem");
}

/** The candidate set for one card, before any database work. */
export function candidateInboxActions(
  subject: AllowedActionsSubject,
  role: string
): InboxActionDefinition[] {
  return INBOX_ACTIONS.filter(
    (def) =>
      inboxActionAppliesToKind(def, subject.kind) &&
      (def.fromStates as readonly string[]).includes(subject.state) &&
      (def.requiredRoles as readonly string[]).includes(role)
  );
}

/**
 * The LIVE membership, read in this request. Returns `null` when the actor has
 * no active membership in this tenant — in which case they get no buttons at
 * all, whatever their session says.
 */
async function liveRole(
  tx: Prisma.TransactionClient,
  orgId: string,
  userId: string
): Promise<string | null> {
  const membership = await tx.userOrganization.findFirst({
    where: { orgId, userId },
    select: { role: true, status: true },
  });
  if (membership === null || membership.status !== "active") return null;
  return membership.role;
}

/**
 * Compute `allowedActions` for a page of cards.
 *
 * Runs in its OWN transaction, deliberately not inside the list envelope's
 * `RepeatableRead` read. The envelope's job is a page and its totals from ONE
 * instant, under a 15s ceiling; folding N live re-derives into it would put the
 * money-ranked list's correctness at the mercy of the matcher's cost. A button
 * computed a few milliseconds after the row it belongs to is not a correctness
 * problem — the executor re-checks everything anyway.
 */
export async function deriveInboxAllowedActions(
  orgId: string,
  userId: string,
  subjects: readonly AllowedActionsSubject[]
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(subjects.map((s) => [s.id, []]));
  if (subjects.length === 0) return out;

  await withOrg(orgId, async (tx) => {
    const role = await liveRole(tx, orgId, userId);
    if (role === null) return;

    const rows = await tx.inboxItem.findMany({
      where: { orgId, id: { in: subjects.map((s) => s.id) } },
      select: INBOX_ITEM_SELECT,
    });
    const byId = new Map<string, InboxItemRow>(rows.map((row) => [row.id, row]));

    let budget = ALLOWED_ACTIONS_DRY_RUN_BUDGET;
    let starved = 0;
    for (const subject of subjects) {
      const row = byId.get(subject.id);
      if (row === undefined) continue;
      const allowed: string[] = [];
      for (const def of candidateInboxActions(subject, role)) {
        const handler = findInboxHandler(def.id);
        if (handler === null) continue;
        if (!hasDomainSubject(def)) {
          allowed.push(def.id);
          continue;
        }
        if (budget <= 0) {
          // FAIL CLOSED, and COUNT IT. Unreachable through `listInboxItems` now
          // that the budget is derived from the page ceiling — so reaching it
          // means a caller passed more subjects than a page holds, and the
          // operator is quietly missing buttons. Silence here is what made the
          // old fixed budget a lie nobody noticed.
          starved += 1;
          continue;
        }
        budget -= 1;
        if (await dryRunIsFresh(tx, orgId, row, def, handler.preconditions)) {
          allowed.push(def.id);
        }
      }
      out.set(subject.id, allowed);
    }

    if (starved > 0) {
      captureError(new Error("inbox allowedActions ran out of precondition dry-run budget"), {
        scope: "inbox.allowed_actions.budget_exhausted",
        extra: {
          orgId,
          subjects: subjects.length,
          budget: ALLOWED_ACTIONS_DRY_RUN_BUDGET,
          starved,
        },
      });
    }
  });

  return out;
}

/**
 * One read-only precondition dry-run.
 *
 * A THROW IS TREATED AS "NOT ALLOWED", not as a page failure. A handler's
 * precondition can legitimately throw on a corrupt row (a non-integer cents
 * value reaches `MoneyError`, by design), and a corrupt row is precisely the
 * card whose money button must not be drawn. It is reported, never silent.
 */
async function dryRunIsFresh(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow,
  def: InboxActionDefinition,
  preconditions: (
    tx: Prisma.TransactionClient,
    orgId: string,
    item: InboxItemRow,
    args: unknown
  ) => Promise<{ outcome: string }>
): Promise<boolean> {
  try {
    // Empty args: every precondition that reads an argument (only the payer link
    // does) treats an absent one as "use the card's own default", which is the
    // one-click path the button represents.
    const result = await preconditions(tx, orgId, item, {});
    return result.outcome === "fresh";
  } catch (e) {
    captureError(e, {
      scope: "inbox.allowed_actions.dry_run",
      extra: { orgId, itemId: item.id, actionId: def.id },
    });
    return false;
  }
}
