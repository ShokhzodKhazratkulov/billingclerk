/**
 * THE TYPED ACTION REGISTRY — the one place an Agent Inbox action is declared.
 *
 * > **LangGraph's checkpointer is NOT exactly-once — no idempotency key, no CAS
 * > against domain state, no honest Unknown terminal; this ledger is never
 * > redundant.**
 *
 * That sentence (docs/INBOX_CONTRACT.md §0) is why every entry below names the
 * DOMAIN TABLES its effect lands in. A checkpoint records what a graph was
 * thinking; it does not record what happened to the money. The contract's
 * load-bearing corollary is that money is never in the spine, and the way a
 * reviewer CHECKS that before the cutover is `mutates`: "Before the flip release
 * lands, a reviewer must be able to name, for EVERY registered action, the
 * domain table its effect lands in. Any action whose only durable trace is
 * `InboxCommand` blocks the cutover." ./catalog-laws.ts enforces exactly that,
 * at module load, so the check cannot be skipped by forgetting to run it.
 *
 * ZERO SERVER IMPORTS BY LAW (DEFECT_LOG C-8). This module is imported by
 * `"use client"` code — `src/lib/hooks/use-inbox-actions.ts` reads `invalidates`
 * off these entries to build its C-4 invalidation table, and R7's buttons read
 * `label` / `requiredRoles` / `reasonField` / `defaultArgs` to draw themselves.
 * A single transitive import of `db` / `with-org` / `qbo` / `pg` here breaks
 * `npm run build` with "Can't resolve 'dns'/'fs'" while `tsc` and `vitest` stay
 * green. Nothing here may import anything but `zod`, this package's own pure
 * contract modules, and types.
 *
 * WHAT LIVES HERE AND WHAT DOES NOT. This file declares WHAT an action is
 * (identity, shape, authority, blast radius). It never declares HOW one runs:
 * the handlers are server-only and live in ./handlers/*, keyed by the ids below,
 * and `./handlers/index.ts` asserts the two keysets are equal — a catalog entry
 * with no handler would draw a button that 500s, and a handler with no catalog
 * entry is an unreachable effect nobody declared the blast radius of. The arg
 * SCHEMAS live in ./catalog-schemas.ts and the LAWS in ./catalog-laws.ts (both
 * split off at the LOC ceiling; both re-exported here, so no importer changed).
 */
import type { z } from "zod";
import type { InboxEffectLocality, InboxItemKind, InboxItemState } from "../contract";
import { INBOX_KIND_WILDCARD } from "../contract";
import type { Role } from "@/lib/role-types";
import {
  INBOX_ENTITY_INVALIDATIONS,
  INBOX_INVALIDATION_TARGETS,
  INBOX_LIST_INVALIDATION,
  InboxCatalogError,
  assertCatalogLaws,
  type InboxInvalidationTarget,
} from "./catalog-laws";
import {
  PIPELINE_ACK_WINDOW_HOURS,
  acceptParsedValueArgsSchema,
  acknowledgeAlarmArgsSchema,
  dismissArgsSchema,
  markDisputedArgsSchema,
  sendDunningArgsSchema,
  snoozeArgsSchema,
  undismissArgsSchema,
} from "./catalog-schemas";
import { RECON_ACTION_DEFINITIONS } from "./catalog-recon";

export {
  INBOX_ENTITY_INVALIDATIONS,
  INBOX_INVALIDATION_TARGETS,
  INBOX_LIST_INVALIDATION,
  InboxCatalogError,
  assertCatalogLaws,
};
export type { InboxInvalidationTarget };
export * from "./catalog-schemas";

// ---------------------------------------------------------------------------
// The definition
// ---------------------------------------------------------------------------

/** Where the effect commits. Mirrors `InboxCommand.effectLocality`, which is
 *  recorded on the ROW so a later catalog edit cannot retroactively re-describe
 *  how a past decision committed (contract §5). */
export type InboxEffectClass = InboxEffectLocality;

/** The card classes an action may be offered on — a closed list, or the
 *  wildcard for the two verbs (snooze/dismiss) that apply to every card. */
export type InboxAppliesToKinds = readonly InboxItemKind[] | typeof INBOX_KIND_WILDCARD;

/** A scalar the client may pre-fill into an action's args. Deliberately narrow:
 *  a money value is never one of these (see ./catalog-schemas.ts's header). */
export type InboxDefaultArg = string | number | boolean;

/**
 * A structured input a connector may need beyond the catalog's one free-text
 * reason and static defaults. Kept beside the action declaration so MCP clients
 * never infer an opaque `args` shape from prose. `itemFallback` names the one
 * already-validated InboxItem field the handler may use when the caller omits
 * this input; the MCP read path uses the same declaration to say whether the
 * field is required for this particular item.
 */
