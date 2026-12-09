/**
 * Client-safe declarations for the reconciliation action family. Split from
 * `catalog.ts` at the repository's LOC ceiling; this module still declares only
 * WHAT each action is. Server handlers remain in `./handlers/*`.
 */
import type { InboxItemState } from "../contract";
import type { InboxActionDefinition } from "./catalog";
import type { InboxInvalidationTarget } from "./catalog-laws";
import {
  bookOverPayArgsSchema,
  bookPaymentArgsSchema,
  bookShortPayArgsSchema,
  classifyNotBillingArgsSchema,
  linkPayerArgsSchema,
  retryParseArgsSchema,
} from "./catalog-schemas";

const DECIDABLE: readonly InboxItemState[] = ["Open", "Escalated", "Blocked"];
const BOOK_MUTATES = ["Financials", "PaymentEvidence"] as const;
const BOOK_INVALIDATES: readonly InboxInvalidationTarget[] = [
  "inbox",
  "inbox:count",
  "inbox:detail",
  "loads",
  "recon-evidence",
];
const EVIDENCE_INVALIDATES: readonly InboxInvalidationTarget[] = [
  "inbox",
  "inbox:count",
  "inbox:detail",
  "recon-evidence",
];

export const RECON_ACTION_DEFINITIONS: readonly InboxActionDefinition[] = [
  {
    id: "recon.book_payment",
    version: 1,
    label: "Mark paid",
    description:
      "Mark the matched invoice Paid for the amount the payer's remittance named. " +
      "The match is re-derived live before anything is written.",
    input: bookPaymentArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: true,
    mutates: [...BOOK_MUTATES],
    appliesToKinds: ["recon_mark_paid"],
    bulkEligible: true,
    reversible: false,
    compensatingActionId: null,
    invalidates: BOOK_INVALIDATES,
    fromStates: DECIDABLE,
  },
  {
    id: "recon.book_short_pay",
    version: 1,
    label: "Record short payment",
    description:
      "Book the amount actually received and write the shortfall off with a stated reason. " +
      "The received amount is never rounded up to the invoice.",
    input: bookShortPayArgsSchema,
    reasonField: "writeOffReason",
    reasonPrompt: "Why is the remaining balance being written off?",
    reasonMinLength: 8,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: true,
    mutates: [...BOOK_MUTATES],
    appliesToKinds: ["recon_short_pay"],
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: BOOK_INVALIDATES,
    fromStates: DECIDABLE,
  },
  {
    id: "recon.book_over_pay",
    version: 1,
    label: "Record overpayment",
    description:
      "Record the full amount received, including the excess over the invoice. " +
      "The surplus is recorded as a credit, never clamped down to the invoice.",
    input: bookOverPayArgsSchema,
    reasonField: "creditNote",
    reasonPrompt: "How should the excess payment be recorded?",
    reasonMinLength: 8,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: true,
    mutates: [...BOOK_MUTATES],
    appliesToKinds: ["recon_over_pay"],
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: BOOK_INVALIDATES,
    fromStates: DECIDABLE,
  },
  {
    id: "recon.link_payer_and_rematch",
    version: 1,
    label: "Link payer and re-match",
    description: "Teach this payer name, then immediately re-run the match. Moves no money.",
    input: linkPayerArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    connectorInputFields: [
      {
        name: "customerId",
        type: "string",
        required: false,
        maxLength: 60,
        selection: "suggested_customer",
        description:
          "Exact Haulspan customer ID to associate with this payer. Required when the finding has no customer already attached.",
        itemFallback: "customerId",
      },
    ],
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["CustomerPayerAlias", "PaymentEvidence"],
    appliesToKinds: ["recon_ambiguous"],
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: EVIDENCE_INVALIDATES,
    fromStates: DECIDABLE,
  },
  {
    id: "recon.classify_not_billing",
    version: 1,
    label: "Not a Billing item",
    description:
      "Archive this unmatched payment evidence as unrelated to Billing and close its card. " +
      "No invoice or payment is changed.",
    input: classifyNotBillingArgsSchema,
    reasonField: "reason",
    reasonPrompt: "Why is this not a Billing item? This note stays with the decision.",
    reasonMinLength: 8,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["PaymentEvidence"],
    appliesToKinds: ["recon_unmatched"],
    bulkEligible: false,
    reversible: false,
    compensatingActionId: null,
    invalidates: EVIDENCE_INVALIDATES,
    fromStates: DECIDABLE,
  },
  {
    id: "recon.retry_parse",
    version: 1,
    label: "Re-read source",
    description:
      "Re-run the deterministic adapters over this row's preserved source text. " +
      "Records what they yield; never rewrites an amount on its own.",
    input: retryParseArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["PaymentEvidence"],
    appliesToKinds: ["recon_unmatched", "recon_needs_review"],
    bulkEligible: false,
    reversible: true,
    compensatingActionId: null,
    invalidates: EVIDENCE_INVALIDATES,
    fromStates: DECIDABLE,
  },
  {
    id: "recon.retry_parse_sender",
    version: 1,
    label: "Re-read this payer's sources",
    description:
      "Re-run the adapters over every open exception row from the same payer. " +
      "Bounded, and it rewrites no amounts.",
    input: retryParseArgsSchema,
    reasonField: null,
    reasonPrompt: null,
    reasonMinLength: null,
    defaultArgs: {},
    requiredRoles: ["owner", "admin"],
    effectClass: "local",
    mutatesMoney: false,
    mutates: ["PaymentEvidence"],
    appliesToKinds: ["recon_unmatched", "recon_needs_review"],
    bulkEligible: false,
    reversible: true,
    compensatingActionId: null,
    invalidates: EVIDENCE_INVALIDATES,
    fromStates: DECIDABLE,
  },
];
