"use client";

import * as React from "react";
import {
  CaretDown,
  EnvelopeSimple,
} from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import {
  CustomerUpdateDeliveryHistory,
  CustomerUpdateEmailPreview,
  CustomerUpdatePolicyCheckbox,
  CustomerUpdatePolicyStatus,
} from "@/components/load-customer-updates-presentation";
import {
  buildCustomerUpdatePreview,
  canRetryCustomerUpdate,
  customerUpdatePolicyInput,
  initialCustomerUpdateForm,
  isCustomerUpdateForbidden,
  isCustomerUpdateSender,
  type CustomerUpdateFormState,
} from "@/components/load-customer-updates-state";
import { CustomerUpdateIntervalField } from "@/components/load-customer-update-interval-field";
import {
  loadFacts,
  type CustomerUpdateLoad,
} from "@/components/load-customer-updates-load";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import type {
  GmailCustomerUpdateDeliveryDto,
  GmailCustomerUpdatePolicyDto,
} from "@/lib/gmail/customer-update-types";
import type { GmailConnectionSummary } from "@/lib/gmail/types";
import {
  useGmailCustomerUpdates,
  useResolveGmailCustomerUpdate,
  useSaveGmailCustomerUpdates,
} from "@/lib/hooks/use-gmail-customer-updates";
import { useGmailConnections } from "@/lib/hooks/use-gmail";
import { cn } from "@/lib/utils";

const NO_GMAIL_CONNECTION = "__no_gmail_connection__";

