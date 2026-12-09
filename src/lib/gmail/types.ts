/**
 * Client-safe Gmail workspace vocabulary. This file must remain free of db,
 * crypto, Google transport, and model-provider imports (C-8).
 */

import { OFFICE_ROLES } from "@/lib/office-access";

export const GMAIL_VIEW_ROLES = OFFICE_ROLES;
export const GMAIL_SEND_ROLES = ["owner", "admin", "dispatcher", "accountant"] as const;
export const GMAIL_MANAGE_ROLES = ["owner", "admin"] as const;

export const GMAIL_CONNECTION_STATUSES = {
  CONNECTING: "Connecting",
  ACTIVE: "Active",
  REAUTH_REQUIRED: "ReauthRequired",
  REVOKED: "Revoked",
  ERROR: "Error",
} as const;

export type GmailConnectionStatus =
  (typeof GMAIL_CONNECTION_STATUSES)[keyof typeof GMAIL_CONNECTION_STATUSES];

export const GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE =
  "classification_partial_failure";
export const GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE =
  "gmail_history_gap_unverifiable";

export const GMAIL_INPUT_LIMITS = {
  id: 200,
  emailAddress: 320,
  recipientsPerField: 25,
  subject: 998,
  body: 100_000,
  bodyHtml: 200_000,
  inReplyTo: 1_000,
  references: 4_000,
  searchQuery: 500,
  labelId: 200,
  pageToken: 1_000,
  syncContinuation: 4_096,
  aiPrompt: 2_000,
  attachmentName: 180,
  attachmentsPerMessage: 5,
  attachmentBytes: 2_000_000,
  attachmentTotalBytes: 3_000_000,
} as const;

export const GMAIL_SEND_MODES = [
  "New",
  "Reply",
  "ReplyAll",
  "Forward",
] as const;

export type GmailSendMode = (typeof GMAIL_SEND_MODES)[number];

export const GMAIL_ACCESS_MODES = [
  "Everyone",
  "Roles",
  "Users",
  "Private",
] as const;

export type GmailAccessMode = (typeof GMAIL_ACCESS_MODES)[number];

export const GMAIL_INTAKE_MODES = ["AllExcept", "OnlySelected"] as const;
export type GmailIntakeMode = (typeof GMAIL_INTAKE_MODES)[number];

export const GMAIL_SEND_CONFIRMATION_MODES = [
  "Never",
  "Replies",
  "Always",
] as const;
export type GmailSendConfirmationMode =
  (typeof GMAIL_SEND_CONFIRMATION_MODES)[number];

export const GMAIL_REPLY_CC_MODES = ["Never", "Ask", "Always"] as const;
export type GmailReplyCcMode = (typeof GMAIL_REPLY_CC_MODES)[number];

export const GMAIL_CATEGORIES = [
  "billing",
  "load-offers",
  "rate-confirmations",
  "dispatch",
  "customer-updates",
  "pod-bol",
  "claims",
  "driver",
  "other",
  "ai-review",
] as const;

export type GmailCategory = (typeof GMAIL_CATEGORIES)[number];

export const GMAIL_CATEGORY_NAMES: Record<GmailCategory, string> = {
  billing: "Billing",
  "load-offers": "Load Offers",
  "rate-confirmations": "Rate Confirmations",
  dispatch: "Dispatch",
  "customer-updates": "Customer Updates",
  "pod-bol": "POD & BOL",
  claims: "Claims",
  driver: "Driver",
  other: "Other",
  "ai-review": "AI Review",
};

export const GMAIL_LABEL_PREFIX = "BillingClerk/";

export const GMAIL_CATEGORY_LABELS = Object.fromEntries(
  GMAIL_CATEGORIES.map((category) => [
    category,
    `${GMAIL_LABEL_PREFIX}${GMAIL_CATEGORY_NAMES[category]}`,
  ])
) as Record<GmailCategory, string>;

