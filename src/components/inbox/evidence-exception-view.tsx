"use client";

/**
 * R12 — the top-level layout for /decisions/evidence: the exception queue the C-48 audit
 * finding and the $23,700 paid-but-open discovery would both have shown up on, had it
 * existed. Orchestrates four independently-loading panels; each owns its own query so one
 * slow/failing panel never blocks the others.
 */
import { AppShell } from "@/components/kit/app-shell";
import { PageHeader } from "@/components/kit/page-header";
import { IntakeStatsStrip } from "./intake-stats-strip";
import { EvidenceQueueTable } from "./evidence-queue-table";
import { EvidenceBacklogPanel } from "./evidence-backlog-panel";
import { NoiseSenderManager } from "./noise-sender-manager";

export function EvidenceExceptionView() {
  return (
    <AppShell>
      <div className="haulspan-page-frame space-y-4">
        <PageHeader
          title="Evidence"
          description="Review payment sources, extraction exceptions, and linked loads."
        />
        <EvidenceQueueTable />
        <IntakeStatsStrip />
        <div className="grid gap-6 lg:grid-cols-2">
          <EvidenceBacklogPanel />
          <NoiseSenderManager />
        </div>
      </div>
    </AppShell>
  );
}
