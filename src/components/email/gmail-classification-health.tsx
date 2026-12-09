import { WarningCircle } from "@/components/kit/icons";

export function GmailClassificationHealth({
  failedCount,
}: {
  failedCount: number;
}) {
  if (failedCount <= 0) return null;

  return (
    <div
      role="alert"
      className="mb-3 flex items-start gap-2 rounded-lg border border-warning bg-warning-bg px-3 py-2 text-sm text-warning"
    >
      <WarningCircle className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>
        {failedCount} {failedCount === 1 ? "email needs" : "emails need"} AI
        labeling attention. Run Sync to retry; messages that
        remain need manual review.
      </span>
    </div>
  );
}
