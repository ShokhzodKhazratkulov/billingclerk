/**
 * Client-safe links from an AuditLog entity to the product surface that owns it.
 *
 * Audit entity ids are already part of the narrow Jobs Activity response. This
 * module only turns the closed, known entity vocabulary into same-origin links;
 * unknown entity types deliberately stay unlinked instead of fabricating a
 * route. Keep this ZERO-server-import because JobsRecordedActivity is a client
 * component (C-8).
 */

export interface AuditActivitySourceInput {
  action?: string | null;
  entityType: string | null;
  entityId: string | null;
}

export interface AuditActivitySourceLink {
  href: string;
  label: string;
}

function withId(path: string, key: string, id: string): string {
  return `${path}?${key}=${encodeURIComponent(id)}`;
}

/** Return the most specific product-owned source surface that can truthfully be
 * addressed from the AuditLog's entityType/entityId pair alone. */
export function auditActivitySourceLink(
  entry: AuditActivitySourceInput
): AuditActivitySourceLink | null {
  const type = entry.entityType?.trim() ?? "";
  const id = entry.entityId?.trim() ?? "";
  const action = entry.action?.trim().toLowerCase() ?? "";

  if (type === "Load" && id) {
    return { href: withId("/dispatch", "load", id), label: "Open load" };
  }
  if (type === "Claim" && id) {
    return { href: `/claims/${encodeURIComponent(id)}`, label: "Open claim" };
  }
  if (type === "Trip" && id) {
    return { href: withId("/trips", "trip", id), label: "Open Trip" };
  }
  if (
    [
      "TripCompensation",
      "TripOpportunityWatch",
      "TripOpportunityAlert",
      "TripPlanningCandidate",
    ]
      .includes(type) && id
  ) {
    // entityId is the child row, not the Trip id; link to the truthful owning
    // workspace instead of fabricating a deep link with the wrong key.
    return { href: "/trips", label: "Open Trips" };
  }
  if (type === "CodCollection" && id) {
    // CodCollection deliberately uses loadId as its audit entity id.
    return { href: withId("/dispatch", "load", id), label: "Open load" };
  }
  if (type === "Driver" && id) {
    if (action === "driver.delete") {
      return { href: "/drivers", label: "Open Drivers" };
    }
    return { href: withId("/drivers", "driver", id), label: "Open driver" };
  }
  if (type === "Customer" && id) {
    if (action === "customer.delete") {
      return { href: "/customers", label: "Open Contacts" };
    }
    return { href: withId("/customers", "contact", id), label: "Open contact" };
  }
  if (type === "Settlement" && id) {
    // hq is the history table's URL-backed query. It now includes the immutable
    // settlement id, so this lands on the exact Draft/Finalized/Paid/Voided row
    // without pretending every status has a deliverable statement document.
    return { href: withId("/settlements", "hq", id), label: "Open statement" };
  }
  if (type === "LoadInspection" && id) {
    return { href: `/inspections/${encodeURIComponent(id)}`, label: "Open inspection" };
  }
  // R11 (release ← main merge): `/agents` is DELETED — the URL only survives as a
  // 308 bookmark catch in next.config.ts, and a 308 drops the query string a deep
  // link would carry, so `withId("/agents", "item", id)` would have landed on an
  // unfiltered page while claiming to open one task. The live queue is
  // `/decisions` (owner ruling D10 put it at `/inbox`; a 2026-09-10 ruling
  // renamed it and gave `/inbox` to driver messages), which has no per-item
  // URL param (`inbox-surface.tsx` binds view/agent/kind/q only), so the
  // honest link is the surface, not a fabricated row anchor.
  if (
    [
      "InboxItem",
      "InboxCommand",
      "InboxBatch",
      "InboxCheckpoint",
      "InboxSignal",
      "McpInboxProposal",
    ].includes(type)
  ) {
    return { href: "/decisions", label: "Open Decisions" };
  }
  // The pre-R11 spine is FROZEN, not deleted: its rows stay readable through the
  // legacy-decisions archive reader, and they are NOT rows of today's queue.
  if (
    [
      "NeedsAttentionItem",
      "NeedsAttentionItemArchive",
      "AttentionCommand",
      "AttentionCommandArchive",
      "AgentAction",
      "AgentActionArchive",
    ].includes(type)
  ) {
    return { href: "/decisions", label: "Open Decisions" };
  }

  // Child records whose parent id cannot be inferred from entityId still link
  // to their real owning surface. This is intentionally less specific than the
  // cases above, but remains a useful and truthful source link.
  if (
    ["Financials", "OrderFinancials", "Invoice", "InvoicePayment", "RemittanceBatch", "LoadAccessorial"]
      .includes(type)
  ) {
    return { href: "/billing", label: "Open Billing" };
  }
  if (["SettlementLine", "DeductionPlan", "RecurringDeduction", "DriverExpense"].includes(type)) {
    return { href: "/settlements", label: "Open Settlements" };
  }
  if (
    // "DriverDocument" stays in this list even though the client stopped
    // selecting it in release 1 (PR #435) and the table itself was dropped in
    // release 2 (migration 20260829160000): historical AuditLog rows recorded
    // before the drop still carry that entityType and must still resolve to a
    // real link, not a dead one.
    // A submission fence may precede any inspection; its id cannot open an
    // inspection or driver record, so it uses the owning Drivers workspace.
    ["DriverDocument", "PtiPolicyException", "PtiInspection", "PtiDefect", "PtiSubmissionFence", "Truck", "Trailer", "MobileDevice"]
      .includes(type)
  ) {
    return { href: "/drivers", label: "Open Drivers" };
  }
  // Wave D registers. Each links to the surface that truthfully owns the row;
  // a deep link only where the page has a URL-backed row selector.
  if (type === "WorkOrder" && id) {
    return { href: `/fleet?tab=work-orders&wo=${encodeURIComponent(id)}`, label: "Open work order" };
  }
  if (type === "MaintenanceSchedule") {
    // The schedule lives on its unit's Maintenance tab; entityId is the
    // schedule row, not the unit, so the honest link is the workspace.
    return { href: "/fleet", label: "Open Fleet" };
  }
  if (type === "FuelTransaction") {
    return { href: "/fleet?tab=fuel", label: "Open Fuel" };
  }
  if (type === "IftaMileageEntry") {
    return { href: "/fleet?tab=ifta", label: "Open IFTA" };
  }
  if (["DrugAlcoholTest", "DrugAlcoholPoolMembership", "DrugAlcoholRegister"].includes(type)) {
    // SAF-7: the register is admin-only and audits its READS under
    // "DrugAlcoholRegister" (entityId = org); every row links to the page.
    return { href: "/safety/drug-alcohol", label: "Open Drug & alcohol" };
  }
  if (type === "InsurancePolicy") {
    return { href: "/safety/insurance", label: "Open Insurance" };
  }
  if (type === "DriverEscrowAccount") {
    // entityId is the account row; the card lives on the driver's profile,
    // whose selector is the driver id — link the roster, not a wrong deep link.
    return { href: "/drivers", label: "Open Drivers" };
  }
  if (type === "NotificationRule") {
    return { href: "/settings", label: "Open Settings" };
  }
  // SAF-5: every roadside audit row (inspection AND violation actions) is
  // logged with entityType "RoadsideInspection" and the inspection id — the
  // violation id rides inside `changes` — so ONE mapping covers the tree and
  // the link opens the exact drawer (`?inspection=`).
  if (type === "RoadsideInspection" && id) {
    return { href: withId("/safety/roadside", "inspection", id), label: "Open inspection" };
  }
  // SAF-6: every accident writer audits against the register row so activity
  // opens the exact drawer rather than a generic safety landing page.
  if (type === "Accident" && id) {
    return { href: withId("/safety/accidents", "accident", id), label: "Open accident" };
  }
  // ComplianceDoc/ComplianceDocVersion (FND-1) can be a Driver's DQ file OR an
  // Org's company document — entityType alone cannot tell them apart. Both
  // route here: /compliance has a Drivers tab (D5/L4-F5) reachable for the
  // driver case, and the Company tab for the Org case.
  if (["ComplianceDoc", "ComplianceDocVersion"].includes(type)) {
    return { href: "/compliance", label: "Open Compliance" };
  }
  if (
    ["GmailConnection", "GmailThread", "GmailMessage", "BrokerReply", "GmailCustomerUpdateDelivery"]
      .includes(type)
  ) {
    return { href: "/emails", label: "Open Emails" };
  }
  if (["PaymentEvidence", "ReconDocument"].includes(type)) {
    // R12 gave the reconciliation evidence backlog its own surface.
    return { href: "/decisions/evidence", label: "Open Evidence" };
  }
  if (["IngestionJob", "Document"].includes(type)) {
    return { href: "/jobs?tab=jobs", label: "Open Jobs" };
  }
  if (type === "ReportTemplate") {
    return { href: "/reports", label: "Open Reports" };
  }
  if (
    [
      "Order",
      "LoadWorkflow",
      "LoadException",
      "DriverLocationShare",
      "StopExperienceFeedback",
      "OperationsConversation",
    ].includes(type)
  ) {
    return { href: "/dispatch", label: "Open Dispatch" };
  }
  if (
    [
      "Org",
      "Organization",
      "OrgConfig",
      "AppConfig",
      "UserOrganization",
      "Invitation",
      "McpGrant",
      "DriverCompensationPolicy",
      "Factor",
    ].includes(type)
  ) {
    return { href: "/settings", label: "Open Settings" };
  }

  return null;
}