export interface InboxConnectorInputField {
  readonly name: string;
  readonly type: "string";
  readonly required: boolean;
  readonly maxLength: number;
  readonly selection: "suggested_customer";
  readonly description: string;
  readonly itemFallback: "customerId" | null;
}

export interface InboxActionDefinition {
  /** `family.verb`, stable forever: it is stored on `InboxCommand.actionKey`
   *  and read back by the reconciler to find the handler for a crashed row. */
  readonly id: string;
  /**
   * Bumped when the action's MEANING changes. It is part of the client's
   * idempotency key, so a version bump gives the same click a new key rather
   * than replaying a receipt written under the old semantics.
   */
  readonly version: number;
  readonly label: string;
  /** One sentence the button's confirm surface shows. Written for the operator,
   *  not the reviewer: it must say what will HAPPEN, in money terms. */
  readonly description: string;
  /** The args schema. Parsed at the ROUTE and again by the handler — the route
   *  parse is the 400, the handler parse is the type. */
  readonly input: z.ZodTypeAny;
  /**
   * The ONE free-text argument an operator must supply, or `null`. Read by the
   * client to decide whether a button opens a reason dialog. It is a HINT for
   * drawing, never a gate: the schema above is what refuses a missing reason,
   * server-side, inside the executor (C-2).
   */
  readonly reasonField: string | null;
  /** Presentation copy for the reason box. Null exactly when `reasonField` is
   *  null, so a generic invoice-centric sentence never appears on a snooze,
   *  pipeline acknowledgement or non-Billing classification. */
  readonly reasonPrompt: string | null;
  /** Client courtesy only; the zod schema remains the server-side gate. Kept in
   *  the catalog so the drawn affordance cannot disagree with its schema. */
  readonly reasonMinLength: number | null;
  /** Scalars the client merges under the operator's input when it builds args
   *  (a snooze's `hours`, a dismissal's `days`). Never money. */
  readonly defaultArgs: Readonly<Record<string, InboxDefaultArg>>;
  /** Structured connector inputs not represented by `reasonField` or
   * `defaultArgs`. Omitted for actions whose complete input contract is already
   * described by those two fields. */
  readonly connectorInputFields?: readonly InboxConnectorInputField[];
  /** Route-enforced (C-2). NOT the authorization decision: the executor
   *  re-reads the LIVE membership row under `FOR UPDATE` inside the effect
   *  transaction and re-checks against this same list, so a role revoked
   *  between the route gate and the effect still denies. */
  readonly requiredRoles: readonly Role[];
  readonly effectClass: InboxEffectClass;
  /** Does this action move money? Drives the loader's remote-money refusal and
   *  the R7 typed-dollar confirmation. */
  readonly mutatesMoney: boolean;
  /**
   * The DOMAIN TABLES the effect lands in — contract §0's cutover check, in
   * data. `"InboxCommand"` is never an acceptable answer (a receipt is not an
   * effect), and a money action must name a table outside the spine.
   */
  readonly mutates: readonly string[];
  /**
   * The card CLASSES this action may be offered on. Server-side input to
   * `allowed-actions.ts`, and the totality test's subject: a kind that no
   * specific action names is a fake-actionable card and fails the build.
   */
  readonly appliesToKinds: InboxAppliesToKinds;
  /** May this action be a member of a BULK batch? False for everything whose
   *  correct execution depends on per-card judgement (a write-off reason, a
   *  payer choice) — a batch cannot supply that once for fifty cards. */
  readonly bulkEligible: boolean;
  /** Can the effect be undone by a later action in this system? Purely
   *  descriptive; the loader uses `compensatingActionId` for its refusals. */
  readonly reversible: boolean;
  /** The action that compensates this one. REQUIRED for remote money (see
   *  `assertCatalogLaws`); otherwise `null`. */
  readonly compensatingActionId: string | null;
  /** C-4: what the client must invalidate after this action settles. */
  readonly invalidates: readonly InboxInvalidationTarget[];
  /**
   * The item states this action may be executed FROM. Enforced server-side as
   * the `state IN (...)` half of the executor's CAS — the client uses the same
   * list to decide whether to draw the button, which is exactly the C-2 shape
   * that is only safe because BOTH sides read this one declaration and the
   * server's copy is the one in the `UPDATE ... WHERE`.
   */
  readonly fromStates: readonly InboxItemState[];
}

/** The states a decidable card can be acted on from. `Suppressed` is excluded:
 *  a snoozed card is out of sight, and acting on it would be acting on work the
 *  operator deliberately deferred. Un-snooze first. */
