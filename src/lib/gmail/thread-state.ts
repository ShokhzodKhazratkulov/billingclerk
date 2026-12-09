import "server-only";
import type { OrgSession } from "@/lib/require-auth";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { gmailFetch } from "@/lib/gmail/client";
import { getGmailThread } from "@/lib/gmail/messages";
import { recordGmailMessageReads } from "@/lib/gmail/read-state";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

const MAX_BULK_THREADS = 50;
const MODIFY_CONCURRENCY = 5;

export type GmailThreadStateResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      status: 400 | 403 | 404;
      code: "invalid_input" | "forbidden" | "not_found";
    };

async function removeUnread(
  orgId: string,
  connectionId: string,
  threadId: string
) {
  await gmailFetch(
    orgId,
    connectionId,
    `/threads/${encodeURIComponent(threadId)}/modify`,
    {
      method: "POST",
      body: JSON.stringify({ removeLabelIds: ["UNREAD"] }),
    }
  );
}

async function recordThreadReadAction(
  org: OrgSession,
  input: {
    action: "gmail.thread.viewed" | "gmail.threads.bulkRead";
    connectionId: string;
    requested: number;
    succeeded: number;
    failed: number;
    localReceipts?: number;
  }
): Promise<void> {
  try {
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: input.action,
          entityType: "GmailConnection",
          entityId: input.connectionId,
          changes: {
            after: {
              requested: input.requested,
              succeeded: input.succeeded,
              failed: input.failed,
              ...(input.localReceipts === undefined
                ? {}
                : { localReceipts: input.localReceipts }),
            },
          },
          route:
            input.action === "gmail.thread.viewed"
              ? "POST /api/gmail/threads/viewed"
              : "POST /api/gmail/threads/bulk-read",
        },
        tx
      )
    );
  } catch (error) {
    // Gmail has already accepted the provider mutation. A telemetry outage
    // must not turn that success into a retryable route failure.
    captureError(error, {
      scope: "gmail.thread-state.audit",
      extra: { action: input.action, orgId: org.orgId },
    });
  }
}

export async function viewGmailThread(
  org: OrgSession,
  args: { connectionId: string; threadId: string }
): Promise<
  GmailThreadStateResult<{ recorded: number; markedRead: boolean }>
> {
  const access = await requireGmailConnectionAccess(
    org,
    args.connectionId,
    "view"
  );
  if (!access.ok) return access;

  const thread = await getGmailThread(
    org.orgId,
    args.connectionId,
    args.threadId
  );
  if (thread.id !== args.threadId || thread.messages.length === 0) {
    return { ok: false, status: 404, code: "not_found" };
  }
  const recorded = await recordGmailMessageReads(org, {
    connectionId: args.connectionId,
    threadId: args.threadId,
    messageIds: thread.messages.map((message) => message.id),
  });
  if (!recorded.ok) return recorded;
  await removeUnread(org.orgId, args.connectionId, args.threadId);
  await recordThreadReadAction(org, {
    action: "gmail.thread.viewed",
    connectionId: args.connectionId,
    requested: 1,
    succeeded: 1,
    failed: 0,
    localReceipts: recorded.value.created,
  });
  return {
    ok: true,
    value: { recorded: recorded.value.created, markedRead: true },
  };
}

async function runBounded<T>(
  values: T[],
  worker: (value: T) => Promise<void>
): Promise<{ succeeded: number; failed: number }> {
  let cursor = 0;
  let succeeded = 0;
  let failed = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(MODIFY_CONCURRENCY, values.length) },
      async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          if (index >= values.length) return;
          try {
            await worker(values[index] as T);
            succeeded += 1;
          } catch {
            failed += 1;
          }
        }
      }
    )
  );
  return { succeeded, failed };
}

export async function bulkMarkGmailThreadsRead(
  org: OrgSession,
  args: { connectionId: string; threadIds: string[] }
): Promise<
  GmailThreadStateResult<{ succeeded: number; failed: number }>
> {
  const threadIds = [...new Set(args.threadIds)];
  if (
    threadIds.length === 0 ||
    threadIds.length > MAX_BULK_THREADS ||
    threadIds.some((id) => !/^[a-zA-Z0-9_-]{1,200}$/.test(id))
  ) {
    return { ok: false, status: 400, code: "invalid_input" };
  }
  const access = await requireGmailConnectionAccess(
    org,
    args.connectionId,
    "view"
  );
  if (!access.ok) return access;

  const result = await runBounded(threadIds, (threadId) =>
    removeUnread(org.orgId, args.connectionId, threadId)
  );
  if (result.succeeded > 0) {
    await recordThreadReadAction(org, {
      action: "gmail.threads.bulkRead",
      connectionId: args.connectionId,
      requested: threadIds.length,
      ...result,
    });
  }
  return { ok: true, value: result };
}
