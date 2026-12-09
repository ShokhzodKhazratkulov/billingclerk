/**
 * THE SERVER-SIDE HANDLER REGISTRY — one entry per catalog action, resolved by
 * `actionKey`, built and validated at module load.
 *
 * THE PARITY LAW (DEFECT_LOG C-8's structural half). The catalog is CLIENT-SAFE
 * and the handlers are SERVER-ONLY, which means the two halves live in different
 * bundles and can drift silently:
 *  - a catalog entry with no handler draws a button that 500s on click;
 *  - a handler with no catalog entry is an unreachable effect whose blast radius
 *    (`mutates`, `mutatesMoney`, `invalidates`) nobody declared;
 *  - a handler whose `effectClass` disagrees with its catalog entry would be
 *    dispatched down the WRONG LANE — a local money effect sent through the
 *    remote sandwich commits outside the receipt's transaction, which is the one
 *    thing the two-lane split exists to prevent.
 * All three throw here, at import, so `next build`, `vitest` and the route all
 * fail together rather than at the first click.
 *
 * WHY THE REGISTRY VALUE TYPE ERASES THE ARGS TYPE. A registry is a
 * heterogeneous map: `item.snooze` takes `{reason, hours}`, `item.dismiss` takes
 * `{reason, days}`. TypeScript cannot express "the value's arg type is whatever
 * `catalog[key].input` infers" without existential types, so `register()` takes
 * a fully-typed handler and returns the erased shape — ONE cast, at the single
 * place where the link is actually guaranteed: the executor parses args with
 * `findInboxAction(actionId).input`, i.e. with the very schema whose inferred
 * type the handler was written against. No `any` is introduced (DEFECT_LOG's
 * "no new `any`" rule), and the erasure is confined to this file.
 */
import "server-only";

import { INBOX_ACTION_IDS, findInboxAction } from "../catalog";
import { INBOX_RESERVED_RESULT_KEYS } from "../../action-result";
import type { InboxHandler } from "../handler-contract";
import { dismissHandler, snoozeHandler, undismissHandler } from "./item-suppression";
import { acknowledgeAlarmHandler } from "./pipeline-ack";
import { bookPaymentHandler } from "./recon-book";
import { bookOverPayHandler, bookShortPayHandler } from "./recon-book-exception";
import { linkPayerAndRematchHandler } from "./recon-link-payer";
import { classifyNotBillingHandler } from "./recon-not-billing";
import { retryParseHandler, retryParseSenderHandler } from "./recon-retry-parse";
import { acceptParsedValueHandler } from "./verify-accept";
import { sendDunningHandler } from "./ar-dunning";
import { markDisputedHandler } from "./ar-dispute";

/** The erased registry shape. `unknown` args: the executor supplies args that
 *  were parsed by the action's own schema. */
export type RegisteredInboxHandler = InboxHandler<unknown>;

function register<A>(handler: InboxHandler<A>): RegisteredInboxHandler {
  return handler as unknown as RegisteredInboxHandler;
}

const HANDLERS: readonly RegisteredInboxHandler[] = [
  register(snoozeHandler),
  register(dismissHandler),
  register(undismissHandler),
  register(acknowledgeAlarmHandler),
  // R7 — the closed-loop money catalog. Every one of these lands in a DOMAIN
  // table (`Financials`, `PaymentEvidence`, `CustomerPayerAlias`, `ArFollowUp`,
  // `DunningEvent`); none of them has `InboxCommand` as its only durable trace,
  // which is the check `catalog-laws.ts` enforces at load.
  register(bookPaymentHandler),
  register(bookShortPayHandler),
  register(bookOverPayHandler),
  register(linkPayerAndRematchHandler),
  register(classifyNotBillingHandler),
  register(retryParseHandler),
  register(retryParseSenderHandler),
  register(acceptParsedValueHandler),
  register(sendDunningHandler),
  register(markDisputedHandler),
];

export class InboxHandlerRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxHandlerRegistryError";
  }
}

function buildRegistry(
  handlers: readonly RegisteredInboxHandler[]
): ReadonlyMap<string, RegisteredInboxHandler> {
  const map = new Map<string, RegisteredInboxHandler>();
  for (const handler of handlers) {
    if (map.has(handler.actionId)) {
      throw new InboxHandlerRegistryError(`duplicate handler for ${handler.actionId}`);
    }
    const definition = findInboxAction(handler.actionId);
    if (definition === null) {
      throw new InboxHandlerRegistryError(
        `handler ${handler.actionId} has no catalog entry — an unreachable effect whose blast ` +
          `radius nobody declared`
      );
    }
    if (definition.effectClass !== handler.effectClass) {
      throw new InboxHandlerRegistryError(
        `${handler.actionId}: catalog declares effectClass "${definition.effectClass}" but the ` +
          `handler is "${handler.effectClass}" — it would be dispatched down the wrong lane`
      );
    }
    // The stored receipt's system fields are written LAST and would silently win
    // over a same-named summary key, so a reader could not tell the executor's
    // `effectRef` from the handler's. Refuse the collision where it is visible.
    const reserved = handler.summaryKeys.filter((k) => INBOX_RESERVED_RESULT_KEYS.includes(k));
    if (reserved.length > 0) {
      throw new InboxHandlerRegistryError(
        `${handler.actionId}: summaryKeys collide with reserved receipt fields (${reserved.join(", ")}) — ` +
          `the system fields are written last and would silently overwrite them`
      );
    }
    map.set(handler.actionId, handler);
  }
  for (const id of INBOX_ACTION_IDS) {
    if (!map.has(id)) {
      throw new InboxHandlerRegistryError(
        `catalog action ${id} has no registered handler — the UI would draw a button that 500s`
      );
    }
  }
  return map;
}

const BY_ID = buildRegistry(HANDLERS);

/** Every registered handler id — the server half of the C-8 parity test. */
export const INBOX_HANDLER_IDS: readonly string[] = [...BY_ID.keys()];

/** `null` for an unregistered action: the executor stores a `handler_missing`
 *  refusal receipt rather than throwing at the HTTP boundary. */
export function findInboxHandler(actionId: string): RegisteredInboxHandler | null {
  return BY_ID.get(actionId) ?? null;
}

export { buildRegistry as buildInboxHandlerRegistryForTest };
