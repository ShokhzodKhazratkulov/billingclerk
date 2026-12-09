/**
 * Inbox can have up to three reasons to show a banner at once (live sync
 * error, an outbox waiting for connectivity, an outbox blocked outright).
 * S3 found all three stacking, pushing every conversation off-screen. At
 * most one banner shows; the worse state always wins.
 *
 * Precedence, worst first: a BLOCKED message needs the reader to act, an
 * ERROR means the list may be stale, a PENDING outbox is informational only
 * (it will retry on its own).
 */
export interface InboxBannerInput {
  hasError: boolean;
  blockedCount: number;
  pendingCount: number;
  /** `platformDeviceName` — never a hardcoded "iPhone" (S6). */
  deviceName: string;
}

export interface InboxBanner {
  title: string;
  detail: string;
}

export function resolveInboxBanner(input: InboxBannerInput): InboxBanner | null {
  if (input.blockedCount > 0) {
    return {
      title: 'Message delivery blocked',
      detail: `${input.blockedCount} ${input.blockedCount === 1 ? 'message needs' : 'messages need'} attention before delivery.`,
    };
  }
  if (input.hasError) {
    return {
      title: 'Live messaging unavailable',
      detail: 'The last synced messages remain visible. Pull to retry.',
    };
  }
  if (input.pendingCount > 0) {
    return {
      title: 'Waiting for connectivity',
      detail: `${input.pendingCount} ${input.pendingCount === 1 ? 'message is' : 'messages are'} saved on this ${input.deviceName} and will retry automatically.`,
    };
  }
  return null;
}
