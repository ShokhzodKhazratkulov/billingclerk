"use client";

import * as React from "react";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { Button } from "@/components/kit/button";
import { formatDateUTC } from "@/lib/date-utils";
import { cn } from "@/lib/utils";

/** The drawer uses this registry to confirm before closing a field with unsaved changes. */
export const LoadFieldDraftContext = React.createContext<(id: string, dirty: boolean) => void>(() => {});

type FieldProps = {
  label: string; value: string; onCommit: (value: string) => Promise<void>;
  type?: string; placeholder?: string; mono?: boolean; full?: boolean; disabled?: boolean;
};

/** Read first; each field has its own explicit, independently persisted edit. */
function EditableField({ label, value, onCommit, type = "text", placeholder, mono, full, disabled = false, date = false }: FieldProps & { date?: boolean }) {
  const id = React.useId();
  const reportDirty = React.useContext(LoadFieldDraftContext);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(value);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const initialValue = React.useRef(value);
  const editButton = React.useRef<HTMLButtonElement>(null);
  const formRef = React.useRef<HTMLFormElement>(null);
  const focusReturn = React.useRef<{ previous: Element | null } | null>(null);
  const dateRef = React.useRef<React.ComponentRef<typeof KitDatePicker>>(null);
  const dirty = editing && draft !== initialValue.current;
  React.useEffect(() => {
    reportDirty(id, dirty);
    return () => reportDirty(id, false);
  }, [dirty, id, reportDirty]);

  React.useLayoutEffect(() => {
    if (editing && date) dateRef.current?.focus();
    if (!editing && focusReturn.current) {
      const { previous } = focusReturn.current;
      focusReturn.current = null;
      if (document.activeElement === document.body || document.activeElement === previous) editButton.current?.focus();
    }
  }, [editing, date]);

  const finish = () => {
    // A completed save may arrive while the operator edits a DIFFERENT field.
    // Only restore focus if this editor still owns it (or its disabled input lost it).
    const active = document.activeElement;
    const ownsFocus = active === document.body || !!formRef.current?.contains(active);
    focusReturn.current = ownsFocus ? { previous: active } : null;
    setEditing(false);
    setError(null);
  };
  const save = async () => {
    if (savingRef.current || disabled) return;
    if (!dirty) { finish(); return; }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onCommit(draft);
      finish();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this field. Try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className={cn("min-w-0 space-y-1.5", full && "col-span-full")}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={editing ? id : undefined} className="text-xs font-medium text-muted-foreground">{label}</label>
        {!editing && !disabled && <Button ref={editButton} variant="ghost" size="sm" aria-label={`Edit ${label}`} onClick={() => { initialValue.current = value; setDraft(value); setError(null); setEditing(true); }}>Edit</Button>}
      </div>
      {editing ? (
        <form ref={formRef} onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-2">
          {date ? <KitDatePicker ref={dateRef} id={id} value={draft || undefined} onChange={(next) => setDraft(next ?? "")} ariaLabel={label} disabled={saving || disabled} className="w-full" /> : (
            <Input id={id} type={type} value={draft} placeholder={placeholder} autoFocus disabled={saving || disabled} onChange={(event) => setDraft(event.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} className={cn("h-10", mono && "font-mono")} />
          )}
          {error && <p id={`${id}-error`} role="alert" className="text-xs text-danger">{error}</p>}
          <div className="flex gap-2">
            <Button type="submit" size="sm" isLoading={saving} disabled={disabled}>Save</Button>
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={finish}>Cancel</Button>
          </div>
        </form>
      ) : <p className={cn("min-h-8 break-words whitespace-pre-wrap text-sm text-foreground", mono && "font-mono", type === "number" && "tabular-nums")}>{value ? (date ? formatDateUTC(value) : value) : <span className="text-muted-foreground">Not set</span>}</p>}
    </div>
  );
}

export function Field(props: FieldProps) { return <EditableField {...props} />; }
export function DateField(props: Pick<FieldProps, "label" | "value" | "onCommit" | "disabled">) { return <EditableField {...props} date />; }
