"use client";

import type { ColumnsType } from "antd/es/table";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/kit/sheet";
import { formatUSD } from "@/lib/money";
import { type InboxListItem } from "@/lib/inbox/list-types";
import { inboxEntityLabel, inboxExposureBasisLabel, inboxKindPresentation } from "@/lib/inbox/presentation";
import { inboxRelativeTime } from "@/lib/inbox/view-model";
import { InboxCard, isInboxCardBatchable } from "./inbox-card";
import { ReviewQueueTable } from "./review-queue-table";

function referenceLabel(item: InboxListItem): string {
  return item.sourceLinks.find((link) => link.kind === "billing")?.label ?? inboxEntityLabel(item.entityType, item.entityId);
}

function stateVariant(state: string): "neutral" | "warning" | "info" | "success" {
  if (state === "Blocked") return "warning";
  if (state === "Processing") return "info";
  if (state === "Resolved") return "success";
  return "neutral";
}

export function InboxReviewQueue({
  items, now, selectedIds, onSelectedChange, onReview,
}: {
  items: InboxListItem[];
  now: Date;
  selectedIds: ReadonlySet<string>;
  onSelectedChange: (id: string, selected: boolean) => void;
  onReview: (id: string) => void;
}) {
  const columns: ColumnsType<InboxListItem> = [
    {
      key: "selection", title: <span className="sr-only">Select</span>, width: 44,
      render: (_, item) => isInboxCardBatchable(item) ? (
        <Checkbox checked={selectedIds.has(item.id)} onCheckedChange={(checked) => onSelectedChange(item.id, checked === true)} aria-label={`Select ${referenceLabel(item)} for a batch`} />
      ) : null,
    },
    {
      key: "issue", title: "Issue", width: 310,
      render: (_, item) => <div className="min-w-0"><p className="text-sm font-medium leading-5">{inboxKindPresentation(item.kind, item.entityId).title}</p>{item.priorityTier === "Pipeline" && <span className="text-xs text-warning">System alert</span>}</div>,
    },
    {
      key: "reference", title: "Reference", width: 200,
      render: (_, item) => <span className="break-words text-sm">{referenceLabel(item)}</span>,
    },
    {
      key: "amount", title: "Amount · basis", width: 186, align: "right",
      render: (_, item) => <div><p className="font-medium tabular-nums">{item.exposureCents === null ? "Needs facts" : formatUSD(item.exposureCents)}</p><p className="text-xs leading-4 text-muted-foreground">{item.exposureCents === null ? "Basis unavailable" : inboxExposureBasisLabel(item.exposureBasis)}</p></div>,
    },
    {
      key: "age", title: "Seen", width: 90,
      render: (_, item) => <time dateTime={item.firstSeenAt} title={new Date(item.firstSeenAt).toLocaleString()} className="whitespace-nowrap text-xs">{inboxRelativeTime(item.firstSeenAt, now)}</time>,
    },
    {
      key: "state", title: "State", width: 110,
      render: (_, item) => <Badge variant={stateVariant(item.state)}>{item.state}</Badge>,
    },
    {
      key: "review", title: <span className="sr-only">Review</span>, width: 92, fixed: "right",
      render: (_, item) => <Button data-review-id={item.id} size="sm" variant="outline" onClick={() => onReview(item.id)} aria-label={`Review ${referenceLabel(item)}`}>Review</Button>,
    },
  ];
  return <ReviewQueueTable rows={items} columns={columns} label="Decision review queue" />;
}

export function InboxDecisionInspector({ inspectedId, items, now, onClose, onAfterClose }: {
  inspectedId: string | null;
  items: InboxListItem[];
  now: Date;
  onClose: () => void;
  onAfterClose: () => void;
}) {
  // Resolve the CAS-bound row from the current query on every render (C-4).
  const item = items.find((candidate) => candidate.id === inspectedId);
  return (
    <Sheet open={inspectedId !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="sm:w-[720px] sm:max-w-[92vw] p-0" afterOpenChange={(open) => { if (!open) onAfterClose(); }}>
        <SheetHeader className="pr-12">
          <SheetTitle>Review decision</SheetTitle>
          <SheetDescription>{item ? referenceLabel(item) : "This decision is no longer in the current view."}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {item ? <InboxCard key={item.id} item={item} now={now} /> : <p role="status" className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">The queue changed while this inspector was open. Close it to review the current decisions.</p>}
        </div>
      </SheetContent>
    </Sheet>
  );
}
