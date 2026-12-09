/**
 * THE REGISTRY'S LAWS — every rule a catalog entry must satisfy, applied at
 * module load so an offending entry fails `tsc`-clean code at import (including
 * in the route, the tests and `next build`).
 *
 * SPLIT FROM ./catalog.ts at the LOC ceiling when R7's nine actions landed. The
 * seam is the one the standards document asks for: ./catalog.ts DECLARES, this
 * module JUDGES. Keeping the judgements together is what makes them auditable at
 * a glance instead of interleaved with the data they govern.
 *
 * ZERO SERVER IMPORTS BY LAW (C-8): types and the pure contract module only.
 */
import type { InboxActionDefinition } from "./catalog";
import {
  INBOX_ITEM_KINDS,
  INBOX_KIND_WILDCARD,
  ITEM_STATES,
} from "../contract";

/** A catalog that violates a law does not load. */
export class InboxCatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxCatalogError";
  }
}

const ID_SHAPE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

// ---------------------------------------------------------------------------
// Query-key vocabulary (C-4)
// ---------------------------------------------------------------------------

/**
 * The SYMBOLIC react-query key roots an action's effect can invalidate.
 *
 * Symbols, not key arrays, because this module may not import the hook module
 * (the hook is `"use client"` and imports the catalog, not the other way round).
 * `src/lib/hooks/use-inbox-actions.ts` owns the one mapping from these symbols
 * to real TanStack keys and a test asserts the mapping is TOTAL over this list —
 * so an action cannot declare an invalidation that silently resolves to nothing,
 * which is DEFECT_LOG C-4 wearing a declaration's clothes.
 *
 * It lives beside the LAWS that police it (rather than beside the definitions
 * that use it) so a value and the check that enforces it cannot drift apart.
 */
export const INBOX_INVALIDATION_TARGETS = [
  /** The inbox list itself — every filter combination. */
  "inbox",
  /** The nav badge count. A descendant of `inbox`, named separately because a
   *  badge that lags its page is the C-4 shape this repo keeps repeating. */
  "inbox:count",
  /** One item's detail panel. */
  "inbox:detail",
  // R11 REMOVED the `"agent-actions"` target. The legacy inbox that read those
  // rows is deleted, so the key resolved to a cache nothing populates — which is
  // the ORPHAN INVALIDATION half of DEFECT_LOG C-4, and exactly what the
  // totality test below exists to catch. Removed here, in `INVALIDATION_KEYS`,
  // and from `INBOX_ENTITY_INVALIDATIONS`, in one commit; no action declared it.
  /** AR follow-ups (dunning drafts). */
  "ar-follow-ups",
  /** Loads + their financials. */
  "loads",
  /** The recon evidence exception queue (R12). */
  "recon-evidence",
] as const;

export type InboxInvalidationTarget = (typeof INBOX_INVALIDATION_TARGETS)[number];

/** The list key EVERY action must invalidate: any action changes an item's
 *  state, and the list is what draws it. */
export const INBOX_LIST_INVALIDATION: InboxInvalidationTarget = "inbox";

/**
 * Keys that identify an ENTITY rather than the queue as a whole. Every action
 * must invalidate at least one, because an action that only refreshed the list
 * leaves the surface the operator is LOOKING AT (the open detail panel, the
 * load, the evidence row) rendering pre-effect data.
 */
export const INBOX_ENTITY_INVALIDATIONS: readonly InboxInvalidationTarget[] = [
  "inbox:detail",
  "ar-follow-ups",
  "loads",
  "recon-evidence",
];

