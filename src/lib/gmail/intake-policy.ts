/**
 * Authoritative, connection-scoped Gmail intake gate.
 *
 * Every incoming automation path must pass message-level Gmail labels through
 * this module before classification, Recon, or notification work. A users.watch
 * label filter is only an optimization and cannot express our ANY-of policy.
 */
import "server-only";
import { gmailFetch } from "@/lib/gmail/client";
import {
  gmailMessageMatchesIntakePolicy,
  normalizeGmailIntakeLabelIds,
  type GmailIntakePolicy,
} from "@/lib/gmail/intake-policy-shared";
import {
  GMAIL_INTAKE_MODES,
  type GmailIntakeMode,
} from "@/lib/gmail/types";
import { withOrg } from "@/lib/with-org";

const LABEL_LOOKUP_CONCURRENCY = 5;
const MAX_LABELS_PER_MESSAGE = 1_000;

export interface GmailIntakeMessageRef {
  id: string;
  threadId: string;
  labelIds?: readonly string[];
}

export interface GmailIntakePolicySnapshot {
  policy: GmailIntakePolicy;
  settingsVersion: number;
}

interface GmailMessageLabelResponse {
  id?: unknown;
  threadId?: unknown;
  labelIds?: unknown;
}

function isIntakeMode(value: string): value is GmailIntakeMode {
  return (GMAIL_INTAKE_MODES as readonly string[]).includes(value);
}

export async function readGmailIntakePolicySnapshot(
  orgId: string,
  connectionId: string
): Promise<GmailIntakePolicySnapshot> {
  const row = await withOrg(orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: { id: connectionId, orgId },
      select: {
        intakeMode: true,
        intakeLabelIds: true,
        settingsVersion: true,
      },
    })
  );
  if (
    !row ||
    !isIntakeMode(row.intakeMode) ||
    !Number.isSafeInteger(row.settingsVersion) ||
    row.settingsVersion < 1
  ) {
    throw new Error("Valid Gmail intake policy not found");
  }
  return {
    policy: {
      mode: row.intakeMode,
      labelIds: normalizeGmailIntakeLabelIds(row.intakeLabelIds),
    },
    settingsVersion: row.settingsVersion,
  };
}

export async function readGmailIntakePolicy(
  orgId: string,
  connectionId: string
): Promise<GmailIntakePolicy> {
  return (await readGmailIntakePolicySnapshot(orgId, connectionId)).policy;
}

function validatedLabels(
  response: GmailMessageLabelResponse,
  expected: GmailIntakeMessageRef
): string[] {
  if (
    response.id !== expected.id ||
    response.threadId !== expected.threadId ||
    !Array.isArray(response.labelIds) ||
    response.labelIds.length > MAX_LABELS_PER_MESSAGE ||
    response.labelIds.some(
      (labelId) =>
        typeof labelId !== "string" ||
        labelId.length < 1 ||
        labelId.length > 200
    )
  ) {
    throw new Error("Gmail returned invalid message labels");
  }
  return [...new Set(response.labelIds as string[])];
}

async function resolveLabels(
  orgId: string,
  connectionId: string,
  message: GmailIntakeMessageRef
): Promise<string[]> {
  if (message.labelIds !== undefined) {
    return validatedLabels(
      {
        id: message.id,
        threadId: message.threadId,
        labelIds: message.labelIds,
      },
      message
    );
  }
  const response = await gmailFetch<GmailMessageLabelResponse>(
    orgId,
    connectionId,
    `/messages/${encodeURIComponent(message.id)}?format=minimal&fields=id%2CthreadId%2ClabelIds`
  );
  return validatedLabels(response, message);
}

/** Fetch authoritative current labels and validate Gmail message identity. */
export async function readGmailMessageLabels(
  orgId: string,
  connectionId: string,
  message: Pick<GmailIntakeMessageRef, "id" | "threadId">
): Promise<string[]> {
  return resolveLabels(orgId, connectionId, message);
}

export interface GmailIntakePartition<T extends GmailIntakeMessageRef> {
  accepted: (T & { labelIds: string[] })[];
  excluded: (T & { labelIds: string[] })[];
  policy: GmailIntakePolicy;
}

export async function partitionGmailMessageRefsByIntake<
  T extends GmailIntakeMessageRef,
>(args: {
  orgId: string;
  connectionId: string;
  messages: readonly T[];
  policy?: GmailIntakePolicy;
  knownInbox?: boolean;
}): Promise<GmailIntakePartition<T>> {
  const policy =
    args.policy ??
    (await readGmailIntakePolicy(args.orgId, args.connectionId));
  const emptyPolicyFastPath =
    policy.labelIds.length === 0 &&
    (policy.mode === "OnlySelected" || args.knownInbox === true);
  if (emptyPolicyFastPath) {
    const resolved = args.messages.map((message) => ({
      ...message,
      labelIds:
        message.labelIds === undefined
          ? args.knownInbox
            ? ["INBOX"]
            : []
          : validatedLabels(
              {
                id: message.id,
                threadId: message.threadId,
                labelIds: message.labelIds,
              },
              message
            ),
    }));
    return policy.mode === "OnlySelected"
      ? { accepted: [], excluded: resolved, policy }
      : { accepted: resolved, excluded: [], policy };
  }
  const resolved: (T & { labelIds: string[] })[] = [];
  for (
    let offset = 0;
    offset < args.messages.length;
    offset += LABEL_LOOKUP_CONCURRENCY
  ) {
    const chunk = args.messages.slice(
      offset,
      offset + LABEL_LOOKUP_CONCURRENCY
    );
    resolved.push(
      ...(await Promise.all(
        chunk.map(async (message) => ({
          ...message,
          labelIds: await resolveLabels(
            args.orgId,
            args.connectionId,
            message
          ),
        }))
      ))
    );
  }
  const accepted: (T & { labelIds: string[] })[] = [];
  const excluded: (T & { labelIds: string[] })[] = [];
  for (const message of resolved) {
    (gmailMessageMatchesIntakePolicy(message.labelIds, policy)
      ? accepted
      : excluded
    ).push(message);
  }
  return { accepted, excluded, policy };
}