const DECIDABLE: readonly InboxItemState[] = ["Open", "Escalated", "Blocked"];

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

/**
 * R6 shipped the four NON-MONEY actions. R7 adds the CLOSED-LOOP MONEY catalog:
 * three recon bookings, the payer link, the two re-parse verbs, the verify
 * accept, and the AR pair — the dunning send being the ONLY remote action in the
 * system, and deliberately `mutatesMoney: false` because what it writes is send
 * history (`DunningEvent`), not a dollar in `Financials`.
 */
const DEFINITIONS: readonly InboxActionDefinition[] = [
  // -------------------------------------------------------------------------
  // item.* — the suppression family (R6)
  // -------------------------------------------------------------------------
  {
    id: "item.snooze",
    version: 1,
    label: "Snooze",
    description: "Hide this card temporarily. It returns, keeping its age.",
    input: snoozeArgsSchema,
    reasonField: "reason",
    reasonPrompt: "Why should this card wait? This note stays with the decision.",
    reasonMinLength: 4,
    defaultArgs: { hours: 24 },
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    // The spine row IS the domain for a snooze: the decision is about the
    // QUEUE's memory, not about money. Contract §0 accepts exactly this — what
    // a spine rollback may lose is "which cards were decided", never a dollar.
    mutates: ["InboxItem"],
    appliesToKinds: INBOX_KIND_WILDCARD,
    bulkEligible: false,
    reversible: true,
    compensatingActionId: "item.undismiss",
    invalidates: ["inbox", "inbox:count", "inbox:detail"],
    // NOT `Suppressed`: re-snoozing an already-snoozed item would silently
    // extend a hide and reset nothing visible. Undismiss first.
    fromStates: DECIDABLE,
  },
  {
    id: "item.dismiss",
    version: 1,
    label: "Dismiss",
    description: "Set this card aside with a stated reason. It is never deleted.",
    input: dismissArgsSchema,
    reasonField: "reason",
    reasonPrompt: "Why are you setting this card aside? This note stays with the decision.",
    reasonMinLength: 4,
    defaultArgs: { days: 30 },
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["InboxItem"],
    appliesToKinds: INBOX_KIND_WILDCARD,
    bulkEligible: false,
    reversible: true,
    compensatingActionId: "item.undismiss",
    invalidates: ["inbox", "inbox:count", "inbox:detail"],
    fromStates: DECIDABLE,
  },
  {
    id: "item.undismiss",
    version: 1,
    label: "Bring back",
    description: "Return this card to the open queue.",
    input: undismissArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["InboxItem"],
    appliesToKinds: INBOX_KIND_WILDCARD,
    bulkEligible: false,
    reversible: true,
    compensatingActionId: "item.snooze",
    invalidates: ["inbox", "inbox:count", "inbox:detail"],
    fromStates: ["Suppressed"],
  },
  {
    id: "pipeline.acknowledge_alarm",
    version: 1,
    label: "Acknowledge alarm",
    description: `Note what you checked. The alarm returns in ${PIPELINE_ACK_WINDOW_HOURS} hours if intake is still broken.`,
    input: acknowledgeAlarmArgsSchema,
    reasonField: "note",
    reasonPrompt: "What did you check? The alarm will return if the issue remains.",
    reasonMinLength: 4,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["InboxItem"],
    appliesToKinds: ["pipeline_alarm"],
    bulkEligible: false,
    reversible: true,
    compensatingActionId: "item.undismiss",
    invalidates: ["inbox", "inbox:count", "inbox:detail"],
    fromStates: DECIDABLE,
  },

  ...RECON_ACTION_DEFINITIONS,

  // -------------------------------------------------------------------------
  // verify.* — the parsed-value acceptance (R7, owner ruling D4)
  // -------------------------------------------------------------------------
  {
    id: "verify.accept_parsed_value",
    version: 1,
    label: "Accept the document's amount",
    description:
      "Write the rate confirmation's parsed gross onto the invoice, keeping driver pay " +
      "unchanged and re-deriving net through the settlement formula.",
    input: acceptParsedValueArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: true,
    mutates: ["Financials"],
    appliesToKinds: ["verify_gross_mismatch"],
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: ["inbox", "inbox:count", "inbox:detail", "loads"],
    fromStates: DECIDABLE,
  },

  // -------------------------------------------------------------------------
  // ar.* — the ONE remote action, and the ladder hold (R7)
  // -------------------------------------------------------------------------
  {
    id: "ar.send_dunning",
    version: 1,
    label: "Send drafted email",
    description:
      "Send the collections email for this broker's open invoices. This leaves the building " +
      "and cannot be recalled.",
    input: sendDunningArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    // THE ONLY REMOTE ACTION IN THE SYSTEM. You cannot put an irreversible SMTP
    // call inside a database transaction (contract §5.2), and that single fact
    // is the entire justification for the second lane.
    effectClass: "remote",
    // FALSE, and the distinction is load-bearing rather than pedantic: the
    // effect writes SEND HISTORY (`DunningEvent`), not a dollar in `Financials`.
    // Declaring it money would demand a compensating action for an email nobody
    // can un-send — and would imply the ledger changed when it did not.
    mutatesMoney: false,
    mutates: ["DunningEvent"],
    appliesToKinds: ["ar_dunning_draft"],
    // NEVER. A bulk send is the one batch whose partial failure reaches the
    // customer, and D7 forbids an auto-execute lane for proposals in v1.
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: ["inbox", "inbox:count", "inbox:detail", "ar-follow-ups"],
    fromStates: DECIDABLE,
  },
  {
    id: "ar.mark_disputed",
    version: 1,
    label: "Mark disputed",
    description:
      "Hold this broker's collections ladder while a human resolves the dispute. " +
      "Sends nothing and moves no money.",
    input: markDisputedArgsSchema,
    reasonField: "reason",
    reasonPrompt: "What did the broker dispute? This note pauses the collections sequence.",
    reasonMinLength: 8,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["ArFollowUp"],
    appliesToKinds: ["ar_dunning_draft", "ar_reply_triage"],
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: ["inbox", "inbox:count", "inbox:detail", "ar-follow-ups"],
    fromStates: DECIDABLE,
  },
];

