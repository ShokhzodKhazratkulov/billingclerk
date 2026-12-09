import type {
  GmailCustomerUpdateDeliveryDto,
  GmailCustomerUpdatePolicyDto,
} from "@/lib/gmail/customer-update-types";
import type { GmailConnectionSummary } from "@/lib/gmail/types";
import type { GmailCustomerUpdatePolicyInput } from "@/lib/hooks/use-gmail-customer-updates";

export interface CustomerUpdateLoadFacts {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string | null;
  destination: string | null;
  pickupDate: string | null;
  promisedDeliveryDate: string | null;
  delayReason: string | null;
}

export interface CustomerUpdateFormState {
  gmailConnectionId: string;
  to: string;
  cc: string;
  intervalMinutes: 60 | 120 | 240 | 360;
  inTransitOnly: boolean;
  suppressWhenDelayed: boolean;
  includeLatestGps: boolean;
  attachRateConfirmations: boolean;
}

export interface CustomerUpdatePreview {
  subject: string;
  schedule: string;
  lines: string[];
  gps: string | null;
  attachments: string | null;
}

export const CUSTOMER_UPDATE_INTERVAL_OPTIONS = [
  { value: 60, label: "Every Hour" },
  { value: 120, label: "Every 2 Hours" },
  { value: 240, label: "Every 4 Hours" },
  { value: 360, label: "Every 6 Hours" },
] as const;

type SenderConnection = Pick<
  GmailConnectionSummary,
  "id" | "status" | "canSend"
>;

export function isCustomerUpdateSender(
  connection: SenderConnection
): boolean {
  return connection.status === "Active" && connection.canSend;
}

export function canRetryCustomerUpdate(
  delivery: Pick<GmailCustomerUpdateDeliveryDto, "gmailConnectionId">,
  policy: Pick<GmailCustomerUpdatePolicyDto, "gmailConnectionId"> | null,
  connections: SenderConnection[]
): boolean {
  if (
    !policy ||
    policy.gmailConnectionId !== delivery.gmailConnectionId
  ) {
    return false;
  }
  const deliverySender = connections.find(
    (connection) => connection.id === delivery.gmailConnectionId
  );
  return Boolean(
    deliverySender && isCustomerUpdateSender(deliverySender)
  );
}

export function initialCustomerUpdateForm(args: {
  policy: GmailCustomerUpdatePolicyDto | null;
  customerEmail: string | null;
  connections: SenderConnection[];
}): CustomerUpdateFormState {
  const { policy } = args;
  return {
    gmailConnectionId:
      policy?.gmailConnectionId ??
      args.connections.find(isCustomerUpdateSender)?.id ??
      "",
    to: policy?.toAddresses.join(", ") ?? args.customerEmail?.trim() ?? "",
    cc: policy?.ccAddresses.join(", ") ?? "",
    intervalMinutes: policy?.intervalMinutes ?? 120,
    inTransitOnly: policy?.inTransitOnly ?? true,
    suppressWhenDelayed: policy?.suppressWhenDelayed ?? true,
    includeLatestGps: policy?.includeLatestGps ?? true,
    attachRateConfirmations: policy?.attachRateConfirmations ?? false,
  };
}

export function parseCustomerUpdateRecipients(value: string): string[] {
  return value
    .split(/[\n,]+/)
    .map((address) => address.trim())
    .filter(Boolean);
}

export function customerUpdatePolicyInput(
  form: CustomerUpdateFormState,
  enabled: boolean,
  settingsVersion?: number
): GmailCustomerUpdatePolicyInput {
  return {
    gmailConnectionId: form.gmailConnectionId,
    enabled,
    toAddresses: parseCustomerUpdateRecipients(form.to),
    ccAddresses: parseCustomerUpdateRecipients(form.cc),
    intervalMinutes: form.intervalMinutes,
    inTransitOnly: form.inTransitOnly,
    suppressWhenDelayed: form.suppressWhenDelayed,
    includeLatestGps: form.includeLatestGps,
    attachRateConfirmations: form.attachRateConfirmations,
    ...(settingsVersion == null ? {} : { settingsVersion }),
  };
}

function displayStatus(status: string): string {
  return status === "InTransit" ? "In Transit" : status || "Unknown";
}

function safeLine(value: string | null, fallback: string): string {
  const clean = value?.replace(/[\r\n]+/g, " ").trim().slice(0, 500);
  return clean || fallback;
}

function utcDay(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString().slice(0, 10);
}

export function customerUpdateIntervalLabel(
  value: CustomerUpdateFormState["intervalMinutes"]
): string {
  return (
    CUSTOMER_UPDATE_INTERVAL_OPTIONS.find((option) => option.value === value)
      ?.label ?? "Every 2 Hours"
  ).toLowerCase();
}

export function buildCustomerUpdatePreview(
  load: CustomerUpdateLoadFacts,
  form: CustomerUpdateFormState
): CustomerUpdatePreview {
  const reference = safeLine(load.loadNumber, load.id);
  const lines = [
    `Here is the latest update for load ${reference}.`,
    `Status: ${displayStatus(load.status)}`,
    `Route: ${safeLine(load.origin, "Unknown origin")} → ${safeLine(
      load.destination,
      "Unknown destination"
    )}`,
  ];
  const pickup = utcDay(load.pickupDate);
  const promised = utcDay(load.promisedDeliveryDate);
  if (pickup) lines.push(`Pickup date: ${pickup}`);
  if (promised) lines.push(`Promised delivery date: ${promised}`);
  if (load.delayReason && !form.suppressWhenDelayed) {
    lines.push(`Delay reported: ${safeLine(load.delayReason, "Reported")}`);
  }

  const eligibility = [
    form.inTransitOnly ? "only while the load is In Transit" : null,
    form.suppressWhenDelayed ? "not while a delay is reported" : null,
  ].filter((value): value is string => value != null);
  const qualifier =
    eligibility.length > 0 ? `, ${eligibility.join(" and ")}` : "";
  const blocked = [
    form.inTransitOnly && load.status !== "InTransit"
      ? "the load is not In Transit"
      : null,
    form.suppressWhenDelayed && Boolean(load.delayReason)
      ? "a delay is reported"
      : null,
  ].filter((value): value is string => value != null);
  const cadence = `The first eligible email is scheduled when activated and repeats ${customerUpdateIntervalLabel(
    form.intervalMinutes
  )}${qualifier}.`;

  return {
    subject: `Load ${reference}: status update`,
    schedule:
      blocked.length > 0
        ? `No email is eligible now because ${blocked.join(
            " and "
          )}. ${cadence}`
        : cadence,
    lines,
    gps: form.includeLatestGps
      ? "Last-reported driver GPS: includes the latest stored driver GPS check-in and its reported timestamp when available; otherwise the email says it is unavailable."
      : null,
    attachments: form.attachRateConfirmations
      ? "Attachments: eligible rate confirmation documents on this load are frozen for each scheduled email."
      : null,
  };
}

const CUSTOMER_UPDATE_INSTANT_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

export function formatCustomerUpdateInstant(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return CUSTOMER_UPDATE_INSTANT_FORMATTER.format(date);
}

export function isCustomerUpdateForbidden(error: Error | null): boolean {
  return Boolean(error && /forbidden|permission|not authorized/i.test(error.message));
}
