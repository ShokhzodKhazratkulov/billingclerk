"use client";

import { useState } from "react";
import {
  ClockCounterClockwise,
  MapPin,
  Paperclip,
  WarningCircle,
} from "@/components/kit/icons";
import {
  buildCustomerUpdatePreview,
  formatCustomerUpdateInstant,
} from "@/components/load-customer-updates-state";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import type {
  GmailCustomerUpdateDeliveryDto,
  GmailCustomerUpdatePolicyDto,
  GmailCustomerUpdateStatus,
} from "@/lib/gmail/customer-update-types";

const STATUS_META: Record<
  GmailCustomerUpdateStatus,
  {
    label: string;
    variant: "neutral" | "info" | "success" | "warning" | "error";
  }
> = {
  Pending: { label: "Pending", variant: "info" },
  Processing: { label: "Processing", variant: "info" },
  Sent: { label: "Sent", variant: "success" },
  Failed: { label: "Failed", variant: "error" },
  Unknown: { label: "Unknown", variant: "warning" },
  AcknowledgedSent: { label: "Acknowledged Sent", variant: "success" },
  Cancelled: { label: "Cancelled", variant: "neutral" },
};

function attentionMessage(code: string): string {
  if (code === "gmail_connection_revoked") {
    return "The Gmail account was disconnected. Choose an active sender and save these settings again.";
  }
  return "Review the Gmail sender and policy settings, then save them again to continue.";
}

function DeliveryBodyDisclosure({ body }: { body: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium text-primary hover:underline">
        View email content
      </summary>
      {open ? (
        <p className="mt-2 whitespace-pre-wrap break-words rounded bg-muted/30 p-2 text-foreground">
          {body}
        </p>
      ) : null}
    </details>
  );
}

