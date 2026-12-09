import type { GmailSyncResult } from "@/lib/gmail/types";
import type { GmailSyncInput } from "@/lib/hooks/use-gmail";

export interface EmailSyncProgress {
  connectionId: string;
  from?: string;
  to?: string;
  continuation: string | null;
}

export function initialEmailSyncProgress(
  connectionId: string
): EmailSyncProgress {
  return { connectionId, continuation: null };
}

export function changeEmailSyncRange(
  state: EmailSyncProgress,
  field: "from" | "to",
  value: string | undefined,
  connectionId: string
): EmailSyncProgress {
  return {
    ...state,
    connectionId,
    [field]: value,
    continuation: null,
  };
}

export function buildEmailSyncInput(
  state: EmailSyncProgress,
  connectionId: string
): GmailSyncInput {
  const continuation =
    state.connectionId === connectionId
      ? state.continuation ?? undefined
      : undefined;
  return {
    connectionId,
    from: state.from,
    to: state.to,
    continuation,
  };
}

export function applyEmailSyncResult(
  state: EmailSyncProgress,
  connectionId: string,
  result: GmailSyncResult
): EmailSyncProgress {
  return {
    ...state,
    connectionId,
    continuation: result.hasMore ? result.continuation : null,
  };
}
