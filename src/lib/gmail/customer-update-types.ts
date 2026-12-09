/**
 * Client-safe Smart Customer Update vocabulary. This module intentionally has
 * no database, Google transport, storage, or server-only imports (C-8).
 */

export const GMAIL_CUSTOMER_UPDATE_INTERVALS = [60, 120, 240, 360] as const;
export type GmailCustomerUpdateInterval =
  (typeof GMAIL_CUSTOMER_UPDATE_INTERVALS)[number];

export const GMAIL_CUSTOMER_UPDATE_STATUSES = [
  "Pending",
  "Processing",
  "Sent",
  "Failed",
  "Unknown",
  "AcknowledgedSent",
  "Cancelled",
] as const;
export type GmailCustomerUpdateStatus =
  (typeof GMAIL_CUSTOMER_UPDATE_STATUSES)[number];

export interface GmailCustomerUpdatePolicyDto {
  id: string;
  loadId: string;
  gmailConnectionId: string;
  enabled: boolean;
  toAddresses: string[];
  ccAddresses: string[];
  intervalMinutes: GmailCustomerUpdateInterval;
  inTransitOnly: boolean;
  suppressWhenDelayed: boolean;
  includeLatestGps: boolean;
  attachRateConfirmations: boolean;
  nextRunAt: string | null;
  attentionCode: string | null;
  attentionAt: string | null;
  settingsVersion: number;
  updatedAt: string;
}

export interface GmailCustomerUpdateDeliveryDto {
  id: string;
  gmailConnectionId: string;
  gmailConnectionEmail: string;
  status: GmailCustomerUpdateStatus;
  scheduledFor: string;
  toAddresses: string[];
  ccAddresses: string[];
  subject: string;
  body: string;
  sourceCheckinAt: string | null;
  attachmentCount: number;
  attempts: number;
  lastErrorCode: string | null;
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  sentAt: string | null;
  resolution: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface GmailCustomerUpdateWorkspaceDto {
  policy: GmailCustomerUpdatePolicyDto | null;
  deliveries: GmailCustomerUpdateDeliveryDto[];
}
