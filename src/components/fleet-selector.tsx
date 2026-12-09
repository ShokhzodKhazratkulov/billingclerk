"use client";

/**
 * Fleet selector (Trip Operations PR 1.2) — search a truck or a trailer, or add
 * one inline, from a driver profile.
 *
 * SCOPE, per the plan: a THIN selector. Not a `/fleet` CRUD workspace, not an
 * edit or archive surface. The census (2026-08-11) measured 4 truck numbers
 * held as free text on Driver and ZERO trailers, so a management screen would
 * be scaffolding around an empty table.
 *
 * WHY THE "ADD" BUTTON SITS BESIDE THE SELECT, NOT INSIDE ITS POPUP: an inline
 * create row inside the dropdown would need antd v6's `popupRender`, which has
 * no prior use in this repo, and it would open a Modal from inside a popup
 * that is itself inside a Drawer — three nested overlays. C-3 (portaled overlay
 * stacks under its spawner) has bitten this repo four times and C-10 (Escape
 * owned by the wrong layer) twice. A plain button beside the field has neither
 * failure mode, and reads the same to the operator.
 *
 * The component is deliberately thin: every decision it makes — filtering,
 * labelling, empty-state wording, the clear sentinel, whether the add button is
 * drawn — lives in lib/fleet-selection.ts, because vitest runs
 * `environment: "node"` here and cannot render a component at all.
 */
import * as React from "react";
import { Select as AntdSelect } from "antd";
import { Plus } from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { useFleet, type FleetCreateResult } from "@/lib/hooks/use-fleet";
import { useMe } from "@/lib/hooks/use-me";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import { FleetCreateDialog } from "@/components/fleet-create-dialog";
import {
  canCreateFleetAsset,
  ensureSelectedOption,
  equipmentPatchValue,
  filterTrailers,
  filterTrucks,
  fleetEmptyMessage,
  trailerOptionLabel,
  truckOptionLabel,
  type FleetKind,
} from "@/lib/fleet-selection";

export function FleetSelector({
  kind,
  label,
  selectedId,
  selectedUnitNumber,
  onAssign,
  disabled = false,
}: {
  kind: FleetKind;
  label: string;
  selectedId: string | null;
  /** The joined unit number from GET /api/drivers — the readable name for the
   *  current assignment, which may not be in the live list (see
   *  ensureSelectedOption). */
  selectedUnitNumber: string | null;
  /** Receives the asset id, or "" to unassign on the driver profile. */
  onAssign: (value: string) => void;
  disabled?: boolean;
}) {
  const { data: fleet, isLoading } = useFleet();
  const { data: me } = useMe();
  const { data: tripSettings } = useTripSettings();
  const [query, setQuery] = React.useState("");
  const [createOpen, setCreateOpen] = React.useState(false);
  const labelId = React.useId();

  // `fleet` itself is the dependency, not `fleet?.trucks ?? []` — a fallback
  // literal is a new array identity on every render, which would re-run this
  // memo (and re-render the antd Select's whole option list) on every keystroke
  // anywhere in the drawer.
  const total = (kind === "truck" ? fleet?.trucks?.length : fleet?.trailers?.length) ?? 0;

  const options = React.useMemo(() => {
    const matched =
      kind === "truck"
        ? filterTrucks(fleet?.trucks ?? [], query).map((t) => ({
            value: t.id,
            label: truckOptionLabel(t),
            disabled: t.status === "OutOfService",
          }))
        : filterTrailers(fleet?.trailers ?? [], query).map((t) => ({
            value: t.id,
            label: trailerOptionLabel(t),
            disabled: t.status === "OutOfService",
          }));
    return ensureSelectedOption(matched, selectedId, selectedUnitNumber);
  }, [kind, fleet, query, selectedId, selectedUnitNumber]);

  const created = (asset: FleetCreateResult) => {
    // Assign what was just created. The mutation already invalidated ['fleet'],
    // so the option arrives with the refetch; ensureSelectedOption keeps the
    // label readable in the gap before it lands.
    setQuery("");
    onAssign(asset.id);
  };

  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{label}</span>
      <div className="flex items-center gap-2">
        <AntdSelect
          className="h-10 flex-1"
          // `selectedId`, NOT `selectedId ?? undefined`. rc-select's
          // useControlledState does `value !== undefined ? value : innerValue`,
          // so passing undefined hands the control back to its OWN internal
          // state — and its re-sync effect keys on [value], so undefined →
          // undefined is not a change and never re-syncs. A pick whose PUT was
          // REFUSED (404 on a truck archived under a warm 30s cache, or an
          // offline failure) would then keep rendering as the assigned unit for
          // the rest of the drawer session, contradicting the error toast, with
          // the row still unassigned. null keeps it controlled: rc-select maps a
          // null single value to the placeholder (Select.js:209), so an unsaved
          // pick is discarded on the next render.
          value={selectedId}
          disabled={disabled}
          onChange={(value?: string) => {
            // Committing a pick must also drop the filter. rc-select clears its
            // OWN search text on select but never calls onSearch, and it keeps
            // focus, so onBlur does not fire either — leaving `query` set would
            // reopen the dropdown filtered by text the operator can no longer
            // see in the (now empty) search box.
            setQuery("");
            onAssign(equipmentPatchValue(value));
          }}
          onSearch={setQuery}
          onOpenChange={(open) => {
            if (!open) setQuery("");
          }}
          onBlur={() => setQuery("")}
          showSearch
          allowClear
          // Already filtered above against the same text that drives `query`;
          // antd's own substring filter would just re-filter the result.
          filterOption={false}
          popupMatchSelectWidth
          loading={isLoading}
          placeholder={`Select ${kind}`}
          aria-labelledby={labelId}
          options={options}
          notFoundContent={
            <span className="text-sm text-muted-foreground">{fleetEmptyMessage(kind, total, query)}</span>
          }
        />
        {/* Drawn only for roles the endpoint accepts. The ENFORCEMENT is
            requireRole(["admin","dispatcher"]) on POST /api/fleet — this is the
            display mirror, never the gate (C-2). */}
        {!disabled && tripSettings?.fleetAssetsEnabled === true && canCreateFleetAsset(me?.role) && (
          <KitButton
            variant="outline"
            size="icon"
            className="size-10 shrink-0"
            onClick={() => setCreateOpen(true)}
            aria-label={`Add ${kind}`}
            title={`Add ${kind}`}
          >
            <Plus className="w-4 h-4" weight="bold" />
          </KitButton>
        )}
      </div>
      <FleetCreateDialog
        kind={kind}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={created}
      />
    </div>
  );
}
