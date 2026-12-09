"use client";

import { useId, useRef, useState, type ComponentRef } from "react";
import { ArrowsClockwise } from "@/components/kit/icons";
import { Modal } from "antd";
import { toast } from "@/components/kit/toast";
import { KitButton } from "@/components/kit/button";
import { KitDatePicker } from "@/components/kit/date-picker";
import { useSyncGmail } from "@/lib/hooks/use-gmail";
import {
  applyEmailSyncResult,
  buildEmailSyncInput,
  changeEmailSyncRange,
  initialEmailSyncProgress,
} from "@/components/email/email-sync-state";

export function EmailSyncDialog({
  connectionId,
  accountEmail,
  open,
  onClose,
}: {
  connectionId: string;
  accountEmail: string;
  open: boolean;
  onClose: () => void;
}) {
  const [progress, setProgress] = useState(() =>
    initialEmailSyncProgress(connectionId)
  );
  const { from, to } = progress;
  const canContinue =
    progress.connectionId === connectionId && Boolean(progress.continuation);
  const [error, setError] = useState("");
  const errorId = useId();
  const fromRef = useRef<ComponentRef<typeof KitDatePicker>>(null);
  const sync = useSyncGmail();
  const rangeInvalid = error === "Start date must be on or before end date.";

  const close = () => {
    setProgress(initialEmailSyncProgress(connectionId));
    setError("");
    onClose();
  };

  const runSync = () => {
    if (from && to && from > to) {
      setError("Start date must be on or before end date.");
      fromRef.current?.focus();
      return;
    }
    setError("");
    sync.mutate(
      buildEmailSyncInput(progress, connectionId),
      {
        onSuccess: (result) => {
          setProgress((current) =>
            applyEmailSyncResult(current, connectionId, result)
          );
          const processed = result.classified + result.review;
          const summary = `AI processed ${processed} email${processed === 1 ? "" : "s"}; ${result.review} need review.`;
          if (result.failed > 0) {
            toast.warning(`${summary} ${result.failed} could not be processed.`);
          } else if (result.hasMore) {
            toast.info(`${summary} More matching email remains; continue syncing.`);
          } else {
            toast.success(summary);
          }
          if (!result.hasMore) close();
        },
        onError: (syncError) => {
          setError(syncError.message);
          toast.error(syncError.message);
        },
      }
    );
  };

  return (
    <Modal
      open={open}
      onCancel={close}
      title="Sync Gmail"
      width={448}
      footer={[
        <KitButton key="cancel" variant="outline" onClick={close}>
          Cancel
        </KitButton>,
        <KitButton
          key="sync"
          onClick={runSync}
          disabled={sync.isPending}
          isLoading={sync.isPending}
        >
          <ArrowsClockwise aria-hidden="true" />
          {canContinue ? "Continue sync" : "Sync & classify"}
        </KitButton>,
      ]}
    >
      <p className="mb-4 text-sm text-muted-foreground">
        Pull and classify email from {accountEmail}. Leave dates empty for
        the newest available email.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5 text-sm font-medium">
          <span>From</span>
          <KitDatePicker
            ref={fromRef}
            value={from}
            onChange={(value) => {
              if (rangeInvalid) setError("");
              setProgress((current) =>
                changeEmailSyncRange(current, "from", value, connectionId)
              );
            }}
            placeholder="Any date"
            ariaLabel="Sync from date"
            status={rangeInvalid ? "error" : undefined}
            aria-invalid={rangeInvalid || undefined}
            aria-describedby={rangeInvalid ? errorId : undefined}
          />
        </div>
        <div className="grid gap-1.5 text-sm font-medium">
          <span>To</span>
          <KitDatePicker
            value={to}
            onChange={(value) => {
              if (rangeInvalid) setError("");
              setProgress((current) =>
                changeEmailSyncRange(current, "to", value, connectionId)
              );
            }}
            placeholder="Today"
            ariaLabel="Sync through date"
            status={rangeInvalid ? "error" : undefined}
            aria-invalid={rangeInvalid || undefined}
            aria-describedby={rangeInvalid ? errorId : undefined}
          />
        </div>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
