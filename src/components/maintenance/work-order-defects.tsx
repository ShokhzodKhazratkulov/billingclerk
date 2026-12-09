"use client";

/**
 * The DVIR defects handed to a work order (FLT-2′ — the "PTI defect → work
 * order" handoff). The picker lists open defects for the SAME unit not yet
 * on any order (server read); the writer re-checks every link (C-2).
 * Completing the order repairs them; a repaired row stays listed as history.
 */
import { useState } from "react";
import { Select as AntdSelect } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { toast } from "@/components/kit/toast";
import { formatDateUTC } from "@/lib/date-utils";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { useLinkWorkOrderDefect, useOpenDefects, type WorkOrderDefectWire } from "@/lib/hooks/use-work-orders";
import { workOrderRefusalMessage } from "@/lib/maintenance/refusal-message";

function severityBadge(severity: string) {
  if (severity === "OutOfService") return <Badge variant="error">Out of service</Badge>;
  if (severity === "NeedsRepair") return <Badge variant="warning">Needs repair</Badge>;
  return <Badge variant="neutral">{severity}</Badge>;
}

export function WorkOrderDefects({ workOrderId, unitKind, unitId, defects, mutable }: {
  workOrderId: string; unitKind: FleetUnitKind; unitId: string; defects: WorkOrderDefectWire[]; mutable: boolean;
}) {
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const open = useOpenDefects(mutable ? unitKind : null, mutable ? unitId : null);
  const link = useLinkWorkOrderDefect(workOrderId, {
    onSuccess: (_d, vars) => { toast.success(vars.link ? "Defect added" : "Defect removed"); setPicked(undefined); },
    onError: (e) => toast.error(workOrderRefusalMessage(e)),
  });
  const options = (open.data?.items ?? []).map((d) => ({
    value: d.id,
    label: `${formatDateUTC(d.shiftDate)} · ${d.sectionKey}/${d.itemKey} · ${d.driverName}${d.note ? ` — ${d.note}` : ""}`,
  }));
  return (
    <div className="space-y-3">
      {defects.length === 0 ? (
        <p className="text-sm text-muted-foreground">No DVIR defects on this order.</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {defects.map((d) => (
            <li key={d.id} className="flex items-start justify-between gap-3 p-3 text-sm">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{d.sectionKey} / {d.itemKey}</span>
                  {severityBadge(d.severity)}
                  {d.status === "Repaired" ? <Badge variant="success">Repaired</Badge> : d.status === "DeferredSafe" ? <Badge variant="info">Deferred (safe)</Badge> : <Badge variant="warning">Open</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">
                  {d.inspection.type === "PostTrip" ? "Post-trip" : "Pre-trip"} {formatDateUTC(d.inspection.shiftDate)} · {d.inspection.driver.name}
                  {d.note ? ` — ${d.note}` : ""}
                </p>
              </div>
              {mutable ? (
                <Button variant="ghost" size="sm" onClick={() => link.mutate({ defectId: d.id, link: false })} disabled={link.isPending}>Remove</Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {mutable ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-[280px] flex-1 flex-col gap-1">
            <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">Add an open defect</span>
            <AntdSelect
              value={picked}
              onChange={(v) => setPicked(v)}
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={options.length ? "Pick a defect from the unit's DVIRs" : "No open defects on this unit"}
              disabled={options.length === 0}
              className="h-9"
              options={options}
              aria-label="Open defect"
            />
          </div>
          <Button variant="outline" disabled={!picked || link.isPending} onClick={() => picked && link.mutate({ defectId: picked, link: true })}>Add</Button>
        </div>
      ) : null}
    </div>
  );
}
