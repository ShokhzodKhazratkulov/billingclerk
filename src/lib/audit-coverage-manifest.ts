import { DRIVER_WORKFLOW_AUDIT_CLASSIFICATIONS } from "./audit-coverage-driver-workflow";
/** Machine-checked coverage for operator-mutation blind spots. This is a ratchet
 * for routes whose missing receipts were measured: deleting their handler,
 * bridge, action, or expected writer fails audit-coverage-manifest.test.ts;
 * behavioral tests still prove writer/transaction coupling. */
import { TRIP_COMPENSATION_AUDIT_COVERAGE } from "./audit-coverage-trip-compensation";
import { TRIP_NON_DIRECT_AUDIT_CLASSIFICATIONS } from "./audit-coverage-trip-non-direct";
import { TRIP_OPPORTUNITY_WATCH_AUDIT_COVERAGE } from "./audit-coverage-trip-opportunity-watch";
import { IDENTITY_NON_DIRECT_AUDIT_CLASSIFICATIONS } from "./audit-coverage-identity-non-direct";
import { TRIP_PLANNING_CANDIDATE_AUDIT_COVERAGE } from "./audit-coverage-trip-planning-candidate";
import { CLAIMS_NON_DIRECT_AUDIT_CLASSIFICATIONS } from "./audit-coverage-claims-non-direct";
import { ACCIDENTS_NON_DIRECT_AUDIT_CLASSIFICATIONS } from "./audit-coverage-accidents-non-direct";
import { FACTORING_AUDIT_COVERAGE } from "./audit-coverage-factoring";
import { OPERATIONS_INBOX_NON_DIRECT_AUDIT_CLASSIFICATIONS } from "./audit-coverage-operations-inbox-non-direct";
import { PTI_NON_DIRECT_AUDIT_CLASSIFICATIONS } from "./audit-coverage-pti-non-direct";
export const OPERATOR_AUDIT_COVERAGE = [
  {
    route: "POST /api/drivers",
    routeFile: "src/app/api/drivers/route.ts",
    method: "POST",
    auditOwnerFile: "src/app/api/drivers/route.ts",
    action: "driver.create",
    writer: "logActionCritical",
  },
  {
    route: "PUT /api/drivers",
    routeFile: "src/app/api/drivers/route.ts",
    method: "PUT",
    auditOwnerFile: "src/app/api/drivers/route.ts",
    action: "driver.update",
    writer: "logActionCritical",
  },
  {
    route: "DELETE /api/drivers",
    routeFile: "src/app/api/drivers/route.ts",
    method: "DELETE",
    auditOwnerFile: "src/app/api/drivers/route.ts",
    action: "driver.delete",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/upload",
    routeFile: "src/app/api/upload/route.ts",
    method: "POST",
    auditOwnerFile: "src/app/api/upload/route.ts",
    action: "document.webUpload.persist",
    writer: "logAction",
  },
  {
    route: "PATCH /api/delivery-prefs",
    routeFile: "src/app/api/delivery-prefs/route.ts",
    method: "PATCH",
    auditOwnerFile: "src/app/api/delivery-prefs/route.ts",
    action: "settings.deliveryPreference.update",
    writer: "logAction",
  },
  {
    route: "POST /api/mcp/grants/consent (accept)",
    routeFile: "src/app/api/mcp/grants/consent/route.ts",
    method: "POST",
    routeBridge: "acceptMcpConsent",
    auditOwnerFile: "src/lib/mcp/consent.ts",
    action: "mcp.grant.consent.accept",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/report-templates",
    routeFile: "src/app/api/report-templates/route.ts",
    method: "POST",
    auditOwnerFile: "src/app/api/report-templates/route.ts",
    action: "reportTemplate.save",
    writer: "logAction",
  },
  {
    route: "DELETE /api/report-templates",
    routeFile: "src/app/api/report-templates/route.ts",
    method: "DELETE",
    auditOwnerFile: "src/app/api/report-templates/route.ts",
    action: "reportTemplate.delete",
    writer: "logAction",
  },
  // R11 DELETED `POST /api/needs-attention/[id]/refresh` with the legacy queue's
  // route, handler and `src/lib/needs-attention/refresh.ts`. Its entry is REMOVED
  // rather than repointed: the new spine has no per-item refresh command (an item
  // is re-derived by its producer, not refreshed by a human), so there is no
  // successor route this receipt could honestly describe.
  {
    route: "POST /api/gmail/sync",
    routeFile: "src/app/api/gmail/sync/route.ts",
    method: "POST",
    auditOwnerFile: "src/app/api/gmail/sync/route.ts",
    action: "gmail.sync.manual",
    writer: "logAction",
  },
  {
    route: "POST /api/gmail/threads/viewed",
    routeFile: "src/app/api/gmail/threads/viewed/route.ts",
    method: "POST",
    routeBridge: "viewGmailThread",
    auditOwnerFile: "src/lib/gmail/thread-state.ts",
    action: "gmail.thread.viewed",
    writer: "recordThreadReadAction",
  },
  {
    route: "POST /api/gmail/threads/viewed (local receipt)",
    routeFile: "src/app/api/gmail/threads/viewed/route.ts",
    method: "POST",
    routeBridge: "viewGmailThread",
    auditOwnerFile: "src/lib/gmail/read-state.ts",
    action: "gmail.readReceipt.create",
    writer: "logAction",
  },
  {
    route: "POST /api/gmail/threads/bulk-read",
    routeFile: "src/app/api/gmail/threads/bulk-read/route.ts",
    method: "POST",
    routeBridge: "bulkMarkGmailThreadsRead",
    auditOwnerFile: "src/lib/gmail/thread-state.ts",
    action: "gmail.threads.bulkRead",
    writer: "recordThreadReadAction",
  },
  {
    route: "POST /api/mobile/v1/pti/photo",
    routeFile: "src/app/api/mobile/v1/pti/photo/route.ts",
    method: "POST",
    routeBridge: "addPtiPhoto",
    auditOwnerFile: "src/lib/pti-photo.ts",
    action: "pti.photo.attach",
    writer: "logAction",
  },
  {
    route: "POST /api/telegram (rate-con ingestion)",
    routeFile: "src/app/api/telegram/route.ts",
    method: "POST",
    routeBridge: "ensureBot",
    auditOwnerFile: "src/lib/telegram/ingest.ts",
    action: "load.create.telegram",
    writer: "logAction",
  },
  {
    route: "POST /api/telegram (document queue)",
    routeFile: "src/app/api/telegram/route.ts",
    method: "POST",
    routeBridge: "ensureBot",
    auditOwnerFile: "src/lib/telegram/handlers.ts",
    action: "ingestionJob.enqueue.telegram",
    writer: "logAction",
  },
  {
    route: "POST /api/telegram (/assign)",
    routeFile: "src/app/api/telegram/route.ts",
    method: "POST",
    routeBridge: "ensureBot",
    auditOwnerFile: "src/lib/loads/assign-driver.ts",
    action: "load.assign.telegram",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/telegram (UPDATE_STATUS)",
    routeFile: "src/app/api/telegram/route.ts",
    method: "POST",
    routeBridge: "ensureBot",
    auditOwnerFile: "src/lib/telegram/intents.ts",
    action: "load.status.telegram",
    writer: "logAction",
  },
  {
    route: "POST /api/telegram (settings)",
    routeFile: "src/app/api/telegram/route.ts",
    method: "POST",
    routeBridge: "ensureBot",
    auditOwnerFile: "src/lib/telegram/bot-writes.ts",
    action: "settings.deliveryPreference.update",
    writer: "logAction",
  },
  {
    route: "POST /api/telegram/driver (onboarding)",
    routeFile: "src/app/api/telegram/driver/route.ts",
    method: "POST",
    routeBridge: "ensureDriverBot",
    auditOwnerFile: "src/lib/telegram/driver-onboarding.ts",
    action: "telegram.driver.onboard",
    writer: "logAction",
  },
  {
    route: "POST /api/trips",
    routeFile: "src/app/api/trips/route.ts",
    method: "POST",
    routeBridge: "createTripFromWire",
    auditOwnerFile: "src/lib/trips/create.ts",
    action: "trip.create",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/builder",
    routeFile: "src/app/api/trips/builder/route.ts",
    method: "POST",
    routeBridge: "buildDriverDayTrip",
    auditOwnerFile: "src/lib/trips/builder.ts",
    action: "trip.driver_day.build",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/loads",
    routeFile: "src/app/api/trips/[id]/loads/route.ts",
    method: "POST",
    routeBridge: "addLoadToTrip",
    auditOwnerFile: "src/lib/trips/membership-write.ts",
    action: "trip.load.add",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/opportunities/accept",
    routeFile: "src/app/api/trips/[id]/opportunities/accept/route.ts",
    method: "POST",
    routeBridge: "acceptTripOpportunity",
    auditOwnerFile: "src/lib/trips/membership-write.ts",
    action: "trip.load.add",
    writer: "logActionCritical",
  },
  {
    route: "DELETE /api/trips/[id]/loads",
    routeFile: "src/app/api/trips/[id]/loads/route.ts",
    method: "DELETE",
    routeBridge: "removeLoadFromTrip",
    auditOwnerFile: "src/lib/trips/membership.ts",
    action: "trip.load.remove",
    writer: "logActionCritical",
  },
  {
    route: "PUT /api/trips/[id]/assignment",
    routeFile: "src/app/api/trips/[id]/assignment/route.ts",
    method: "PUT",
    routeBridge: "assignTripResources",
    auditOwnerFile: "src/lib/trips/assignment.ts",
    action: "trip.resources.assign",
    writer: "logActionCritical",
  },
  {
    route: "PUT /api/trips/[id]/reorder",
    routeFile: "src/app/api/trips/[id]/reorder/route.ts",
    method: "PUT",
    routeBridge: "reorderTripStops",
    auditOwnerFile: "src/lib/trips/reorder.ts",
    action: "trip.stops.reorder",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/cancel",
    routeFile: "src/app/api/trips/[id]/cancel/route.ts",
    method: "POST",
    routeBridge: "cancelTrip",
    auditOwnerFile: "src/lib/trips/cancel.ts",
    action: "trip.cancel",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/ready",
    routeFile: "src/app/api/trips/[id]/ready/route.ts",
    method: "POST",
    routeBridge: "markTripReady",
    auditOwnerFile: "src/lib/trips/ready.ts",
    action: "trip.ready",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/release",
    routeFile: "src/app/api/trips/[id]/release/route.ts",
    method: "POST",
    routeBridge: "releaseTrip",
    auditOwnerFile: "src/lib/trips/release.ts",
    action: "trip.release",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/amend",
    routeFile: "src/app/api/trips/[id]/amend/route.ts",
    method: "POST",
    routeBridge: "amendTrip",
    auditOwnerFile: "src/lib/trips/amend.ts",
    action: "trip.amend",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/execute",
    routeFile: "src/app/api/trips/[id]/execute/route.ts",
    method: "POST",
    routeBridge: "executeTripCommand",
    auditOwnerFile: "src/lib/trips/execute.ts",
    action: "trip.execute",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/complete",
    routeFile: "src/app/api/trips/[id]/complete/route.ts",
    method: "POST",
    routeBridge: "completeTrip",
    auditOwnerFile: "src/lib/trips/complete.ts",
    action: "trip.complete",
    writer: "logActionCritical",
  },
  ...TRIP_COMPENSATION_AUDIT_COVERAGE,
  ...TRIP_OPPORTUNITY_WATCH_AUDIT_COVERAGE,
  ...TRIP_PLANNING_CANDIDATE_AUDIT_COVERAGE,
  {
    route: "PATCH /api/settings/trips",
    routeFile: "src/app/api/settings/trips/route.ts",
    method: "PATCH",
    auditOwnerFile: "src/app/api/settings/trips/route.ts",
    action: "trip.settings.update",
    writer: "logActionCritical",
  },
  ...FACTORING_AUDIT_COVERAGE,
] as const;
/** Explicit non-receipt branches. Each is a no-persistent-operator-change path,
 * not a silent exception for a successful mutation. */
