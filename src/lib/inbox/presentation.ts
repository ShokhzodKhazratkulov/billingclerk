import type { InboxItemKind } from "./contract";
import type { ExposureBasis } from "./list-types";

export interface InboxKindPresentation {
  title: string;
  eyebrow: string;
}
export const INBOX_KIND_PRESENTATION: Record<InboxItemKind, InboxKindPresentation> = {
  recon_mark_paid: { title: "Payment ready to post", eyebrow: "Cash application" },
  recon_short_pay: { title: "Short payment needs a decision", eyebrow: "Cash exception" },
  recon_over_pay: { title: "Overpayment needs a decision", eyebrow: "Cash exception" },
  recon_already_paid: { title: "Payment points to a paid invoice", eyebrow: "Duplicate check" },
  recon_ambiguous: { title: "Payment has more than one plausible match", eyebrow: "Match review" },
  recon_unmatched: { title: "Payment has no invoice match", eyebrow: "Match review" },
  recon_needs_review: { title: "Collected evidence yielded no payment line", eyebrow: "Intake review" },
  verify_gross_mismatch: { title: "Billing amount differs from the rate confirmation", eyebrow: "Billing check" },
  verify_no_doc: { title: "Rate confirmation is missing before invoicing", eyebrow: "Billing support" },
  verify_post_doc_drift: { title: "Billing amount changed after the rate confirmation", eyebrow: "Billing change" },
  verify_vin_mismatch: { title: "VIN differs from the rate confirmation", eyebrow: "Load identity" },
  verify_route_mismatch: { title: "Route differs from the rate confirmation", eyebrow: "Load route" },
  verify_parse_unconfirmed: { title: "Document extraction could not be verified", eyebrow: "Document check" },
  ar_dunning_draft: { title: "Invoice follow-up is ready", eyebrow: "Accounts receivable" },
  ar_reply_triage: { title: "Broker reply needs a billing decision", eyebrow: "Reply triage" },
  pipeline_alarm: { title: "A scheduled system check needs attention", eyebrow: "System health" },
};

/** Only known stream keys become operator copy. Unknown keys stay generic rather
 * than exposing an internal identifier or guessing which integration failed. */
const PIPELINE_STREAM_LABELS: Readonly<Record<string, string>> = {
  "agent_run.ar-collections": "Collections check",
  "agent_run.reconciliation": "Payment matching check",
  "agent_run.money-verify": "Load and billing check",
  "graph_schedule.recon-sweep": "Payment matching schedule",
  "graph_schedule.verify-sweep": "Load and billing schedule",
  "capability.gmail": "Gmail connection",
  "capability.openrouter": "Inbox AI service",
  gmail_ingest: "Gmail intake",
  evidence_extract: "Payment evidence extraction",
  command_write: "Inbox actions",
};

function pipelineStreamLabel(entityId: string | undefined): string | null {
  return entityId && Object.hasOwn(PIPELINE_STREAM_LABELS, entityId)
    ? PIPELINE_STREAM_LABELS[entityId]
    : null;
}

export function inboxKindPresentation(kind: string, entityId?: string): InboxKindPresentation {
  if (kind === "pipeline_alarm") {
    const stream = pipelineStreamLabel(entityId);
    if (stream) return { title: `${stream} needs attention`, eyebrow: "System health" };
  }
  return (
    INBOX_KIND_PRESENTATION[kind as InboxItemKind] ?? {
      title: kind.replaceAll("_", " "),
      eyebrow: "Decision",
    }
  );
}

export function inboxAgentLabel(agent: string): string {
  switch (agent) {
    case "recon":
      return "Payment matching";
    case "verify":
      return "Load & billing checks";
    case "ar":
      return "Collections";
    case "watch":
      return "System health";
    default:
      return agent;
  }
}

export function inboxEntityLabel(entityType: string, entityId?: string): string {
  if (entityType === "PipelineStream") {
    return pipelineStreamLabel(entityId) ?? "System check";
  }
  switch (entityType) {
    case "Load":
      return "Billing load";
    case "PaymentEvidence":
    case "payment-evidence":
      return "Payment evidence";
    case "Document":
      return "Source document";
    case "Customer":
      return "Customer account";
    case "BrokerReply":
      return "Broker reply";
    case "Organization":
      return "Organization";
    default:
      return "Linked record";
  }
}

export function inboxAutomationCopy(sourceAgent: string): string {
  switch (sourceAgent) {
    case "recon":
      return "Payment matching rechecks the payer, reference, amount, and invoice. This closes only after current records prove the issue is gone.";
    case "verify":
      return "Load and billing checks compare the current order with its source documents. A later confirmed change can clear or reopen this work.";
    case "ar":
      return "Collections rechecks invoice and broker status. Paid or no-longer-collectible work clears from current Billing records.";
    case "watch":
      return "System health clears this alert only after the scheduled check records a healthy result.";
    default:
      return "Current source facts keep this work up to date; a missing check is never treated as proof that the issue is gone.";
  }
}

export function inboxExposureBasisLabel(basis: ExposureBasis): string {
  switch (basis) {
    case "evidence":
      return "Payment evidence";
    case "invoice":
      return "Invoice balance";
    case "estimate":
      return "Estimated exposure";
    case "sum":
      return "Multi-invoice total";
    case "none":
      return "Unclassified exposure";
  }
}