/**
 * Every registry law, in one place, applied at load.
 *
 * THE HEADLINE LAW is contract §5's: **`mutatesMoney && effectClass ===
 * "remote"` is refused unless a compensating action is declared.** An
 * irreversible money effect across a boundary a transaction cannot cover is a
 * shape this repo has no safe pattern for — you cannot put an SMTP call inside
 * a transaction, and you cannot un-send it either. The compensating action is
 * the only thing that turns "we may have moved money and cannot tell" into a
 * recoverable state, so the registry demands it exist BEFORE such an action can
 * be registered rather than discovering the gap during an incident.
 *
 * THE R7 LAW is `appliesToKinds`: an action must name the card CLASSES it may be
 * offered on, from the closed `INBOX_ITEM_KINDS` vocabulary, or declare the
 * wildcard. Without it there is no server-side answer to "which buttons does
 * this card get?", and the answer would end up in the component — which is
 * DEFECT_LOG C-2 by construction: the client deciding what the server will
 * permit. It is also the input to `action-totality.test.ts`, which is what makes
 * a fake-actionable card class a build failure.
 */
export function assertCatalogLaws(definitions: readonly InboxActionDefinition[]): void {
  const ids = new Set<string>();
  for (const def of definitions) {
    if (!ID_SHAPE.test(def.id)) {
      throw new InboxCatalogError(
        `inbox action id ${JSON.stringify(def.id)} must be "family.verb" in lower snake case`
      );
    }
    if (ids.has(def.id)) {
      throw new InboxCatalogError(`duplicate inbox action id ${JSON.stringify(def.id)}`);
    }
    ids.add(def.id);

    if (!Number.isInteger(def.version) || def.version < 1) {
      throw new InboxCatalogError(`${def.id}: version must be an integer >= 1`);
    }
    if (def.requiredRoles.length === 0) {
      throw new InboxCatalogError(
        `${def.id}: requiredRoles is empty — an action nobody may run is not a gate, it is a bug`
      );
    }
    assertFromStates(def);
    assertAppliesToKinds(def);
    assertReasonPresentation(def);
    assertConnectorInputs(def);
    assertBlastRadius(def);
    assertInvalidations(def);
  }

  // Resolved LAST: a compensating action may be declared before it appears.
  for (const def of definitions) {
    if (def.compensatingActionId !== null && !ids.has(def.compensatingActionId)) {
      throw new InboxCatalogError(
        `${def.id}: compensating action ${JSON.stringify(def.compensatingActionId)} is not registered`
      );
    }
  }
}

function assertConnectorInputs(def: InboxActionDefinition): void {
  const names = new Set<string>();
  for (const field of def.connectorInputFields ?? []) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(field.name)) {
      throw new InboxCatalogError(
        `${def.id}: connector input ${JSON.stringify(field.name)} must be lower camel case`
      );
    }
    if (names.has(field.name)) {
      throw new InboxCatalogError(
        `${def.id}: duplicate connector input ${JSON.stringify(field.name)}`
      );
    }
    names.add(field.name);
    if (Object.hasOwn(def.defaultArgs, field.name)) {
      throw new InboxCatalogError(
        `${def.id}: connector input ${JSON.stringify(field.name)} duplicates a default arg`
      );
    }
    if (!Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 500) {
      throw new InboxCatalogError(
        `${def.id}: connector input ${JSON.stringify(field.name)} needs maxLength 1..500`
      );
    }
    if (field.description.trim().length === 0) {
      throw new InboxCatalogError(
        `${def.id}: connector input ${JSON.stringify(field.name)} needs a description`
      );
    }
  }
}

function assertReasonPresentation(def: InboxActionDefinition): void {
  if (def.reasonField === null) {
    if (def.reasonPrompt !== null || def.reasonMinLength !== null) {
      throw new InboxCatalogError(
        `${def.id}: reasonPrompt and reasonMinLength must be null when reasonField is null`
      );
    }
    return;
  }
  if (def.reasonPrompt === null || def.reasonPrompt.trim().length === 0) {
    throw new InboxCatalogError(`${def.id}: a reason-bearing action needs a reasonPrompt`);
  }
  if (
    def.reasonMinLength === null ||
    !Number.isInteger(def.reasonMinLength) ||
    def.reasonMinLength < 1
  ) {
    throw new InboxCatalogError(`${def.id}: a reason-bearing action needs reasonMinLength >= 1`);
  }
}