export const OPERATOR_AUDIT_EXEMPTIONS = [
  {
    route: "POST /api/upload",
    branch: "storage unavailable, so no Document/IngestionLog row is created",
    reason: "Parsing still returns, but there is no persistent tenant mutation to receipt.",
  },
  {
    route: "POST /api/mcp/grants/consent",
    branch: "accept=false: the user denies before choosing/binding an organization",
    reason: "Only the short-lived bootstrap verification is consumed; no tenant grant is created.",
  },
  {
    route: "POST /api/gmail/threads/bulk-read",
    branch: "every bounded Gmail provider modification fails and zero threads change state",
    reason: "The route reports the failure count, but a successful-change receipt would be false history.",
  },
  {
    route: "POST /api/mobile/v1/pti/photo",
    branch: "an idempotency replay returns the already-recorded photo without creating a second row",
    reason: "The original attachment already has a receipt; replaying it must not duplicate operator history.",
  },
  {
    route: "POST /api/telegram/driver",
    branch: "an invalid, expired, already-used, or conflicting invite is refused before account binding",
    reason: "No TelegramUser link commits, and the raw invite token must never enter audit history.",
  },
] as const;

/** Public transport endpoints are authenticated by provider/token rather than a
 * web session. Their transport receipt is not operator activity; successful
 * business mutations are audited at the downstream helper named here. */
