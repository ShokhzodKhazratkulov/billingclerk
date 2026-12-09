import "server-only";

import type { Prisma } from "@prisma/client";
import type { MobileContext } from "@/lib/mobile/context";

type Db = Prisma.TransactionClient;

const OFFICE_ROLES = new Set(["owner", "admin", "dispatcher"]);

export interface OperationsActivityEvent {
  id: string;
  kind: "audit" | "exception" | "location" | "message" | "workflow";
  label: string;
  detail: string | null;
  actor: string | null;
  createdAt: Date;
}

export async function listOperationsActivity(
  actor: MobileContext,
  loadId: string,
  tx: Db
): Promise<OperationsActivityEvent[] | null> {
  const office = OFFICE_ROLES.has(actor.role);
  const driver = actor.role === "driver" && actor.driverId !== null;
  if (!office && !driver) return null;

  const load = await tx.load.findFirst({
    where: {
      id: loadId,
      orgId: actor.orgId,
      ...(driver ? { driverId: actor.driverId } : {}),
    },
    select: { id: true },
  });
  if (!load) return null;

  // Keep these sequential: withOrg uses one transaction client/connection.
  const commands = await tx.loadWorkflowCommand.findMany({
    where: { orgId: actor.orgId, loadId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      command: true,
      stateAfter: true,
      actorRole: true,
      createdAt: true,
    },
  });
  const exceptions = await tx.loadException.findMany({
    where: { orgId: actor.orgId, loadId },
    orderBy: { reportedAt: "desc" },
    take: 50,
    select: {
      id: true,
      category: true,
      severity: true,
      summary: true,
      status: true,
      reportedAt: true,
      acknowledgedAt: true,
      resolvedAt: true,
      driver: { select: { name: true } },
    },
  });
  const conversations = await tx.operationsConversation.findMany({
    where: { orgId: actor.orgId, loadId },
    orderBy: { lastMessageAt: "desc" },
    take: 20,
    select: {
      messages: {
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          authorName: true,
          body: true,
          createdAt: true,
        },
      },
    },
  });
  const shares = await tx.driverLocationShare.findMany({
    where: { orgId: actor.orgId, loadId },
    orderBy: { consentedAt: "desc" },
    take: 20,
    select: {
      id: true,
      consentedAt: true,
      stoppedAt: true,
      driver: { select: { name: true } },
    },
  });
  const checkins = await tx.loadCheckin.findMany({
    where: { orgId: actor.orgId, loadId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      source: true,
      note: true,
      createdAt: true,
      driver: { select: { name: true } },
    },
  });
  const audits = await tx.auditLog.findMany({
    where: { orgId: actor.orgId, entityType: "Load", entityId: loadId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      action: true,
      role: true,
      createdAt: true,
    },
  });

  const events: OperationsActivityEvent[] = [];
  for (const command of commands) {
    events.push({
      id: `workflow:${command.id}`,
      kind: "workflow",
      label: workflowLabel(command.command),
      detail: `State: ${humanize(command.stateAfter)}`,
      actor: humanize(command.actorRole),
      createdAt: command.createdAt,
    });
  }
  for (const exception of exceptions) {
    events.push({
      id: `exception:${exception.id}:reported`,
      kind: "exception",
      label: `${exception.severity} ${exception.category} issue reported`,
      detail: exception.summary,
      actor: exception.driver?.name ?? "Operations",
      createdAt: exception.reportedAt,
    });
    if (exception.acknowledgedAt) {
      events.push({
        id: `exception:${exception.id}:acknowledged`,
        kind: "exception",
        label: "Issue acknowledged",
        detail: exception.summary,
        actor: "Operations",
        createdAt: exception.acknowledgedAt,
      });
    }
    if (exception.resolvedAt) {
      events.push({
        id: `exception:${exception.id}:resolved`,
        kind: "exception",
        label: "Issue resolved",
        detail: exception.summary,
        actor: "Operations",
        createdAt: exception.resolvedAt,
      });
    }
  }
  for (const conversation of conversations) {
    for (const message of conversation.messages) {
      events.push({
        id: `message:${message.id}`,
        kind: "message",
        label: "Operations message",
        detail: message.body,
        actor: message.authorName,
        createdAt: message.createdAt,
      });
    }
  }
  for (const share of shares) {
    events.push({
      id: `location:${share.id}:started`,
      kind: "location",
      label: "Location sharing started",
      detail: "Driver consent recorded for this load",
      actor: share.driver.name,
      createdAt: share.consentedAt,
    });
    if (share.stoppedAt) {
      events.push({
        id: `location:${share.id}:stopped`,
        kind: "location",
        label: "Location sharing stopped",
        detail: null,
        actor: share.driver.name,
        createdAt: share.stoppedAt,
      });
    }
  }
  for (const checkin of checkins) {
    events.push({
      id: `checkin:${checkin.id}`,
      kind: "location",
      label:
        checkin.source === "phone" ? "Phone check-in" : "Location check-in",
      detail: checkin.note,
      actor: checkin.driver.name,
      createdAt: checkin.createdAt,
    });
  }
  for (const audit of audits) {
    events.push({
      id: `audit:${audit.id}`,
      kind: "audit",
      label: auditLabel(audit.action),
      detail: null,
      actor: audit.role ? humanize(audit.role) : "System",
      createdAt: audit.createdAt,
    });
  }

  return events
    .sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.localeCompare(left.id)
    )
    .slice(0, 120);
}

function workflowLabel(command: string) {
  const labels: Record<string, string> = {
    acknowledge: "Assignment acknowledged",
    "arrive-pickup": "Arrived at pickup",
    "validate-vin": "VIN verified",
    "confirm-pickup-inspection": "Pickup inspection accepted",
    "start-transit": "Transit started",
    "arrive-delivery": "Arrived at delivery",
    "confirm-delivery-inspection": "Delivery inspection accepted",
    complete: "Load completed",
  };
  return labels[command] ?? humanize(command);
}

function auditLabel(action: string) {
  const labels: Record<string, string> = {
    "load.update": "Load updated",
    "load.reassign.blocked_workflow_started": "Reassignment blocked",
  };
  return labels[action] ?? humanize(action.replace(/^load\./, ""));
}

function humanize(value: string) {
  return value
    .replace(/[._-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}