function assertFromStates(def: InboxActionDefinition): void {
  if (def.fromStates.length === 0) {
    throw new InboxCatalogError(`${def.id}: fromStates is empty`);
  }
  for (const state of def.fromStates) {
    if (!(ITEM_STATES as readonly string[]).includes(state)) {
      throw new InboxCatalogError(`${def.id}: unknown fromState ${JSON.stringify(state)}`);
    }
    // `Resolved` is TERMINAL and `Processing` is held by another command;
    // either would let the CAS claim an item that is not decidable.
    if (state === "Resolved" || state === "Processing") {
      throw new InboxCatalogError(
        `${def.id}: fromStates may not include ${JSON.stringify(state)} — it is not a decidable state`
      );
    }
  }
}

function assertAppliesToKinds(def: InboxActionDefinition): void {
  if (def.appliesToKinds === INBOX_KIND_WILDCARD) return;
  if (def.appliesToKinds.length === 0) {
    throw new InboxCatalogError(
      `${def.id}: appliesToKinds is empty — name the card classes this action may be offered on, ` +
        `or declare ${JSON.stringify(INBOX_KIND_WILDCARD)}`
    );
  }
  for (const kind of def.appliesToKinds) {
    if (!(INBOX_ITEM_KINDS as readonly string[]).includes(kind)) {
      throw new InboxCatalogError(
        `${def.id}: unknown item kind ${JSON.stringify(kind)} — it is not in INBOX_ITEM_KINDS ` +
          `(src/lib/inbox/contract.ts). A kind nothing produces would draw a button no card can carry.`
      );
    }
  }
}

/** Contract §0's cutover check, enforced instead of remembered. */
function assertBlastRadius(def: InboxActionDefinition): void {
  if (def.mutates.length === 0) {
    throw new InboxCatalogError(
      `${def.id}: mutates is empty — name the domain table the effect lands in`
    );
  }
  if (def.mutates.includes("InboxCommand")) {
    throw new InboxCatalogError(
      `${def.id}: "InboxCommand" is a RECEIPT, never an effect. An action whose durable trace ` +
        `is the command ledger blocks the cutover (docs/INBOX_CONTRACT.md §0).`
    );
  }
  if (def.mutatesMoney && def.mutates.every((t) => t === "InboxItem")) {
    throw new InboxCatalogError(
      `${def.id}: declares mutatesMoney but writes only the spine. Money is NOT in the spine ` +
        `(docs/INBOX_CONTRACT.md §0) — name the domain table (Financials, Load, DunningEvent).`
    );
  }

  // THE HEADLINE LAW.
  if (def.mutatesMoney && def.effectClass === "remote" && def.compensatingActionId === null) {
    throw new InboxCatalogError(
      `${def.id}: a remote money effect must declare a compensating action. An irreversible ` +
        `money effect outside a transaction is a shape this repository has no safe pattern for ` +
        `(docs/INBOX_CONTRACT.md §5).`
    );
  }
}

function assertInvalidations(def: InboxActionDefinition): void {
  for (const key of def.invalidates) {
    if (!(INBOX_INVALIDATION_TARGETS as readonly string[]).includes(key)) {
      throw new InboxCatalogError(`${def.id}: unknown invalidation target ${JSON.stringify(key)}`);
    }
  }
  if (!def.invalidates.includes(INBOX_LIST_INVALIDATION)) {
    throw new InboxCatalogError(
      `${def.id}: must invalidate ${JSON.stringify(INBOX_LIST_INVALIDATION)} (C-4)`
    );
  }
  if (!def.invalidates.some((k) => INBOX_ENTITY_INVALIDATIONS.includes(k))) {
    throw new InboxCatalogError(
      `${def.id}: must invalidate at least one entity key (${INBOX_ENTITY_INVALIDATIONS.join(", ")}) — ` +
        `refreshing the list alone leaves the surface the operator is looking at showing pre-effect data (C-4)`
    );
  }
}