export interface GmailConnectionSummary {
  id: string;
  emailAddress: string;
  status: GmailConnectionStatus;
  scopes: string[];
  signatureEnabled: boolean;
  signatureOnNew: boolean;
  signatureOnReply: boolean;
  sendConfirmationMode: GmailSendConfirmationMode;
  replyCcMode: GmailReplyCcMode;
  lastSyncAt: string | null;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  failedClassificationCount: number;
  connectedAt: string;
  accessMode: GmailAccessMode;
  canView: boolean;
  canSend: boolean;
  canManage: boolean;
}

export interface GmailLabelSummary {
  id: string;
  name: string;
  type: "system" | "user";
  messagesTotal: number;
  messagesUnread: number;
}

export interface GmailThreadSummary {
  id: string;
  subject: string;
  from: string;
  snippet: string;
  date: string | null;
  labelIds: string[];
  messageCount: number;
  unread: boolean;
  category: GmailCategory | null;
}

export interface GmailThreadPage {
  threads: GmailThreadSummary[];
  nextPageToken: string | null;
  resultSizeEstimate: number;
  failedThreadCount: number;
}

export interface GmailAttachmentSummary {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface GmailMessageDetail {
  id: string;
  threadId: string;
  from: string;
  replyTo: string | null;
  to: string;
  cc: string;
  subject: string;
  date: string | null;
  messageId: string | null;
  references: string | null;
  bodyText: string;
  /** Server-sanitized incoming HTML. Null means render bodyText instead. */
  bodyHtml: string | null;
  labelIds: string[];
  attachments: GmailAttachmentSummary[];
  readBy: GmailReadReceiptSummary[];
}

export interface GmailThreadDetail {
  id: string;
  messages: GmailMessageDetail[];
  truncated: boolean;
  omittedMessageCount: number;
}

export interface GmailReadReceiptSummary {
  userId: string;
  name: string | null;
  email: string;
  readAt: string;
}

export interface GmailSyncResult {
  connectionId: string;
  scanned: number;
  classified: number;
  review: number;
  skipped: number;
  failed: number;
  /** True when a nonterminal claim or bounded Gmail page remains. */
  hasMore: boolean;
  /** Opaque, integrity-bound token for the next manual sweep; null when done. */
  continuation: string | null;
}

export interface GmailReplySuggestion {
  id: string;
  label: string;
  tone: "concise" | "professional" | "warm";
  body: string;
}

export interface GmailThreadAssist {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  /** Best-effort drafts. A valid summary remains usable if a draft is malformed. */
  suggestions: GmailReplySuggestion[];
}

export interface GmailThreadAnalysis {
  overview: string;
  priority: "low" | "medium" | "high" | "urgent";
  sentiment: "positive" | "neutral" | "negative" | "mixed";
  actionItems: string[];
  risks: string[];
}

export interface GmailAiDialogue {
  answer: string;
  suggestedActions: string[];
}

export interface GmailCustomerUpdateDraft {
  subject: string;
  body: string;
  needsInput: string[];
}

export interface GmailDocumentAudit {
  summary: string;
  documentType: string;
  findings: string[];
  missingItems: string[];
  risks: string[];
  confidence: number;
}

export interface GmailPolishSuggestion {
  id: string;
  label: string;
  tone: "concise" | "professional" | "warm";
  subject: string | null;
  body: string;
}

export type GmailPolishSuggestions =
  | [GmailPolishSuggestion, GmailPolishSuggestion]
  | [
      GmailPolishSuggestion,
      GmailPolishSuggestion,
      GmailPolishSuggestion,
    ];

export interface GmailPolishResult {
  suggestions: GmailPolishSuggestions;
}

export type GmailAiActionResult =
  | { action: "thread-assist"; result: GmailThreadAssist }
  | { action: "analyze"; result: GmailThreadAnalysis }
  | { action: "dialogue"; result: GmailAiDialogue }
  | { action: "customer-update"; result: GmailCustomerUpdateDraft }
  | { action: "document-audit"; result: GmailDocumentAudit }
  | { action: "polish"; result: GmailPolishResult };
