"use client";

import { useRef, useState } from "react";
import { Modal } from "antd";
import { Button } from "@/components/kit/button";
import { DatePicker } from "@/components/kit/date-picker";
import { daysUntilDue, formatDateUTC, toDayStringUTC } from "@/lib/date-utils";

/** Readable ledger date; edits commit only after Save and keep failures in view. */
export function DueDateCell({ reference, dueDate, paid, onEdit }: {
  reference: string; dueDate: string | null | undefined; paid: boolean; onEdit: (trigger: HTMLElement) => void;
}) {
  const days = daysUntilDue(dueDate);
  return <Button variant="ghost" size="sm" className="h-auto min-h-8 w-full justify-start px-0 text-left" aria-label={`Edit due date for load ${reference}`} onClick={(event) => onEdit(event.currentTarget)}>
    <span className="flex flex-col text-xs tabular-nums">
      <span>{dueDate ? formatDateUTC(new Date(dueDate)) : "Not set"}</span>
      {!paid && days != null && days < 0 && <span className="text-danger">{Math.abs(days)}d past due</span>}
    </span>
  </Button>;
}

/** Mounted above filtered rows so optimistic updates cannot discard a draft. */
export function DueDateEditor({ loadId, reference, dueDate, returnFocusTarget, onClose, onSave }: {
  loadId: string;
  reference: string;
  dueDate: string | null | undefined;
  returnFocusTarget: HTMLElement;
  onClose: () => void;
  onSave: (id: string, date: string | null) => void | Promise<unknown>;
}) {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState<string | null>(() => dueDate ? toDayStringUTC(new Date(dueDate)) : null);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => { if (!saving) setOpen(false); };
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try { await onSave(loadId, draft); setOpen(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the due date. Try again."); }
    finally { savingRef.current = false; setSaving(false); }
  };
  return (
    <Modal title={`Due date · ${reference}`} open={open} onCancel={close} onOk={() => void save()} okText="Save" cancelText="Cancel" confirmLoading={saving} okButtonProps={{ "aria-label": "Save", "aria-busy": saving, disabled: saving }} closable={!saving} mask={{ closable: !saving }} keyboard={!saving} cancelButtonProps={{ disabled: saving }} destroyOnHidden afterClose={() => {
      if (returnFocusTarget.isConnected) returnFocusTarget.focus({ preventScroll: true });
      else document.querySelector<HTMLInputElement>('[aria-label="Search loads"]')?.focus({ preventScroll: true });
      onClose();
    }}>
      <p className="mb-2 text-sm font-medium">Invoice due date</p>
      <DatePicker value={draft ?? undefined} onChange={(value) => setDraft(value || null)} ariaLabel={`Due date for load ${reference}`} className="w-full" />
      <p className="mt-2 text-xs text-muted-foreground">Clear the date to leave it unset. Changes apply when you save.</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </Modal>
  );
}
