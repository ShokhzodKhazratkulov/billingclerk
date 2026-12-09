"use client";

import * as React from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/kit/alert-dialog";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { PencilSimple, Plus, Sparkle, Trash } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import {
  useCreateTripPlanningCandidate,
  useMutateTripPlanningCandidate,
} from "@/lib/hooks/use-trip-planning-candidates";
import { formatUSD } from "@/lib/money";
import type { TripScenarioCandidateInput } from "@/lib/trips/scenario-contract";
import type { TripPlanningCandidateView } from "@/lib/trips/planning-candidate-contract";
import { TripCandidateModal, type TripCandidateDraft } from "./trip-candidate-modal";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-candidate-${Date.now()}-${Math.random()}`;
}

function gross(value: number | null): string {
  return value == null ? "Revenue open" : `${formatUSD(value)} provisional`;
}

export function TripPlanningCandidateShelf({
  scope,
  tripId,
  items,
  selectedIds = [],
  onSelectedIdsChange,
  loading,
  error,
  onRetry,
  hasNextPage,
  loadingMore,
  onLoadMore,
  onPromote,
  promotedCandidateId,
}: {
  scope: "unassigned" | "trip";
  tripId?: string;
  items: TripPlanningCandidateView[];
  selectedIds?: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
  hasNextPage: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onPromote?: (candidate: TripScenarioCandidateInput) => void;
  promotedCandidateId?: string | null;
}) {
  const create = useCreateTripPlanningCandidate();
  const mutate = useMutateTripPlanningCandidate();
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<TripPlanningCandidateView | null>(null);
  const [dismissing, setDismissing] = React.useState<TripPlanningCandidateView | null>(null);
  const promotedHandledRef = React.useRef<Set<string>>(new Set());

  const selectedSet = React.useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectable = onSelectedIdsChange != null;
  const toggle = (candidateId: string, selected: boolean) => {
    if (!onSelectedIdsChange) return;
    if (selected) {
      onSelectedIdsChange([...selectedIds, candidateId].slice(0, 12));
    } else {
      onSelectedIdsChange(selectedIds.filter((id) => id !== candidateId));
    }
  };
  const dismiss = async (candidate: TripPlanningCandidateView) => {
    await mutate.mutateAsync({
      candidateId: candidate.id,
      input: {
        requestId: requestId(),
        expectedVersion: candidate.version,
        action: "dismiss",
      },
    });
    onSelectedIdsChange?.(selectedIds.filter((id) => id !== candidate.id));
    setDismissing(null);
  };
  React.useEffect(() => {
    if (!promotedCandidateId || promotedHandledRef.current.has(promotedCandidateId)) return;
    const candidate = items.find(({ id }) => id === promotedCandidateId);
    if (!candidate) return;
    promotedHandledRef.current.add(promotedCandidateId);
    void dismiss(candidate);
    // `dismiss` intentionally consumes the exact item/version observed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, promotedCandidateId]);

  const save = async (draft: TripCandidateDraft) => {
    if (editing) {
      const receipt = await mutate.mutateAsync({
        candidateId: editing.id,
        input: {
          requestId: requestId(),
          expectedVersion: editing.version,
          action: "update",
          ...draft,
        },
      });
      if (receipt.status !== "Active") throw new Error("The candidate is no longer active.");
      setEditing(null);
      return;
    }
    const receipt = await create.mutateAsync({
      requestId: requestId(),
      tripId: scope === "trip" ? tripId ?? null : null,
      ...draft,
    });
    if (selectable) toggle(receipt.candidateId, true);
  };

  return (
    <>
      <Card className="gap-0 overflow-hidden p-0 shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b bg-muted/25 px-5 py-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-warning-bg text-warning" aria-hidden="true">
              <Sparkle className="size-4" />
            </span>
            <div>
              <p className="text-xs font-black uppercase tracking-[0.14em] text-muted-foreground">Candidate bench</p>
              <p className="mt-1 text-sm font-black text-foreground">
                {scope === "trip" ? "Speculative freight attached to this Trip" : "Saved outside freight"}
              </p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Durable planning records only—no Load, invoice, assignment, or execution effect.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {selectable ? <Badge variant={selectedIds.length >= 12 ? "warning" : "info"}>{selectedIds.length}/12 staged</Badge> : null}
            <Button type="button" size="sm" variant="secondary" onClick={() => { setEditing(null); setModalOpen(true); }}>
              <Plus /> Save candidate
            </Button>
          </div>
        </div>

        {loading && items.length === 0 ? (
          <BlockSkeleton className="m-4 h-28" />
        ) : error && items.length === 0 ? (
          <div className="p-4"><QueryError message={error.message} onRetry={onRetry} /></div>
        ) : items.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <p className="text-sm font-bold text-foreground">No saved candidates yet</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">Save freight once, then test it in multiple planning sessions without retyping it.</p>
          </div>
        ) : (
          <ul className="divide-y" aria-label="Saved Trip planning candidates">
            {items.map((candidate) => {
              const selected = selectedSet.has(candidate.id);
              const usable = candidate.planningState === "available" && candidate.scenarioCandidate != null;
              const atLimit = !selected && selectedIds.length >= 12;
              const content = (
                <div className="min-w-0 grow basis-40">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-xs font-black text-foreground">{candidate.label}</p>
                    <Badge variant="warning">Speculative</Badge>
                    {candidate.reference ? <Badge variant="outline">{candidate.reference}</Badge> : null}
                  </div>
                  <p className="mt-1 truncate text-xs font-semibold text-foreground">
                    {candidate.pickup.name} → {candidate.delivery.name}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {candidate.capacityUnits} spot{candidate.capacityUnits === 1 ? "" : "s"} · {gross(candidate.provisionalGrossCents)}
                  </p>
                  {candidate.notes ? <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{candidate.notes}</p> : null}
                  {!usable ? <p className="mt-1 text-xs font-semibold text-warning">This candidate needs a Planning Trip before it can be staged.</p> : null}
                  {atLimit ? <p className="mt-1 text-xs font-semibold text-warning">Remove another staged candidate to include this one.</p> : null}
                </div>
              );
              return (
                <li key={candidate.id} className={selected ? "bg-primary/[0.035]" : "bg-card"}>
                  <div className="flex flex-wrap items-start gap-3 px-5 py-3">
                    {selectable ? (
                      <Checkbox
                        className="mt-0.5"
                        checked={selected}
                        disabled={!usable || atLimit}
                        aria-label={`${selected ? "Remove" : "Stage"} candidate ${candidate.label}`}
                        onCheckedChange={(checked) => toggle(candidate.id, checked === true)}
                      />
                    ) : null}
                    {content}
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      {/* D-2026-0825-7: a labelled Edit, not an icon-only pencil — a live
                          operator read the bench card as having no edit affordance at all. */}
                      <Button type="button" size="xs" variant="ghost" aria-label={`Edit ${candidate.label}`} onClick={() => { setEditing(candidate); setModalOpen(true); }}><PencilSimple /> Edit</Button>
                      <Button type="button" size="icon-xs" variant="ghost" aria-label={`Dismiss ${candidate.label}`} onClick={() => setDismissing(candidate)}><Trash /></Button>
                    </div>
                  </div>
                  {onPromote && candidate.scenarioCandidate ? (
                    <div className="flex justify-end border-t border-dashed px-5 py-2">
                      <Button type="button" size="sm" variant="ghost" onClick={() => onPromote(candidate.scenarioCandidate!)}>Create booked load</Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {error && items.length > 0 ? (
          <div role="alert" className="flex items-center justify-between gap-3 border-t bg-error-bg px-5 py-3 text-xs font-semibold text-error">
            <span>Couldn’t refresh saved candidates. Last reviewed records remain visible.</span>
            <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
          </div>
        ) : null}
        {hasNextPage ? (
          <div className="border-t px-5 py-3">
            <Button type="button" className="w-full" size="sm" variant="ghost" isLoading={loadingMore} onClick={onLoadMore}>Load more candidates</Button>
          </div>
        ) : null}
      </Card>

      <TripCandidateModal
        open={modalOpen}
        candidate={editing}
        onClose={() => { setModalOpen(false); setEditing(null); }}
        onSave={save}
      />
      <AlertDialog open={dismissing != null} onOpenChange={(next) => { if (!next && !mutate.isPending) setDismissing(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Dismiss this planning candidate?</AlertDialogTitle>
            <AlertDialogDescription>
              {dismissing?.label ?? "This candidate"} will leave the active planning bench. No booked Load or Billing record will be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutate.isPending}>Keep candidate</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={!dismissing || mutate.isPending} onClick={() => { if (dismissing) void dismiss(dismissing); }}>
              Dismiss candidate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
