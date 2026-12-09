"use client";

/**
 * Inline-create dialog for a truck or a trailer (Trip Operations PR 1.2).
 *
 * THIS DIALOG IS THE POINT OF THE WHOLE PR. `Trailer.nominalVehicleCapacity` is
 * plan item P-1 — the input the Phase-4 capacity engine reads — and it has no
 * legacy source anywhere: the 2026-08-11 production census found zero
 * `Driver.trailerType`, zero `Driver.unitCount` and zero Trailer rows. Every
 * capacity value in the system has to be typed by a human, and until this form
 * existed nobody could type one, so P-1 could not be closed by the owner or by
 * an agent. The rest of the selector is delivery mechanism for this box.
 *
 * Also the create affordance of the /fleet workspace (FLT-9): edit, archive
 * and the list live in src/components/fleet/; this dialog stays the ONE
 * create form so the capacity rule above has one home.
 *
 * VALIDATION: `fleetCreateSchema` is a discriminated union on `kind`, shared
 * verbatim with the route, so the client cannot drift from what the server
 * accepts. Field-level rules (unitNumber ≤ 32, capacity 1..20, plateState
 * exactly 2 …) are NOT re-declared here — each one mirrors a named DB CHECK
 * constraint, and hand-copying them into the component would re-open exactly
 * the drift the shared schema exists to close.
 *
 * WHY NOT react-hook-form + zodResolver (the house form idiom): the schema is a
 * discriminated union whose FIELD SET changes with `kind`, so RHF would need
 * the registration set torn down and rebuilt on every toggle. A small
 * controlled draft plus one `safeParse` at submit is less machinery and makes
 * the union the single authority on which fields are required.
 *
 * C-8: imports zod-only modules (fleet-create-schema → fleet-vocabulary) and
 * kit/antd components. No server import reaches this bundle.
 */
import * as React from "react";
import { Modal, Select as AntdSelect, Checkbox as AntdCheckbox } from "antd";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { toast } from "@/components/kit/toast";
import { TRAILER_TYPES } from "@/lib/fleet-vocabulary";
import { fleetCreateSchema } from "@/lib/fleet-create-schema";
import { useCreateFleetAsset, type FleetCreateResult } from "@/lib/hooks/use-fleet";
import type { FleetKind } from "@/lib/fleet-selection";

const LABEL_CLASS = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

/** Blank text reads as "not provided", never as an empty string on the row. */
function orUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Blank number reads as absent; a non-numeric entry stays NaN so the schema
 *  rejects it at the edge instead of Number("") quietly becoming 0. */
function numberOrUndefined(value: string): number | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : Number(trimmed);
}

