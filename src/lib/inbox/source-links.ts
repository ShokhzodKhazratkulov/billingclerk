/**
 * Exact source navigation for one Inbox page.
 *
 * SERVER-ONLY: every id is resolved under the current org before a link is
 * emitted. JSON payloads are hints, never authority. Gmail links require a
 * matching durable API-ingestion receipt; document links require a real
 * org-owned Document; Billing links resolve to one exact load id.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import {
  resolveViewableGmailSources,
  type GmailSourcePointer,
} from "@/lib/gmail/verified-document-source";
import type { InboxSourceLink } from "./list-types";

interface InboxSourceRow {
  id: string;
  proposedArgs: Prisma.JsonValue | null;
  loadId: string | null;
  financialsId: string | null;
  evidenceId: string | null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function gmailSourceOf(value: unknown): GmailSourcePointer | null {
  const record = recordOf(value);
  if (!record) return null;
  const connectionId = nonEmptyString(record.gmailConnectionId);
  const messageId = nonEmptyString(record.gmailMessageId);
  const threadId = nonEmptyString(record.gmailThreadId);
  return connectionId && messageId && threadId
    ? { connectionId, messageId, threadId }
    : null;
}

function proposedString(row: InboxSourceRow, key: string): string | null {
  return nonEmptyString(recordOf(row.proposedArgs)?.[key]);
}

function uniqueLinks(links: readonly InboxSourceLink[]): InboxSourceLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    if (seen.has(link.href)) return false;
    seen.add(link.href);
    return true;
  });
}

export async function inboxSourceLinksForRows(
  tx: Prisma.TransactionClient,
  orgId: string,
  rows: readonly InboxSourceRow[],
  actor: OrgSession | null = null
): Promise<Map<string, InboxSourceLink[]>> {
  const result = new Map(rows.map((row) => [row.id, [] as InboxSourceLink[]]));
  if (rows.length === 0) return result;

  const evidenceIds = [
    ...new Set(rows.map((row) => row.evidenceId).filter((id): id is string => id !== null)),
  ];
  const evidenceRows = evidenceIds.length
    ? await tx.paymentEvidence.findMany({
        where: { orgId, id: { in: evidenceIds } },
        select: {
          id: true,
          matchedFinancialsId: true,
          sourceDocumentId: true,
          rawExtract: true,
        },
      })
    : [];
  const evidenceById = new Map(evidenceRows.map((evidence) => [evidence.id, evidence]));

  const financialsIds = [
    ...new Set(
      rows
        .flatMap((row) => {
          const evidence = row.evidenceId ? evidenceById.get(row.evidenceId) : null;
          return [row.financialsId, evidence?.matchedFinancialsId ?? null];
        })
        .filter((id): id is string => id !== null)
    ),
  ];
  const financialsRows = financialsIds.length
    ? await tx.financials.findMany({
        where: { orgId, id: { in: financialsIds } },
        select: { id: true, loadId: true },
      })
    : [];
  const loadIdByFinancials = new Map(
    financialsRows.map((financials) => [financials.id, financials.loadId])
  );

  const proposedDocumentIds = rows
    .map((row) => proposedString(row, "docId") ?? proposedString(row, "documentId"));
  const sourceDocumentIds = evidenceRows.map((evidence) => evidence.sourceDocumentId);
  const documentIds = [
    ...new Set(
      [...proposedDocumentIds, ...sourceDocumentIds].filter(
        (id): id is string => id !== null
      )
    ),
  ];
  const documentRows = documentIds.length
    ? await tx.document.findMany({
        where: { orgId, id: { in: documentIds } },
        select: { id: true, loadId: true, filename: true },
      })
    : [];
  const documentById = new Map(documentRows.map((document) => [document.id, document]));

  const candidateLoadIds = new Set<string>();
  for (const row of rows) {
    if (row.loadId) candidateLoadIds.add(row.loadId);
    if (row.financialsId) {
      const loadId = loadIdByFinancials.get(row.financialsId);
      if (loadId) candidateLoadIds.add(loadId);
    }
    if (row.evidenceId) {
      const financialsId = evidenceById.get(row.evidenceId)?.matchedFinancialsId;
      const loadId = financialsId ? loadIdByFinancials.get(financialsId) : null;
      if (loadId) candidateLoadIds.add(loadId);
    }
  }
  for (const document of documentRows) {
    if (document.loadId) candidateLoadIds.add(document.loadId);
  }
  const loadRows = candidateLoadIds.size
    ? await tx.load.findMany({
        where: { orgId, id: { in: [...candidateLoadIds] } },
        select: { id: true, loadNumber: true },
      })
    : [];
  const loadById = new Map(loadRows.map((load) => [load.id, load]));

  const viewableGmailByItem = await resolveViewableGmailSources(
    tx,
    actor?.orgId === orgId ? actor : null,
    rows.map((row) => {
      const evidence = row.evidenceId ? evidenceById.get(row.evidenceId) : null;
      const proposedDocumentId =
        proposedString(row, "docId") ?? proposedString(row, "documentId");
      return {
        key: row.id,
        documentId: evidence?.sourceDocumentId ?? proposedDocumentId,
        claimedSource:
          gmailSourceOf(row.proposedArgs) ?? gmailSourceOf(evidence?.rawExtract),
      };
    })
  );

  for (const row of rows) {
    const links: InboxSourceLink[] = [];
    const evidence = row.evidenceId ? evidenceById.get(row.evidenceId) : null;
    const evidenceFinancialsId = evidence?.matchedFinancialsId ?? null;
    const loadId =
      row.loadId ??
      (row.financialsId ? loadIdByFinancials.get(row.financialsId) ?? null : null) ??
      (evidenceFinancialsId
        ? loadIdByFinancials.get(evidenceFinancialsId) ?? null
        : null);
    const load = loadId ? loadById.get(loadId) : null;
    if (load) {
      links.push({
        kind: "billing",
        label: load.loadNumber ? `Open load ${load.loadNumber}` : "Open load in Billing",
        href: `/billing?load=${encodeURIComponent(load.id)}`,
      });
    }

    const gmail = viewableGmailByItem.get(row.id);
    if (gmail) {
      links.push({
        kind: "email",
        label: "Open source email",
        href:
          `/emails?account=${encodeURIComponent(gmail.connectionId)}` +
          `&thread_id=${encodeURIComponent(gmail.threadId)}`,
      });
    }

    const proposedDocumentId =
      proposedString(row, "docId") ?? proposedString(row, "documentId");
    const proposedDocument = proposedDocumentId
      ? documentById.get(proposedDocumentId)
      : null;
    if (proposedDocument?.loadId && loadById.has(proposedDocument.loadId)) {
      links.push({
        kind: "document",
        label: proposedDocument.filename
          ? `Open ${proposedDocument.filename}`
          : "Open source document",
        href:
          `/api/loads/${encodeURIComponent(proposedDocument.loadId)}/documents` +
          `?download=${encodeURIComponent(proposedDocument.id)}`,
      });
    } else {
      const evidenceDocumentId = evidence?.sourceDocumentId ?? proposedDocumentId;
      if (evidenceDocumentId && documentById.has(evidenceDocumentId)) {
        links.push({
          kind: "document",
          label: "Open source document",
          href: `/api/recon-agent/items/${encodeURIComponent(row.id)}/document`,
        });
      }
    }

    result.set(row.id, uniqueLinks(links));
  }
  return result;
}
