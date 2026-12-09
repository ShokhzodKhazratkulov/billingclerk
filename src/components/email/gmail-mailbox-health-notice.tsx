import { WarningCircle } from "@/components/kit/icons";
import {
  GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE,
  GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE,
} from "@/lib/gmail/types";

export function GmailMailboxHealthNotice({
  errorCode,
}: {
  errorCode: string | null;
}) {
  if (
    errorCode === null ||
    errorCode === GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE
  ) {
    return null;
  }
  const expiredHistory =
    errorCode === GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE;
  return (
    <div
      role="status"
      className="mb-3 flex items-start gap-2 rounded-lg border border-warning bg-warning-bg px-3 py-2 text-sm text-warning"
    >
      <WarningCircle className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>
        {expiredHistory
          ? "Gmail’s history window expired. We scanned every message still in Inbox and resumed live processing, but Gmail cannot reconstruct messages deleted or moved out during the gap. Review those folders for the outage period."
          : "Automatic Gmail processing needs attention. Run Sync and reconnect the account if the warning remains."}
      </span>
    </div>
  );
}