export const EXTERNAL_SYSTEM_AUDIT_CLASSIFICATIONS = [
  {
    route: "POST /api/gmail/push",
    routeFile: "src/app/api/gmail/push/route.ts",
    method: "POST",
    classification: "Google Pub/Sub delivery; classification/cursor mutations are system workflow state.",
  },
  {
    route: "POST /api/telegram",
    routeFile: "src/app/api/telegram/route.ts",
    method: "POST",
    classification: "Telegram transport only; owner business mutations are receipted in bot/intents/ingest helpers.",
  },
  {
    route: "POST /api/telegram/driver",
    routeFile: "src/app/api/telegram/driver/route.ts",
    method: "POST",
    classification: "Telegram transport only; a successful driver account binding is receipted by onboarding.",
  },
] as const;
/** Exhaustive classification for API mutation handlers that intentionally do
 * not call an audit writer in the route file itself. The census test combines
 * this list with direct-writer routes and OPERATOR_AUDIT_COVERAGE, so adding a
 * new POST/PUT/PATCH/DELETE route without a receipt or explicit classification
 * fails CI. */
export const NON_DIRECT_MUTATION_ROUTE_CLASSIFICATIONS = [
  ...IDENTITY_NON_DIRECT_AUDIT_CLASSIFICATIONS,
  ...TRIP_NON_DIRECT_AUDIT_CLASSIFICATIONS,
  ...CLAIMS_NON_DIRECT_AUDIT_CLASSIFICATIONS,
  ...ACCIDENTS_NON_DIRECT_AUDIT_CLASSIFICATIONS,
  ...OPERATIONS_INBOX_NON_DIRECT_AUDIT_CLASSIFICATIONS,
  ...PTI_NON_DIRECT_AUDIT_CLASSIFICATIONS,
  ...DRIVER_WORKFLOW_AUDIT_CLASSIFICATIONS,
  {
    routeFile: "src/app/api/invoices/route.ts",
    kind: "audited-helper",
    bridge: "createInvoice",
    auditOwnerFile: "src/lib/invoice.ts",
  },
  // R11 replaced `POST /api/agent-actions/[id]/decide` (deleted with the legacy
  // engine) with the two-lane inbox executor. Both successors are classified
  // below rather than left implicit.
  {
    routeFile: "src/app/api/inbox/items/[id]/actions/route.ts",
    kind: "audited-helper",
    bridge: "executeInboxAction",
    // executeInboxAction fans out to the LOCAL lane (executor-local.ts) and the
    // REMOTE lane (executor-remote.ts); BOTH write `logActionCritical` receipts,
    // and the local lane is named here because it is the one that commits the
    // effect and the receipt in a single transaction.
    auditOwnerFile: "src/lib/inbox/executor-local.ts",
  },
  {
    routeFile: "src/app/api/inbox/actions/bulk/route.ts",
    kind: "audited-helper",
    bridge: "executeInboxBulk",
    auditOwnerFile: "src/lib/inbox/bulk.ts",
  },
  {
    routeFile: "src/app/api/invoices/resend/route.ts",
    kind: "audited-helper",
    bridge: "recordInvoiceDeliverySuccess",
    auditOwnerFile: "src/lib/invoice-resend.ts",
  },
  {
    routeFile: "src/app/api/loadboard-roster/route.ts",
    kind: "audited-helper",
    bridge: "setLoadboardRoster",
    auditOwnerFile: "src/lib/loadboard-roster.ts",
  },
  {
    routeFile: "src/app/api/loads/[id]/customer-updates/resolve/route.ts",
    kind: "audited-helper",
    bridge: "resolveGmailCustomerUpdateDelivery",
    auditOwnerFile: "src/lib/gmail/customer-update-resolution.ts",
  },
  {
    routeFile: "src/app/api/loads/[id]/customer-updates/route.ts",
    kind: "audited-helper",
    bridge: "upsertGmailCustomerUpdatePolicy",
    auditOwnerFile: "src/lib/gmail/customer-update-policy.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/devices/route.ts",
    kind: "audited-helper",
    bridge: "registerMobileDevice",
    auditOwnerFile: "src/lib/mobile/mobile-device.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/finance/expenses/[expenseId]/decision/route.ts",
    kind: "audited-helper",
    bridge: "decideDriverExpense",
    auditOwnerFile: "src/lib/mobile/expense-server.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/finance/expenses/route.ts",
    kind: "audited-helper",
    bridge: "submitDriverExpense",
    auditOwnerFile: "src/lib/mobile/expense-server.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/finance/loads/[loadId]/cod-report/route.ts",
    kind: "audited-helper",
    bridge: "reportCodCollection",
    auditOwnerFile: "src/lib/mobile/cod-server.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/finance/loads/[loadId]/mark-paid/route.ts",
    kind: "audited-helper",
    bridge: "executeMobileMarkPaid",
    auditOwnerFile: "src/lib/mobile/finance-mutations.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/loads/[id]/feedback/route.ts",
    kind: "audited-helper",
    bridge: "submitStopExperienceFeedback",
    auditOwnerFile: "src/lib/mobile/stop-feedback.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/loads/[id]/workflow/route.ts",
    kind: "audited-helper",
    bridge: "executeMobileWorkflowCommand",
    auditOwnerFile: "src/lib/mobile/workflow-server.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/operations/availability/route.ts",
    kind: "audited-helper",
    bridge: "updateDriverAvailability",
    auditOwnerFile: "src/lib/mobile/operations-state.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/operations/exceptions/route.ts",
    kind: "audited-helper",
    bridge: "createOperationsException",
    auditOwnerFile: "src/lib/mobile/operations-state.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/operations/inbox/route.ts",
    kind: "audited-helper",
    bridge: "sendOperationsMessage",
    auditOwnerFile: "src/lib/mobile/operations-messaging.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/operations/location/route.ts",
    kind: "audited-helper",
    bridge: "applyLocationShareCommand",
    auditOwnerFile: "src/lib/mobile/operations-location.ts",
  },
  // R11 DELETED `POST /api/needs-attention/[id]/decision` with the legacy queue.
  // Its successor is `POST /api/inbox/items/[id]/actions`, classified above.
  {
    routeFile: "src/app/api/orders/[id]/split/route.ts",
    kind: "audited-helper",
    bridge: "splitOrderTx",
    auditOwnerFile: "src/lib/p6/split-order.ts",
  },
  {
    routeFile: "src/app/api/orders/[id]/vehicles/route.ts",
    kind: "audited-helper",
    bridge: "replaceLoadVehiclesTx",
    auditOwnerFile: "src/lib/p6/vehicle-writer.ts",
  },
  {
    routeFile: "src/app/api/qbo/reset-refs/route.ts",
    kind: "audited-helper",
    bridge: "resetQboRefs",
    auditOwnerFile: "src/lib/qbo/sync-health.ts",
  },
  {
    routeFile: "src/app/api/qbo/retry/route.ts",
    kind: "audited-helper",
    bridge: "retryPush",
    auditOwnerFile: "src/lib/qbo/sync-health.ts",
  },
  {
    routeFile: "src/app/api/recon-agent/[id]/decide/route.ts",
    kind: "audited-helper",
    bridge: "decideReconAction",
    auditOwnerFile: "src/lib/recon-agent/decide.ts",
  },
  {
    routeFile: "src/app/api/reports/email/route.ts",
    kind: "audited-helper",
    bridge: "sendReportEmail",
    auditOwnerFile: "src/lib/report-email.ts",
  },
  {
    routeFile: "src/app/api/settlements/statement/route.ts",
    kind: "audited-helper",
    bridge: "recordStatementDeliverySuccess",
    auditOwnerFile: "src/lib/statement-resend.ts",
  },
  {
    routeFile: "src/app/api/verify-agent/[id]/decide/route.ts",
    kind: "audited-helper",
    bridge: "decideVerifyAction",
    auditOwnerFile: "src/lib/verify-agent/decide.ts",
  },
  {
    routeFile: "src/app/api/auth/[...auth]/route.ts",
    kind: "session-or-provider",
    reason: "Better Auth session, OAuth, and MCP token lifecycle state is identity infrastructure rather than tenant operator activity.",
  },
  {
    routeFile: "src/app/api/gmail/ai/route.ts",
    kind: "read-only-command",
    reason: "POST performs bounded analysis or draft generation and returns it without committing tenant operational state.",
  },
  {
    routeFile: "src/app/api/gmail/push/route.ts",
    kind: "session-or-provider",
    reason: "Google Pub/Sub invokes this system ingestion transport; it is not an authenticated operator command.",
  },
  {
    routeFile: "src/app/api/inspect/damage/route.ts",
    kind: "public-token",
    reason: "A public inspection-token participant records condition evidence without an authenticated operator identity.",
  },
  {
    routeFile: "src/app/api/inspect/photo/route.ts",
    kind: "public-token",
    reason: "A public inspection-token participant records condition evidence without an authenticated operator identity.",
  },
  {
    routeFile: "src/app/api/inspect/save/route.ts",
    kind: "public-token",
    reason: "A public inspection-token participant saves inspection answers without an authenticated operator identity.",
  },
  {
    routeFile: "src/app/api/reports/run/route.ts",
    kind: "read-only-command",
    reason: "POST executes a bounded report query and returns rows or aggregates without committing operational state.",
  },
  {
    routeFile: "src/app/api/recon-agent/evidence/route.ts",
    kind: "read-only-command",
    reason: "The legacy POST is an authenticated 410 tombstone that never reads its body or commits tenant state; connected Gmail is the only payment intake.",
  },
  {
    routeFile: "src/app/api/webhooks/resend-inbound/route.ts",
    kind: "session-or-provider",
    reason: "Resend invokes this signed inbound-email system transport; it is not an authenticated operator command.",
  },
] as const;