export function FleetCreateDialog({
  kind,
  open,
  onClose,
  onCreated,
}: {
  kind: FleetKind;
  open: boolean;
  onClose: () => void;
  /** Fires with the minted asset so the caller can assign it immediately —
   *  creating a trailer in order to pick it and then having to pick it again
   *  is the kind of second step that gets a form abandoned. */
  onCreated: (created: FleetCreateResult) => void;
}) {
  const [unitNumber, setUnitNumber] = React.useState("");
  const [vin, setVin] = React.useState("");
  const [make, setMake] = React.useState("");
  const [model, setModel] = React.useState("");
  const [trailerType, setTrailerType] = React.useState<string>(TRAILER_TYPES[0]);
  const [capacity, setCapacity] = React.useState("");
  const [enclosed, setEnclosed] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Explicit label→control association. antd/kit controls are components, not
  // bare <input>s, so a wrapping <label> gives them no accessible name — the
  // htmlFor/id pair does, and it is what jsx-a11y's rule is asking for.
  const base = React.useId();
  const ids = {
    unit: `${base}-unit`,
    make: `${base}-make`,
    model: `${base}-model`,
    type: `${base}-type`,
    capacity: `${base}-capacity`,
    capacityHint: `${base}-capacity-hint`,
    enclosed: `${base}-enclosed`,
    vin: `${base}-vin`,
  };

  const reset = React.useCallback(() => {
    setUnitNumber("");
    setVin("");
    setMake("");
    setModel("");
    setTrailerType(TRAILER_TYPES[0]);
    setCapacity("");
    setEnclosed(false);
    setError(null);
  }, []);

  const create = useCreateFleetAsset({
    onSuccess: (created) => {
      toast.success(`${kind === "truck" ? "Truck" : "Trailer"} ${created.unitNumber} added.`);
      reset();
      onCreated(created);
      onClose();
    },
    // The server owns the refusals this form cannot pre-empt: a 409 on a unit
    // number already taken by a LIVE asset (the unique indexes are partial on
    // archivedAt, so a retired number is reusable by design), and a 403 from
    // requireRole. Surfaced verbatim rather than second-guessed.
    onError: (e) => setError(e.message),
  });

  const submit = () => {
    setError(null);
    const draft =
      kind === "truck"
        ? {
            kind: "truck" as const,
            unitNumber: unitNumber.trim(),
            vin: orUndefined(vin),
            make: orUndefined(make),
            model: orUndefined(model),
          }
        : {
            kind: "trailer" as const,
            unitNumber: unitNumber.trim(),
            vin: orUndefined(vin),
            trailerType,
            nominalVehicleCapacity: numberOrUndefined(capacity),
            enclosed,
          };
    const parsed = fleetCreateSchema.safeParse(draft);
    if (!parsed.success) {
      // First issue only: the form is six fields, so a list would be noise —
      // and the union reports the discriminant's own failures first.
      setError(parsed.error.issues[0]?.message ?? "Check the fields above.");
      return;
    }
    create.mutate(parsed.data);
  };

  const close = () => {
    reset();
    onClose();
  };

  return (
    <Modal
      title={kind === "truck" ? "Add truck" : "Add trailer"}
      open={open}
      onCancel={close}
      width={440}
      destroyOnHidden
      // C-10 (Escape ownership in a nested overlay stack). This modal opens from
      // inside the load Drawer, and that class of bug — one Escape dismissing
      // BOTH layers — has bitten this repo twice. So Escape has exactly ONE
      // owner here: antd's own handler is off (`keyboard={false}`) and the
      // wrapper's handler closes this modal and stops the event, so the drawer
      // behind can never see it. Confirm by hand: Escape closes the dialog and
      // leaves the drawer open.
      keyboard={false}
      wrapProps={{
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          close();
        },
      }}
      footer={[
        <KitButton key="cancel" variant="outline" onClick={close}>
          Cancel
        </KitButton>,
        <KitButton key="save" onClick={submit} isLoading={create.isPending}>
          {kind === "truck" ? "Add truck" : "Add trailer"}
        </KitButton>,
      ]}
    >
      <div className="space-y-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.unit} className={LABEL_CLASS}>
            Unit number
          </label>
          <Input
            id={ids.unit}
            value={unitNumber}
            onChange={(event) => setUnitNumber(event.target.value)}
            placeholder="e.g. 101"
            autoFocus
          />
        </div>

        {kind === "truck" ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.make} className={LABEL_CLASS}>Make</label>
              <Input id={ids.make} value={make} onChange={(e) => setMake(e.target.value)} placeholder="Freightliner" />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.model} className={LABEL_CLASS}>Model</label>
              <Input id={ids.model} value={model} onChange={(e) => setModel(e.target.value)} placeholder="Cascadia" />
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.type} className={LABEL_CLASS}>Type</label>
                <AntdSelect
                  id={ids.type}
                  value={trailerType}
                  onChange={(value) => setTrailerType(value)}
                  className="h-9"
                  options={TRAILER_TYPES.map((t) => ({ value: t, label: t }))}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.capacity} className={LABEL_CLASS}>Capacity (cars)</label>
                <Input
                  id={ids.capacity}
                  type="number"
                  min={1}
                  max={20}
                  value={capacity}
                  onChange={(event) => setCapacity(event.target.value)}
                  placeholder="e.g. 7"
                  aria-describedby={ids.capacityHint}
                />
              </div>
            </div>
            {/* Stated, not implied: this number is the one the readiness gate
                will refuse to guess. A trailer saved with the wrong capacity is
                worse than one not saved at all, because the engine trusts it. */}
            <p id={ids.capacityHint} className="text-xs text-muted-foreground">
              How many vehicles this trailer carries when fully loaded. The capacity check uses
              this number — there is no default and nothing else to derive it from.
            </p>
            <div className="flex items-center gap-2">
              <AntdCheckbox
                id={ids.enclosed}
                checked={enclosed}
                onChange={(event) => setEnclosed(event.target.checked)}
              />
              <label htmlFor={ids.enclosed} className="text-sm text-foreground">Enclosed</label>
            </div>
          </>
        )}

        <div className="flex flex-col gap-1">
          <label htmlFor={ids.vin} className={LABEL_CLASS}>
            VIN <span className="normal-case font-normal">(optional)</span>
          </label>
          <Input
            id={ids.vin}
            value={vin}
            onChange={(event) => setVin(event.target.value)}
            placeholder="As printed on the unit"
            className="font-mono"
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