export function LoadCustomerUpdates({
  load,
  canManage,
}: {
  load: CustomerUpdateLoad;
  canManage: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [hasOpened, setHasOpened] = React.useState(false);
  const toggleOpen = () => {
    if (!open) setHasOpened(true);
    setOpen((current) => !current);
  };
  return (
    <section className="space-y-3">
      <Button
        type="button"
        onClick={toggleOpen}
        variant="ghost"
        className="h-auto w-full justify-between px-0 text-xs font-semibold uppercase tracking-wide text-foreground hover:bg-transparent"
        aria-expanded={open}
      >
        Smart Customer Updates
        <CaretDown
          className={cn(
            "size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-180"
          )}
          weight="bold"
          aria-hidden="true"
        />
      </Button>
      {hasOpened ? (
        <div hidden={!open}>
          <CustomerUpdateWorkspace load={load} canManage={canManage} />
        </div>
      ) : null}
    </section>
  );
}

function CustomerUpdateWorkspace({
  load,
  canManage,
}: {
  load: CustomerUpdateLoad;
  canManage: boolean;
}) {
  const workspace = useGmailCustomerUpdates(load.id);
  const connections = useGmailConnections();
  const blockingError =
    workspace.data == null
      ? workspace.error
      : connections.data == null
        ? connections.error
        : null;

  if (
    (workspace.isPending && workspace.data == null) ||
    (connections.isPending && connections.data == null)
  ) {
    return (
      <div
        className="space-y-2"
        role="status"
        aria-live="polite"
        aria-label="Loading customer updates"
      >
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="h-10 animate-pulse rounded-md bg-muted/60 motion-reduce:animate-none"
          />
        ))}
      </div>
    );
  }

  if (blockingError) {
    const denied = isCustomerUpdateForbidden(blockingError);
    return (
      <div
        className={cn(
          "rounded-md border px-3 py-2.5 text-sm",
          denied
            ? "bg-muted/30 text-muted-foreground"
            : "border-danger/30 bg-danger-bg text-danger"
        )}
      >
        <p>
          {denied
            ? "You don’t have permission to manage customer updates for this load. Ask a company administrator for access."
            : "Couldn’t load customer updates."}
        </p>
        {!denied ? (
          <Button
            type="button"
            variant="ghost"
            className="mt-2 h-auto px-0 text-xs text-danger hover:bg-transparent hover:underline"
            onClick={() =>
              void Promise.all([workspace.refetch(), connections.refetch()])
            }
          >
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  const policy = workspace.data?.policy ?? null;
  const connectionRows = connections.data?.connections ?? [];
  const initial = initialCustomerUpdateForm({
    policy,
    customerEmail: load.customer?.email ?? null,
    connections: connectionRows,
  });
  const refreshError = workspace.error ?? connections.error;

  return (
    <>
      {refreshError ? (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning"
        >
          <span>
            Showing saved customer-update data while refresh is unavailable.
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() =>
              void Promise.all([workspace.refetch(), connections.refetch()])
            }
          >
            Retry Refresh
          </Button>
        </div>
      ) : null}
      <CustomerUpdateForm
        key={`${policy?.id ?? "new"}:${policy?.settingsVersion ?? 0}`}
        load={load}
        policy={policy}
        deliveries={workspace.data?.deliveries ?? []}
        connections={connectionRows}
        initial={initial}
        canManage={canManage}
      />
    </>
  );
}

function CustomerUpdateForm({
  load,
  policy,
  deliveries,
  connections,
  initial,
  canManage,
}: {
  load: CustomerUpdateLoad;
  policy: GmailCustomerUpdatePolicyDto | null;
  deliveries: GmailCustomerUpdateDeliveryDto[];
  connections: GmailConnectionSummary[];
  initial: CustomerUpdateFormState;
  canManage: boolean;
}) {
  const [form, setForm] = React.useState(initial);
  const [formError, setFormError] = React.useState("");
  const fromRef = React.useRef<React.ComponentRef<typeof SelectTrigger>>(null);
  const save = useSaveGmailCustomerUpdates(load.id);
  const resolve = useResolveGmailCustomerUpdate(load.id);
  const confirm = useConfirm();
  const senders = connections.filter(isCustomerUpdateSender);
  const selectedSender = connections.find(
    (connection) => connection.id === form.gmailConnectionId
  );
  const selectedCanSend = Boolean(
    selectedSender && isCustomerUpdateSender(selectedSender)
  );
  const unresolvedDelivery = deliveries.some(
    (delivery) =>
      delivery.status === "Unknown" && delivery.resolution == null
  );
  const loadIsTerminal =
    load.status === "Delivered" || load.status === "Cancelled";
  const preview = buildCustomerUpdatePreview(loadFacts(load), form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  React.useEffect(() => {
    if (!dirty) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [dirty]);

  const updateForm = <K extends keyof CustomerUpdateFormState>(
    key: K,
    value: CustomerUpdateFormState[K]
  ) => {
    if (!canManage) return;
    setFormError("");
    setForm((current) => ({ ...current, [key]: value }));
  };

  const savePolicy = async (enabled: boolean) => {
    if (!canManage) return;
    setFormError("");
    if (enabled && !selectedCanSend) {
      setFormError("Choose an active Gmail account that you can send from.");
      fromRef.current?.focus();
      return;
    }
    if (enabled && loadIsTerminal) {
      setFormError("Customer updates can’t be activated for a completed load.");
      return;
    }
    const input =
      !enabled && policy
        ? customerUpdatePolicyInput(
            initialCustomerUpdateForm({
              policy,
              customerEmail: load.customer?.email ?? null,
              connections,
            }),
            false,
            policy.settingsVersion
          )
        : customerUpdatePolicyInput(
            form,
            enabled,
            policy?.settingsVersion
          );
    if (enabled && input.toAddresses.length === 0) {
      setFormError("Add at least 1 customer email address.");
      return;
    }
    try {
      await save.mutateAsync(input);
      toast.success(
        enabled
          ? policy?.enabled
            ? "Customer update settings saved."
            : "Customer updates activated."
          : "Customer updates paused."
      );
    } catch (error) {
      setFormError(
        error instanceof Error && isCustomerUpdateForbidden(error)
          ? "You don’t have permission to change customer updates for this load."
          : error instanceof Error
            ? error.message
            : "Couldn’t save customer update settings."
      );
    }
  };

  const resolveUnknown = async (
    deliveryId: string,
    action: "acknowledge-sent" | "retry-anyway"
  ) => {
    if (!canManage) return;
    setFormError("");
    if (action === "retry-anyway") {
      const delivery = deliveries.find((row) => row.id === deliveryId);
      if (
        !delivery ||
        !canRetryCustomerUpdate(delivery, policy, connections)
      ) {
        setFormError(
          "Reconnect the Gmail account used by this automation before retrying."
        );
        return;
      }
      const approved = await confirm({
        title: "Retry This Email?",
        body: "The earlier delivery may already have been sent. Retrying can send the customer a duplicate.",
        confirmLabel: "Retry Anyway",
      });
      if (!approved) return;
    }
    try {
      await resolve.mutateAsync({ deliveryId, action });
      toast.success(
        action === "retry-anyway"
          ? "Retry authorized."
          : "Delivery acknowledged as sent."
      );
    } catch (error) {
      setFormError(
        error instanceof Error && isCustomerUpdateForbidden(error)
          ? "You don’t have permission to resolve this delivery."
          : error instanceof Error
            ? error.message
            : "Couldn’t resolve the delivery."
      );
    }
  };

  return (
    <div className="space-y-4 rounded-lg border bg-muted/20 p-3 sm:p-4">
      <CustomerUpdatePolicyStatus policy={policy} />

      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void savePolicy(true);
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`customer-update-from-${load.id}`}>From</Label>
            <Select
              name="gmailConnectionId"
              value={form.gmailConnectionId || NO_GMAIL_CONNECTION}
              disabled={!canManage || unresolvedDelivery}
              onValueChange={(value) =>
                updateForm(
                  "gmailConnectionId",
                  value === NO_GMAIL_CONNECTION ? "" : value
                )
              }
              required
            >
              <SelectTrigger
                ref={fromRef}
                id={`customer-update-from-${load.id}`}
                className="h-9 w-full min-w-0"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_GMAIL_CONNECTION}>
                  Choose Gmail…
                </SelectItem>
                {!selectedCanSend && form.gmailConnectionId ? (
                  <SelectItem value={form.gmailConnectionId} disabled>
                    {selectedSender?.emailAddress ?? "Saved Gmail account"} —
                    unavailable
                  </SelectItem>
                ) : null}
                {senders.map((connection) => (
                  <SelectItem key={connection.id} value={connection.id}>
                    {connection.emailAddress}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {senders.length === 0 ? (
              <p className="text-xs text-warning">
                Connect or reauthorize a send-capable account in{" "}
                <a className="font-medium underline" href="/emails">
                  Emails
                </a>
                .
              </p>
            ) : null}
          </div>

          <CustomerUpdateIntervalField
            id={`customer-update-interval-${load.id}`}
            value={form.intervalMinutes}
            disabled={!canManage}
            onChange={(value) => updateForm("intervalMinutes", value)}
          />

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`customer-update-to-${load.id}`}>To</Label>
            <Input
              id={`customer-update-to-${load.id}`}
              name="toAddresses"
              type="email"
              multiple
              required
              autoComplete="off"
              spellCheck={false}
              value={form.to}
              disabled={!canManage}
              onChange={(event) => updateForm("to", event.target.value)}
              placeholder="dispatch@broker.com, ops@broker.com…"
            />
            <p className="text-xs text-muted-foreground">
              Prefilled from the linked broker when an email is available.
            </p>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`customer-update-cc-${load.id}`}>
              CC <span className="font-normal text-muted-foreground">Optional</span>
            </Label>
            <Input
              id={`customer-update-cc-${load.id}`}
              name="ccAddresses"
              type="email"
              multiple
              autoComplete="off"
              spellCheck={false}
              value={form.cc}
              disabled={!canManage}
              onChange={(event) => updateForm("cc", event.target.value)}
              placeholder="team@carrier.com…"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <CustomerUpdatePolicyCheckbox
            id={`customer-update-transit-${load.id}`}
            checked={form.inTransitOnly}
            onCheckedChange={(checked) =>
              updateForm("inTransitOnly", checked)
            }
            label="In Transit Only"
            description="Send only while the load is In Transit."
            disabled={!canManage}
          />
          <CustomerUpdatePolicyCheckbox
            id={`customer-update-delay-${load.id}`}
            checked={form.suppressWhenDelayed}
            onCheckedChange={(checked) =>
              updateForm("suppressWhenDelayed", checked)
            }
            label="Suppress When Delayed"
            description="Do not send while a delay is reported."
            disabled={!canManage}
          />
          <CustomerUpdatePolicyCheckbox
            id={`customer-update-gps-${load.id}`}
            checked={form.includeLatestGps}
            onCheckedChange={(checked) =>
              updateForm("includeLatestGps", checked)
            }
            label="Last-Reported Driver GPS"
            description="Include the latest driver-app (TMA) check-in and its reported timestamp."
            disabled={!canManage}
          />
          <CustomerUpdatePolicyCheckbox
            id={`customer-update-ratecon-${load.id}`}
            checked={form.attachRateConfirmations}
            onCheckedChange={(checked) =>
              updateForm("attachRateConfirmations", checked)
            }
            label="Attach Rate Confirmations"
            description="Requires eligible rate confirmation documents attached to this load."
            disabled={!canManage}
          />
        </div>

        <CustomerUpdateEmailPreview
          preview={preview}
          from={selectedSender?.emailAddress ?? "No active Gmail selected"}
          to={form.to}
          cc={form.cc}
        />

        {formError ? (
          <p
            role="alert"
            className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger"
          >
            {formError}
          </p>
        ) : null}

        {canManage ? <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            isLoading={save.isPending}
            disabled={
              !selectedCanSend || loadIsTerminal || unresolvedDelivery
            }
          >
            <EnvelopeSimple aria-hidden="true" />
            {policy?.enabled ? "Save Changes" : "Activate Updates"}
          </Button>
          {policy ? (
            <Button
              type="button"
              variant="outline"
              disabled={!policy.enabled || save.isPending}
              onClick={() => void savePolicy(false)}
            >
              Pause Updates
            </Button>
          ) : null}
          {loadIsTerminal ? (
            <span className="text-xs text-muted-foreground">
              Completed loads can’t start new updates.
            </span>
          ) : null}
        </div> : (
          <p className="text-xs text-muted-foreground">
            Customer update settings are read-only for your role.
          </p>
        )}
      </form>

      <CustomerUpdateDeliveryHistory
        deliveries={deliveries}
        resolving={resolve.isPending}
        canRetry={(delivery) =>
          canRetryCustomerUpdate(delivery, policy, connections)
        }
        onResolve={(deliveryId, action) =>
          void resolveUnknown(deliveryId, action)
        }
        canResolve={canManage}
      />
    </div>
  );
}

export { CustomerUpdateDeliveryHistory };
