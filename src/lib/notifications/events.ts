/**
 * Event derivation (FND-2) — PURE, ZERO-SERVER-IMPORT. Given the effective
 * rules and the three attention feeds (already computed by their OWN
 * authorities: compliance-expiring.ts, schedules-derive.ts, insurance
 * derive.ts — nothing is re-derived here), produce one event per
 * (kind, subject, leadDays) whose threshold has been crossed. The
 * dispatcher claims each against NotificationDelivery; a subject that
 * crossed 30 and 7 in one run yields two events the first time and none
 * after, which is the intended "fire once per threshold".
 */
import { activeLeadDays, channelsFor, type RuleLike } from "./rules";
import type { LeadDays, NotificationChannel, NotificationKind } from "./vocabulary";
import { buildEmailContent } from "@/lib/email-content";
import { PUBLIC_INFORMATION } from "@/brand/public-information";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

export interface NotificationEvent {
  kind: NotificationKind;
  subjectKey: string;
  leadDays: LeadDays;
  channels: NotificationChannel[];
  title: string;
  body: string;
  href: string;
}

export interface ComplianceFeedRow { versionId: string; subjectName: string; category: string; categoryLabel: string; expirationDate: string; daysLeft: number }
export interface MaintenanceFeedRow { scheduleId: string; unitLabel: string; unitHref: string; serviceLabel: string; state: "overdue" | "due-soon" | "ok" | "unknown"; daysRemaining: number | null; milesRemaining: number | null }
export interface InsuranceFeedRow { policyId: string; coverageLabel: string; insurerName: string; policyNumber: string; expiresOn: string; daysLeft: number; cancelled: boolean; future: boolean }

const ago = (n: number) => (n < 0 ? `${-n} day${n === -1 ? "" : "s"} overdue` : n === 0 ? "due today" : `due in ${n} day${n === 1 ? "" : "s"}`);

export function deriveEvents(input: { rules: readonly RuleLike[]; compliance: readonly ComplianceFeedRow[]; maintenance: readonly MaintenanceFeedRow[]; insurance: readonly InsuranceFeedRow[] }): NotificationEvent[] {
  const events: NotificationEvent[] = [];
  const push = (kind: NotificationKind, subjectKey: string, leadDays: LeadDays, title: string, body: string, href: string) => {
    const channels = channelsFor(input.rules, kind, leadDays);
    if (channels.length === 0) return;
    events.push({ kind, subjectKey, leadDays, channels, title, body, href });
  };

  for (const L of activeLeadDays(input.rules, "compliance-expiring")) {
    for (const row of input.compliance) {
      if (row.daysLeft > L) continue;
      push("compliance-expiring", row.versionId, L, `${row.categoryLabel} — ${row.subjectName}`, `${row.categoryLabel} for ${row.subjectName} expires ${row.expirationDate} (${ago(row.daysLeft)}).`, "/compliance?tab=expiring");
    }
  }
  for (const L of activeLeadDays(input.rules, "maintenance-due")) {
    for (const row of input.maintenance) {
      const crossed = row.daysRemaining !== null ? row.daysRemaining <= L : row.state === "overdue" || (row.state === "due-soon" && L === Math.min(...activeLeadDays(input.rules, "maintenance-due")));
      if (!crossed) continue;
      const when = row.daysRemaining !== null ? ago(row.daysRemaining) : row.milesRemaining !== null ? (row.milesRemaining < 0 ? `${-row.milesRemaining} mi overdue` : `due in ${row.milesRemaining} mi`) : row.state;
      push("maintenance-due", row.scheduleId, L, `${row.serviceLabel} — ${row.unitLabel}`, `${row.serviceLabel} on ${row.unitLabel} is ${when}.`, row.unitHref);
    }
  }
  for (const L of activeLeadDays(input.rules, "insurance-expiring")) {
    for (const row of input.insurance) {
      if (row.cancelled || row.future || row.daysLeft > L) continue;
      push("insurance-expiring", row.policyId, L, `${row.coverageLabel} — ${row.insurerName}`, `${row.coverageLabel} policy ${row.policyNumber} (${row.insurerName}) expires ${row.expiresOn} (${ago(row.daysLeft)}).`, "/safety/insurance");
    }
  }
  return events;
}

/** One digest email per run: subject + plain body, subjects listed once. */
export function digestEmail(orgName: string, events: readonly NotificationEvent[]) {
  const seen = new Map<string, NotificationEvent>();
  for (const e of events) if (e.channels.includes("email") && !seen.has(`${e.kind}:${e.subjectKey}`)) seen.set(`${e.kind}:${e.subjectKey}`, e);
  const rows = [...seen.values()];
  const subject = `${orgName}: ${rows.length} item${rows.length === 1 ? "" : "s"} need${rows.length === 1 ? "s" : ""} attention`;
  return buildEmailContent({
    subject,
    title: "Your attention is needed",
    preview: subject,
    blocks: [
      { kind: "paragraph", text: `${orgName} has ${rows.length} item${rows.length === 1 ? "" : "s"} to review:` },
      { kind: "list", items: rows.map((row) => row.body) },
      { kind: "action", label: `Open ${HAULSPAN_IDENTITY.webProductName}`, url: PUBLIC_INFORMATION.origin },
      { kind: "note", text: `Sign in and select ${orgName} to review these alerts. You can manage email alerts in Settings → Notifications.` },
    ],
  });
}
