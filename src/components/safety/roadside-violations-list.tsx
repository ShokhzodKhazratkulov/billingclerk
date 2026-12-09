"use client";

/**
 * The violation lines of one inspection (SAF-5). Rows render section/code,
 * description, unit label, an OOS chip, the fine (formatUSD) and the
 * corrected state; the mutating affordances (Add / Edit / Mark corrected /
 * Remove) are DRAWN only when actions.ts says violations are mutable — the
 * writer answers violations-frozen 409 regardless (C-2: drawn ≠ enforced).
 */
import { useState } from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { toast } from "@/components/kit/toast";
import { formatDateUTC, localCalendarDay } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { roadsideRefusalMessage } from "@/lib/roadside/refusal-message";
import { MAX_ROADSIDE_VIOLATIONS, ROADSIDE_UNIT_TYPE_LABELS } from "@/lib/roadside/vocabulary";
import {
  useAddViolation,
  useRemoveViolation,
  useUpdateViolation,
  type RoadsideViolationRow,
} from "@/lib/hooks/use-roadside";
import type { RoadsideViolationCreateInput, RoadsideViolationUpdateInput } from "@/lib/roadside/validation";
import { RoadsideViolationForm } from "./roadside-violation-form";

export function RoadsideViolationsList({
  inspectionId,
  violations,
  mutable,
  mutateReason,
}: {
  inspectionId: string;
  violations: RoadsideViolationRow[];
  mutable: boolean;
  /** actions.ts's reason when not mutable — rendered as the disabled button's title. */
  mutateReason: string | null;
}) {
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const confirm = useConfirm();
  const onError = (e: Error) => toast.error(roadsideRefusalMessage(e));
  const add = useAddViolation(inspectionId, { onSuccess: () => { toast.success("Violation added"); setEditing(null); }, onError });
  const update = useUpdateViolation(inspectionId, { onSuccess: () => { toast.success("Violation updated"); setEditing(null); }, onError });
  const remove = useRemoveViolation(inspectionId, { onSuccess: () => toast.success("Violation removed"), onError });
  const busy = add.isPending || update.isPending || remove.isPending;
  const atLimit = violations.length >= MAX_ROADSIDE_VIOLATIONS;
  const addDisabledReason = !mutable
    ? mutateReason ?? undefined
    : atLimit
      ? `Maximum ${MAX_ROADSIDE_VIOLATIONS} violations reached`
      : undefined;

  const handleRemove = async (v: RoadsideViolationRow) => {
    if (!(await confirm({ title: "Remove this violation?", body: `${v.section} will be removed and the inspection's rollup recomputed.`, confirmLabel: "Remove" }))) return;
    remove.mutate(v.id);
  };

  return (
    <section className="space-y-2" aria-labelledby="roadside-violations-heading">
      <div className="flex items-center justify-between">
        <h4 id="roadside-violations-heading" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Violations ({violations.length})
        </h4>
        <Button size="sm" variant="outline" disabled={!mutable || atLimit || busy || editing === "new"} title={addDisabledReason} onClick={() => setEditing("new")}>
          Add violation
        </Button>
      </div>
      {editing === "new" && (
        <RoadsideViolationForm busy={add.isPending} onCancel={() => setEditing(null)} onSubmit={(body) => add.mutate(body as RoadsideViolationCreateInput)} />
      )}
      {violations.length === 0 && editing !== "new" ? (
        <p className="text-sm text-muted-foreground">No violations recorded — a clean report.</p>
      ) : null}
      <ul className="space-y-2">
        {violations.map((v) =>
          editing === v.id ? (
            <li key={v.id}>
              <RoadsideViolationForm initial={v} busy={update.isPending} onCancel={() => setEditing(null)} onSubmit={(body) => update.mutate({ violationId: v.id, patch: body as RoadsideViolationUpdateInput })} />
            </li>
          ) : (
            <li key={v.id} className="rounded-lg border border-border p-2.5 text-sm" data-testid="roadside-violation-row">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {v.section}
                  {v.code ? <span className="ml-1 text-muted-foreground">· {v.code}</span> : null}
                </span>
                <span className="flex items-center gap-1.5">
                  <Badge variant="neutral">{ROADSIDE_UNIT_TYPE_LABELS[v.unitType]}</Badge>
                  {v.outOfService ? <Badge variant="error">OOS</Badge> : null}
                  <span className="tabular-nums">{formatUSD(v.fineCents)}</span>
                </span>
              </div>
              <p className="mt-1 text-muted-foreground">{v.description}</p>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                {v.correctedAt ? (
                  <Badge variant="success">Corrected {formatDateUTC(v.correctedAt)}{v.correctionNote ? ` · ${v.correctionNote}` : ""}</Badge>
                ) : (
                  <Badge variant="warning">Not corrected</Badge>
                )}
                {mutable && (
                  <span className="flex gap-1">
                    {!v.correctedAt && (
                      <Button size="xs" variant="outline" disabled={busy} onClick={() => update.mutate({ violationId: v.id, patch: { correctedAt: localCalendarDay() } })}>
                        Mark corrected
                      </Button>
                    )}
                    <Button size="xs" variant="ghost" disabled={busy} onClick={() => setEditing(v.id)}>Edit</Button>
                    <Button size="xs" variant="ghost" className="text-danger" disabled={busy} onClick={() => void handleRemove(v)}>Remove</Button>
                  </span>
                )}
              </div>
            </li>
          )
        )}
      </ul>
    </section>
  );
}