assertCatalogLaws(DEFINITIONS);

const BY_ID: ReadonlyMap<string, InboxActionDefinition> = new Map(
  DEFINITIONS.map((d) => [d.id, d])
);

/** Every registered action, in declaration order. */
export const INBOX_ACTIONS: readonly InboxActionDefinition[] = DEFINITIONS;

/** Every registered action id. The C-8 parity test compares this to the
 *  server-only handler keyset. */
export const INBOX_ACTION_IDS: readonly string[] = DEFINITIONS.map((d) => d.id);

/** `null` for an unknown id — callers turn that into a typed refusal, never a
 *  throw at the HTTP boundary. */
export function findInboxAction(actionId: string): InboxActionDefinition | null {
  return BY_ID.get(actionId) ?? null;
}

/**
 * Does this action apply to a card of `kind`?
 *
 * ONE implementation, shared by the server's `allowed-actions.ts` and by the
 * client's button renderer — because two copies of "may this card have this
 * button?" is precisely the C-2 shape where the client's copy says yes and the
 * server's says no (or, far worse, the reverse). The SERVER's use of this
 * function is not the gate either: the executor's CAS and the handler's
 * preconditions are.
 */
export function inboxActionAppliesToKind(def: InboxActionDefinition, kind: string): boolean {
  if (def.appliesToKinds === INBOX_KIND_WILDCARD) return true;
  return (def.appliesToKinds as readonly string[]).includes(kind);
}

/**
 * THE ROUTE'S COARSE PRE-GATE: the union of every registered action's
 * `requiredRoles`, DERIVED rather than hand-listed.
 *
 * A hardcoded `["owner","admin"]` at the route is a comment that claims to be a
 * derivation — and it rots in the dangerous direction: a later action added for
 * `accountant` would be refused at the door by a list nobody thought to update,
 * and the failure would look like a permissions bug rather than a stale literal.
 * Deriving it means the route admits exactly the roles that can run SOMETHING
 * and no more.
 *
 * It is NOT the authorization decision. The real gate is the per-action check
 * against the membership row read under `FOR UPDATE` inside the effect
 * transaction (`executor-claim.ts`), which is what makes a role revoked between
 * the door and the effect still deny (DEFECT_LOG C-2).
 */
export const INBOX_ACTION_ROLES: readonly Role[] = [
  ...new Set(DEFINITIONS.flatMap((d) => d.requiredRoles)),
];

/**
 * The client's idempotency-key namespace: ONE key per (item, action, version),
 * minted once and reused by every retry, double-click and refresh of that same
 * intent (contract §2 — `@@unique([orgId, requestId])` is the idempotency key).
 *
 * It lives HERE, next to `version`, because the version is half of it: bumping
 * an action's semantics must give the same click a new key rather than replay a
 * receipt written under the old meaning.
 */
export function inboxIdempotencyScope(itemId: string, action: InboxActionDefinition): string {
  return `${itemId}:${action.id}:v${action.version}`;
}