export function CustomerUpdatePolicyCheckbox({
  id,
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  description: string;
  disabled?: boolean;
}) {
  return (
    <Checkbox
      id={id}
      checked={checked}
      onCheckedChange={(value) => onCheckedChange(value === true)}
      disabled={disabled}
      className={`flex min-w-0 items-start rounded-md border bg-background p-2.5 [&_.ant-checkbox]:mt-0.5 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="block text-xs leading-5 text-muted-foreground">
          {description}
        </span>
      </span>
    </Checkbox>
  );
}

export function CustomerUpdatePolicyStatus({
  policy,
}: {
  policy: GmailCustomerUpdatePolicyDto | null;
}) {
  if (!policy) {
    return (
      <p className="text-sm text-muted-foreground">
        Configure factual, scheduled load updates from an authorized Gmail account.
      </p>
    );
  }
  return (
    <div className="space-y-2" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={policy.enabled ? "success" : "neutral"}>
          {policy.enabled ? "Active" : "Paused"}
        </Badge>
        <span className="text-xs text-muted-foreground">
          {policy.enabled && policy.nextRunAt
            ? `Next run ${formatCustomerUpdateInstant(policy.nextRunAt)}`
            : policy.enabled
              ? "Next run is being scheduled."
              : "No emails are scheduled."}
        </span>
      </div>
      {policy.attentionCode ? (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning">
          <WarningCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            {attentionMessage(policy.attentionCode)}
            {policy.attentionAt
              ? ` Reported ${formatCustomerUpdateInstant(policy.attentionAt)}.`
              : ""}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function CustomerUpdateEmailPreview({
  preview,
  from,
  to,
  cc,
}: {
  preview: ReturnType<typeof buildCustomerUpdatePreview>;
  from: string;
  to: string;
  cc: string;
}) {
  return (
    <aside
      aria-label="Customer update email preview"
      className="space-y-2 rounded-md border bg-background p-3"
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-foreground">
        Truthful Email Preview
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
        <dt className="text-muted-foreground">From</dt>
        <dd className="truncate text-foreground">{from}</dd>
        <dt className="text-muted-foreground">To</dt>
        <dd className="break-words text-foreground">{to || "No recipient"}</dd>
        {cc ? (
          <>
            <dt className="text-muted-foreground">CC</dt>
            <dd className="break-words text-foreground">{cc}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Subject</dt>
        <dd className="break-words font-medium text-foreground">
          {preview.subject}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">{preview.schedule}</p>
      <div className="space-y-0.5 rounded bg-muted/30 p-2 text-xs text-foreground">
        {preview.lines.map((line) => (
          <p key={line} className="break-words">
            {line}
          </p>
        ))}
      </div>
      {preview.gps ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {preview.gps}
        </p>
      ) : null}
      {preview.attachments ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Paperclip className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {preview.attachments}
        </p>
      ) : null}
    </aside>
  );
}

export function CustomerUpdateDeliveryHistory({
  deliveries,
  resolving,
  canRetry,
  onResolve,
  canResolve = true,
}: {
  deliveries: GmailCustomerUpdateDeliveryDto[];
  resolving: boolean;
  canRetry: (delivery: GmailCustomerUpdateDeliveryDto) => boolean;
  onResolve: (
    deliveryId: string,
    action: "acknowledge-sent" | "retry-anyway"
  ) => void;
  canResolve?: boolean;
}) {
  return (
    <section className="space-y-2" aria-labelledby="customer-update-history">
      <h4
        id="customer-update-history"
        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground"
      >
        <ClockCounterClockwise aria-hidden="true" />
        Delivery History
      </h4>
      {deliveries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No customer updates have been scheduled yet.
        </p>
      ) : (
        <div className="space-y-2">
          {deliveries.map((delivery) => {
            const meta = STATUS_META[delivery.status];
            const unresolved =
              delivery.status === "Unknown" && delivery.resolution == null;
            const retryAllowed = canRetry(delivery);
            return (
              <article
                key={delivery.id}
                className="[content-visibility:auto] space-y-2 rounded-md border bg-background p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {delivery.sentAt
                      ? `Sent ${formatCustomerUpdateInstant(delivery.sentAt)}`
                      : `Scheduled ${formatCustomerUpdateInstant(
                          delivery.scheduledFor
                        )}`}
                  </span>
                </div>
                <div className="min-w-0 text-xs">
                  <p className="break-words font-medium text-foreground">
                    {delivery.subject}
                  </p>
                  <p className="break-words text-muted-foreground">
                    To {delivery.toAddresses.join(", ")}
                    {delivery.ccAddresses.length > 0
                      ? ` · CC ${delivery.ccAddresses.join(", ")}`
                      : ""}
                  </p>
                  {delivery.sourceCheckinAt ? (
                    <p className="mt-1 text-muted-foreground">
                      Last-reported driver GPS:{" "}
                      {formatCustomerUpdateInstant(delivery.sourceCheckinAt)}
                    </p>
                  ) : null}
                  {delivery.attachmentCount > 0 ? (
                    <p className="mt-1 text-muted-foreground">
                      {delivery.attachmentCount} rate confirmation attachment
                      {delivery.attachmentCount === 1 ? "" : "s"}
                    </p>
                  ) : null}
                </div>
                <DeliveryBodyDisclosure body={delivery.body} />
                {unresolved ? (
                  <div
                    role="alert"
                    className="space-y-2 rounded-md border border-warning/30 bg-warning-bg p-2.5 text-sm text-warning"
                  >
                    <p>
                      Delivery could not be confirmed. The email may already
                      have been sent. Retrying can send a duplicate.
                    </p>
                    {canResolve ? <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={resolving}
                        onClick={() =>
                          onResolve(delivery.id, "acknowledge-sent")
                        }
                      >
                        Acknowledge as Sent
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={resolving || !retryAllowed}
                        title={
                          retryAllowed
                            ? undefined
                            : "An active send-capable Gmail account is required."
                        }
                        onClick={() => onResolve(delivery.id, "retry-anyway")}
                      >
                        Retry Anyway
                      </Button>
                    </div> : (
                      <p className="text-xs text-muted-foreground">
                        An owner, admin, or dispatcher must resolve this delivery.
                      </p>
                    )}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
