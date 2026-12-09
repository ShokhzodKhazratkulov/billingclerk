/**
 * `executeInboxAction` — the ONE entry point through which an inbox action runs.
 *
 * This module owns ONLY the pre-transaction work and the lane choice:
 *
 *   actor/org check → catalog + handler resolution → args parse → hashes
 *     → LOCAL lane  (./executor-local.ts)   effect + receipt + audit, one commit
 *     → REMOTE lane (./executor-remote.ts)  claim / stamp / send / verify / settle
 *
 * THE LANE IS CHOSEN FROM THE CATALOG AND RECORDED ON THE ROW
 * (`InboxCommand.effectLocality`), never re-inferred from the action key at read
 * time — a later catalog edit must not be able to retroactively re-describe how
 * a past decision committed (contract §5).
 *
 * WHAT REFUSES BEFORE A COMMAND EXISTS, and why that is right: an unknown
 * action, a missing handler, and args that fail the action's own schema are all
 * refusals of a request that has not yet BEEN a decision. Writing a command row
 * for them would burn the caller's `Idempotency-Key` on a malformed request —
 * the key would then replay that refusal forever, even after the client fixed
 * its payload. Everything from the advisory lock onward creates a durable
 * receipt.
 */
import "server-only";

import { captureError } from "@/lib/observe";
import type { InboxActionResult } from "./action-result";
import {
  computeInboxArgsHash,
  computeInboxPayloadHash,
  InboxActionInputError,
  resolveInboxAction,
  type ClaimContext,
  type InboxActionInput,
  type InboxExecutorHooks,
} from "./executor-claim";
import { executeLocalInboxAction } from "./executor-local";
import { executeRemoteInboxAction, INBOX_SEND_LEASE_MS } from "./executor-remote";
import type { InboxActionDefinition } from "./actions/catalog";
import type { RegisteredInboxHandler } from "./actions/handlers";

export type { InboxActionInput } from "./executor-claim";
export { InboxActionInputError } from "./executor-claim";

export interface InboxExecutorOptions {
  /** Registry seam. Defaults to the real catalog + handler registry; the crash
   *  matrix passes fake handlers (including a fake MONEY handler) to exercise
   *  lanes no shipped action uses yet. */
  readonly resolve?: typeof resolveInboxAction;
  /** The single interleaving seam — see `InboxExecutorHooks`. Nothing in
   *  production sets it; the route does not accept it. */
  readonly hooks?: InboxExecutorHooks;
}

export async function executeInboxAction(
  input: InboxActionInput,
  options: InboxExecutorOptions = {}
): Promise<InboxActionResult> {
  if (input.actor.orgId !== input.orgId) {
    // Unreachable from the route (both sides come from one resolved session) and
    // refused structurally anyway: an actor may never act outside the tenant its
    // own credential resolved to (DEFECT_LOG C-6).
    throw new InboxActionInputError(
      "actor_org_mismatch",
      "actor organization does not match the action organization"
    );
  }
  const hasMcpCredential =
    input.actor.clientId !== null &&
    input.actor.clientId.length > 0 &&
    input.actor.grantId !== null &&
    input.actor.grantId.length > 0;
  if (
    (input.actor.channel === "mcp" && !hasMcpCredential) ||
    (input.actor.channel !== "mcp" &&
      (input.actor.clientId !== null || input.actor.grantId !== null))
  ) {
    throw new InboxActionInputError(
      "actor_credential_mismatch",
      "inbox actor credential attribution does not match its channel"
    );
  }

  const resolve = options.resolve ?? resolveInboxAction;
  const resolved = resolve(input.actionId);
  if (!resolved.ok) {
    return refuse(
      resolved.code,
      resolved.code === "action_unknown"
        ? `no such inbox action ${JSON.stringify(input.actionId)}`
        : `inbox action ${JSON.stringify(input.actionId)} has no registered handler`
    );
  }
  const { definition, handler } = resolved;

  const parsed = definition.input.safeParse(input.args);
  if (!parsed.success) {
    return refuse(
      "invalid_args",
      `invalid arguments for ${definition.id}: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`
    );
  }

  const ctx = buildClaimContext(input, definition, handler, parsed.data, options.hooks ?? {});

  if (definition.effectClass === "local") return executeLocalInboxAction(ctx);
  return executeRemoteInboxAction(ctx);
}

function buildClaimContext(
  input: InboxActionInput,
  definition: InboxActionDefinition,
  handler: RegisteredInboxHandler,
  parsedArgs: unknown,
  hooks: InboxExecutorHooks
): ClaimContext {
  return {
    input,
    definition,
    handler,
    parsedArgs,
    hooks,
    // Hashed from the PARSED args, not the raw body: two requests that differ
    // only in a key order or a whitespace-trimmed reason are the same intent,
    // and must replay rather than conflict.
    payloadHash: computeInboxPayloadHash({
      itemId: input.itemId,
      actionId: definition.id,
      actionVersion: definition.version,
      args: parsedArgs,
      expectedVersion: input.expectedVersion,
      expectedFingerprint: input.expectedFingerprint,
    }),
    argsHash: computeInboxArgsHash(parsedArgs),
    sendLease:
      definition.effectClass === "remote"
        ? new Date(input.now.getTime() + INBOX_SEND_LEASE_MS)
        : null,
  };
}

/** A refusal that happened BEFORE any durable state existed. `commandId: null`
 *  is the honest signal that nothing was written and nothing happened. */
function refuse(
  resultCode: "action_unknown" | "handler_missing" | "invalid_args",
  reason: string
): InboxActionResult {
  if (resultCode === "handler_missing") {
    // The catalog and the handler registry are asserted equal at module load
    // (`actions/handlers/index.ts`), so reaching this branch means that
    // assertion was bypassed — a fact worth an alert, not a quiet 422.
    captureError(new Error("inbox action has no handler"), {
      scope: "inbox.executor.handler_missing",
      extra: { reason },
    });
  }
  return {
    outcome: "rejected",
    commandId: null,
    status: "Rejected",
    resultCode,
    reason,
    result: null,
    replayed: false,
    itemState: null,
  };
}
