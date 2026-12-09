/**
 * Gmail Pub/Sub watch lifecycle built on the authenticated Gmail transport.
 */
import "server-only";
import { withOrg } from "@/lib/with-org";
import {
  GmailConnectionError,
  gmailFetch,
  requestConnectingGmailWatch,
} from "@/lib/gmail/client";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";

interface GmailWatchResponse {
  historyId?: unknown;
  expiration?: unknown;
}

interface GmailProfileResponse {
  historyId?: unknown;
}

export interface GmailWatch {
  historyId: string;
  expiresAt: Date;
}

function parseGmailWatchResponse(
  value: unknown,
  now = Date.now()
): GmailWatch {
  const response =
    typeof value === "object" && value !== null
      ? (value as GmailWatchResponse)
      : {};
  if (
    typeof response.historyId !== "string" ||
    !/^[1-9]\d*$/.test(response.historyId) ||
    typeof response.expiration !== "string" ||
    !/^\d+$/.test(response.expiration)
  ) {
    throw new GmailConnectionError(
      "Gmail returned an invalid watch response",
      "google_error"
    );
  }
  const expirationMs = Number(response.expiration);
  if (
    !Number.isSafeInteger(expirationMs) ||
    expirationMs <= now ||
    Number.isNaN(new Date(expirationMs).getTime())
  ) {
    throw new GmailConnectionError(
      "Gmail returned an invalid watch expiration",
      "google_error"
    );
  }
  return {
    historyId: response.historyId,
    expiresAt: new Date(expirationMs),
  };
}

/**
 * Read the mailbox's current history high-water mark without changing its
 * watch or stored cursor. The scheduled catch-up processor uses this only when
 * it cannot reuse a users.watch response from the same maintenance run.
 */
export async function readCurrentGmailHistoryId(
  orgId: string,
  connectionId: string
): Promise<string> {
  const profile = await gmailFetch<GmailProfileResponse>(
    orgId,
    connectionId,
    "/profile"
  );
  if (
    typeof profile.historyId !== "string" ||
    !/^[1-9]\d*$/.test(profile.historyId)
  ) {
    throw new GmailConnectionError(
      "Gmail returned an invalid profile history ID",
      "google_error"
    );
  }
  return BigInt(profile.historyId).toString();
}

/**
 * Start or renew one INBOX-only Gmail Pub/Sub watch. users.watch supplies a
 * useful catch-up target, but never owns the durable processing cursor:
 * historyId advances only after the shared history processor reaches terminal
 * classification and recon outcomes.
 */
export async function startGmailWatch(
  orgId: string,
  connectionId: string,
  setupTokenVersion?: number
): Promise<GmailWatch> {
  const setup =
    setupTokenVersion === undefined
      ? null
      : await requestConnectingGmailWatch(
          orgId,
          connectionId,
          setupTokenVersion
        );
  const response =
    setup?.response ??
    (await gmailFetch<GmailWatchResponse>(
      orgId,
      connectionId,
      "/watch",
      {
        method: "POST",
        body: JSON.stringify({
          topicName: process.env.GMAIL_PUBSUB_TOPIC,
          labelIds: ["INBOX"],
          labelFilterBehavior: "include",
        }),
      }
    ));
  const watch = parseGmailWatchResponse(response);

  if (setup && setupTokenVersion !== undefined) {
    const promoted = await withOrg(orgId, (tx) =>
      tx.gmailConnection.updateMany({
        where: {
          id: connectionId,
          orgId,
          status: GMAIL_CONNECTION_STATUSES.CONNECTING,
          tokenVersion: setupTokenVersion,
        },
        data: {
          status: GMAIL_CONNECTION_STATUSES.ACTIVE,
          watchExpiresAt: watch.expiresAt,
          // A profile/history cursor saved before users.watch is load-bearing:
          // overwriting it would skip messages received during OAuth setup.
          lastErrorCode: null,
          lastErrorAt: null,
        },
      })
    );
    if (promoted.count !== 1) {
      throw new GmailConnectionError(
        "Connecting Gmail grant was superseded",
        "not_connected"
      );
    }
    return watch;
  }

  const changed = await withOrg(orgId, (tx) =>
    tx.gmailConnection.updateMany({
      where: {
        id: connectionId,
        orgId,
        status: GMAIL_CONNECTION_STATUSES.ACTIVE,
      },
      data: { watchExpiresAt: watch.expiresAt },
    })
  );
  if (changed.count !== 1) {
    throw new GmailConnectionError(
      "Active Gmail connection not found",
      "not_connected"
    );
  }
  return watch;
}

/**
 * Fail closed when the initial OAuth watch cannot be established. Reads,
 * sends, and scheduled renewals all require Active, so a partially configured
 * grant cannot be used until an owner/admin explicitly reconnects it.
 */
export async function markGmailWatchSetupFailed(
  orgId: string,
  connectionId: string,
  setupTokenVersion: number
): Promise<boolean> {
  const changed = await withOrg(orgId, (tx) =>
    tx.gmailConnection.updateMany({
      where: {
        id: connectionId,
        orgId,
        status: GMAIL_CONNECTION_STATUSES.CONNECTING,
        tokenVersion: setupTokenVersion,
      },
      data: {
        status: GMAIL_CONNECTION_STATUSES.ERROR,
        watchExpiresAt: null,
        lastErrorCode: "gmail_watch_setup_failed",
        lastErrorAt: new Date(),
      },
    })
  );
  // A concurrent reconnect may have superseded this OAuth generation. In that
  // case the stale callback must not mark the newer Connecting grant as Error.
  return changed.count === 1;
}

export async function stopGmailWatch(
  orgId: string,
  connectionId: string
): Promise<void> {
  await gmailFetch<Record<string, never>>(orgId, connectionId, "/stop", {
    method: "POST",
  });
}
