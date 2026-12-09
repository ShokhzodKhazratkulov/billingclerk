"use client";

/**
 * Add / edit ONE violation line (SAF-5). The fine is typed in DOLLARS and
 * becomes integer cents at THIS submit edge through fineInputToCents (C-5):
 * "500,00", "abc" and "" are refused with a sentence, never read as 500 or
 * 0; the wire carries `fineCents` as an integer. The parent's outOfService /
 * totalFineCents are never typed anywhere — the server derives them.
 */
import { useState } from "react";
import { Button } from "@/components/kit/button";
import { DatePicker } from "@/components/kit/date-picker";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { Input } from "@/components/kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { Switch } from "@/components/kit/switch";
import { Textarea } from "@/components/kit/textarea";
import { toDayStringUTC } from "@/lib/date-utils";
import { toCSVDecimal } from "@/lib/money";
import { fineInputToCents } from "@/lib/roadside/fine-input";
import { ROADSIDE_UNIT_TYPES, ROADSIDE_UNIT_TYPE_LABELS, type RoadsideUnitType } from "@/lib/roadside/vocabulary";
import type { RoadsideViolationRow } from "@/lib/hooks/use-roadside";

const FINE_REASON = {
  empty: "Enter a fine amount — $0 is fine for a warning.",
  unreadable: "Enter a dollar amount like 500.00 (no locale commas).",
  "too-large": "Fines above $1,000,000 can't be recorded here.",
} as const;

export function RoadsideViolationForm({
  initial,
  busy = false,
  onSubmit,
  onCancel,
}: {
  initial?: RoadsideViolationRow | null;
  busy?: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [section, setSection] = useState(initial?.section ?? "");
  const [code, setCode] = useState(initial?.code ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [unitType, setUnitType] = useState<RoadsideUnitType>(initial?.unitType ?? "Truck");
  const [outOfService, setOutOfService] = useState(initial?.outOfService ?? false);
  const [fine, setFine] = useState(initial ? toCSVDecimal(initial.fineCents) : "0");
  const [correctedAt, setCorrectedAt] = useState(initial?.correctedAt ? toDayStringUTC(new Date(initial.correctedAt)) : "");
  const [correctionNote, setCorrectionNote] = useState(initial?.correctionNote ?? "");
  const [fineError, setFineError] = useState<string | null>(null);

  const submit = () => {
    const parsed = fineInputToCents(fine);
    if (!parsed.ok) {
      setFineError(FINE_REASON[parsed.reason]);
      return;
    }
    setFineError(null);
    onSubmit({
      section: section.trim(),
      code: code.trim() === "" ? null : code.trim(),
      description: description.trim(),
      unitType,
      outOfService,
      fineCents: parsed.cents,
      correctedAt: correctedAt || null,
      correctionNote: correctionNote.trim() === "" ? null : correctionNote.trim(),
    });
  };
  const canSubmit = !busy && section.trim() !== "" && description.trim() !== "";

  return (
    <div className="space-y-3 rounded-lg border border-border p-3" data-testid="roadside-violation-form">
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel>CFR section</FieldLabel>
          <FieldControl><Input aria-label="CFR section" placeholder="393.75(a)(1)" value={section} onChange={(e) => setSection(e.target.value)} /></FieldControl>
        </Field>
        <Field>
          <FieldLabel>Code</FieldLabel>
          <FieldControl><Input aria-label="Violation code" value={code} onChange={(e) => setCode(e.target.value)} /></FieldControl>
        </Field>
        <Field>
          <FieldLabel>Unit</FieldLabel>
          <Select value={unitType} onValueChange={(v) => setUnitType(v as RoadsideUnitType)}>
            <FieldControl>
              <SelectTrigger aria-label="Unit"><SelectValue /></SelectTrigger>
            </FieldControl>
            <SelectContent>
              {ROADSIDE_UNIT_TYPES.map((u) => (
                <SelectItem key={u} value={u}>{ROADSIDE_UNIT_TYPE_LABELS[u]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>Fine (USD)</FieldLabel>
          <FieldControl>
            <Input aria-label="Fine (USD)" inputMode="decimal" placeholder="0.00" value={fine} aria-invalid={fineError ? true : undefined} onChange={(e) => setFine(e.target.value)} />
          </FieldControl>
        </Field>
      </div>
      {fineError ? <p className="text-xs text-danger" role="alert">{fineError}</p> : null}
      <Field>
        <FieldLabel>Description</FieldLabel>
        <FieldControl><Textarea aria-label="Description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></FieldControl>
      </Field>
      <div className="flex items-center gap-2 text-sm">
        <Switch id="roadside-violation-oos" checked={outOfService} onCheckedChange={setOutOfService} aria-label="Out of service" />
        <label htmlFor="roadside-violation-oos">Placed this unit out of service</label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel>Corrected on</FieldLabel>
          <DatePicker value={correctedAt || undefined} onChange={(v) => setCorrectedAt(v ?? "")} ariaLabel="Corrected on" />
        </Field>
        <Field>
          <FieldLabel>Correction note</FieldLabel>
          <FieldControl><Input aria-label="Correction note" value={correctionNote} onChange={(e) => setCorrectionNote(e.target.value)} /></FieldControl>
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button size="sm" onClick={submit} disabled={!canSubmit} isLoading={busy}>
          {initial ? "Save violation" : "Record violation"}
        </Button>
      </div>
    </div>
  );
}
