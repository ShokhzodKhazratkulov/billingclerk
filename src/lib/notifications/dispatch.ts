import "server-only";
/**
 * The notification dispatcher (FND-2): one run per org, called by
 * /api/cron/notifications. Composes the three attention authorities, folds
 * them into events (events.ts), CLAIMS each event (write.ts — the marker is
 * written before any send: a duplicate alert is worse than a missed one),
 * then sends ONE digest email per run to the org's owners/admins when the
 * email channel is on and delivery is configured, and records the outcome
 * on the delivery rows so the deciding fact is visible in the app.
 *
 * listExpiringDocuments opens its own withOrg; it is awaited BEFORE this
 * run's transaction so two transactions never nest on one request.
 */
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { complianceLabel } from "@/lib/compliance/catalog";
import { emailDeliveryReadiness, sendEmail } from "@/lib/email";
import { listSchedules } from "@/lib/maintenance/schedules-read";
import { serviceLabel } from "@/lib/maintenance/service-catalog";
import { listPolicies } from "@/lib/insurance/read";
import { COVERAGE_KIND_LABELS, isCoverageKind } from "@/lib/insurance/vocabulary";
import { deriveEvents, digestEmail, type ComplianceFeedRow, type InsuranceFeedRow, type MaintenanceFeedRow, type NotificationEvent } from "./events";
import { alertRecipients, readRules } from "./read";
import { activeLeadDays } from "./rules";
import { claimDelivery, recordEmailOutcome } from "./write";
import type { EmailStatus } from "./vocabulary";

export interface OrgDispatchResult {
  orgId: string;
  events: number;
  claimed: number;
  emailStatus: EmailStatus | "none";
  recipients: number;
  error?: boolean;
}

export async function dispatchForOrg(orgId: string, now: Date = new Date()): Promise<OrgDispatchResult> {
  // Compliance feed first (its own withOrg), widest lead so every rule can see its rows.
  const rulesPeek = await withOrg(orgId, (tx) => readRules(tx, orgId));
  const widest = Math.max(0, ...activeLeadDays(rulesPeek, "compliance-expiring"));
  const expiring = await listExpiringDocuments(orgId, { days: widest, includeInactive: false, scope: "window", now });
  const compliance: ComplianceFeedRow[] = expiring.rows.map((r) => ({
    versionId: r.versionId, subjectName: r.subjectName, category: r.category, categoryLabel: complianceLabel(r.subjectType, r.category) ?? r.category, expirationDate: r.expirationDate, daysLeft: r.daysLeft,
  }));

  const readiness = emailDeliveryReadiness(orgId);
  const emailOff = !readiness.ready && readiness.code === "EMAIL_DISABLED_FOR_ORG";
  const claimedInRun = await withOrg(orgId, async (tx) => {
    const [rules, schedules, policies, recipients, org] = await Promise.all([
      readRules(tx, orgId),
      listSchedules(tx, orgId, { includeInactive: false }, now),
      listPolicies(tx, orgId, { includeEnded: true }, now),
      alertRecipients(tx, orgId),
      tx.organization.findFirst({ where: { id: orgId }, select: { name: true } }),
    ]);
    const maintenance: MaintenanceFeedRow[] = schedules.map((s) => ({
      scheduleId: s.id,
      unitLabel: s.truck ? `Truck ${s.truck.unitNumber}` : `Trailer ${s.trailer?.unitNumber ?? ""}`,
      unitHref: s.truck ? `/fleet/truck/${encodeURIComponent(s.truck.id)}?tab=maintenance` : `/fleet/trailer/${encodeURIComponent(s.trailer?.id ?? "")}?tab=maintenance`,
      serviceLabel: serviceLabel(s.serviceKey), state: s.status.state, daysRemaining: s.status.daysRemaining, milesRemaining: s.status.milesRemaining,
    }));
    const insurance: InsuranceFeedRow[] = policies.items.map((p) => ({
      policyId: p.id, coverageLabel: isCoverageKind(p.coverageKind) ? COVERAGE_KIND_LABELS[p.coverageKind] : p.coverageKind, insurerName: p.insurerName, policyNumber: p.policyNumber,
      expiresOn: p.expiresOn.toISOString().slice(0, 10), daysLeft: p.status.daysLeft ?? Number.POSITIVE_INFINITY, cancelled: p.status.state === "cancelled", future: p.status.state === "future",
    }));
    const events = deriveEvents({ rules, compliance, maintenance, insurance });
    const claimed: { event: NotificationEvent; id: string }[] = [];
    for (const event of events) {
      const wantsEmail = event.channels.includes("email");
      const status: EmailStatus = !wantsEmail || emailOff ? "off" : !readiness.ready ? "skipped-not-configured" : recipients.length === 0 ? "no-recipients" : "pending";
      const claim = await claimDelivery(tx, orgId, event, status);
      if (claim.claimed && claim.id) claimed.push({ event, id: claim.id });
    }
    return { events: events.length, claimed, recipients, orgName: org?.name ?? "Haulspan", ready: readiness.ready };
  });

  const toEmail = claimedInRun.claimed.filter((c) => c.event.channels.includes("email"));
  let emailStatus: EmailStatus | "none" = "none";
  if (toEmail.length > 0) {
    if (emailOff) emailStatus = "off";
    else if (!claimedInRun.ready) emailStatus = "skipped-not-configured";
    else if (claimedInRun.recipients.length === 0) emailStatus = "no-recipients";
    else {
      const { subject, body, html } = digestEmail(claimedInRun.orgName, toEmail.map((c) => c.event));
      const results = await Promise.all(claimedInRun.recipients.map((to) => sendEmail(to, subject, body, { orgId, html })));
      emailStatus = results.every((r) => r.ok) ? "sent" : "failed";
      await withOrg(orgId, (tx) => recordEmailOutcome(tx, orgId, toEmail.map((c) => c.id), emailStatus as EmailStatus, claimedInRun.recipients.length));
    }
  }
  return { orgId, events: claimedInRun.events, claimed: claimedInRun.claimed.length, emailStatus, recipients: claimedInRun.recipients.length };
}

export async function dispatchAllOrgs(now: Date = new Date()): Promise<OrgDispatchResult[]> {
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const out: OrgDispatchResult[] = [];
  for (const { id } of orgs) {
    try { out.push(await dispatchForOrg(id, now)); }
    catch (error) { const { captureError } = await import("@/lib/observe"); captureError(error, { scope: "cron.notifications.org", extra: { orgId: id } }); out.push({ orgId: id, events: 0, claimed: 0, emailStatus: "none", recipients: 0, error: true }); }
  }
  return out;
}
