"use client";

/**
 * Fuel-card statement import (REF §4.1 "Fuel-card + toll import"; C-16 by
 * construction): the operator picks ANY CSV, maps its columns to the ledger's
 * fields (a header guess pre-fills, nothing commits on a guess), sees every
 * parsed row and every rejected row, then commits. The browser parses with
 * fuel/csv.ts; the server re-validates each row, resolves units by number,
 * fingerprints and skips duplicates, and reports unresolved rows back.
 */
import * as React from "react";
import { Modal, Select as AntdSelect, Checkbox as AntdCheckbox } from "antd";
import { KitButton } from "@/components/kit/button";
import { Badge } from "@/components/kit/badge";
import { toast } from "@/components/kit/toast";
import { formatUSD } from "@/lib/money";
import { formatGallons } from "@/lib/fuel/derive";
import { guessMapping, mapFuelRows, parseCsv, type FuelColumnMapping, type MappedFuelRow } from "@/lib/fuel/csv";
import { FUEL_IMPORT_DATE_FORMATS, FUEL_PRODUCTS, MAX_IMPORT_ROWS, type FuelImportDateFormat, type FuelProduct } from "@/lib/fuel/vocabulary";
import { useImportFuel, type FuelImportOutcome } from "@/lib/hooks/use-fuel";

const FIELDS: Array<{ key: keyof FuelColumnMapping; label: string; required: boolean }> = [
  { key: "purchasedOn", label: "Date", required: true },
  { key: "unitNumber", label: "Unit number", required: true },
  { key: "gallons", label: "Gallons", required: true },
  { key: "total", label: "Total amount", required: true },
  { key: "jurisdiction", label: "State / province", required: true },
  { key: "driverName", label: "Driver name", required: false },
  { key: "vendorName", label: "Vendor", required: false },
  { key: "location", label: "City", required: false },
  { key: "odometer", label: "Odometer", required: false },
  { key: "cardRef", label: "Card", required: false },
  { key: "receiptRef", label: "Receipt / transaction #", required: false },
  { key: "productType", label: "Product", required: false },
];
const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

export function FuelImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [fileName, setFileName] = React.useState("");
  const [rows, setRows] = React.useState<string[][]>([]);
  const [hasHeader, setHasHeader] = React.useState(true);
  const [dateFormat, setDateFormat] = React.useState<FuelImportDateFormat>("MM/DD/YYYY");
  const [defaultProduct, setDefaultProduct] = React.useState<FuelProduct>("Diesel");
  const [mapping, setMapping] = React.useState<Partial<FuelColumnMapping>>({});
  const [outcome, setOutcome] = React.useState<FuelImportOutcome | null>(null);
  const importRows = useImportFuel({ onSuccess: (o) => { setOutcome(o); toast.success(`${o.inserted} purchase${o.inserted === 1 ? "" : "s"} imported`); }, onError: (e) => toast.error(e.message) });

  const onFile = async (file: File) => {
    const text = await file.text();
    const parsed = parseCsv(text);
    setFileName(file.name);
    setRows(parsed);
    setOutcome(null);
    setMapping(parsed[0] ? guessMapping(parsed[0]) : {});
  };
  const header = rows[0] ?? [];
  const columnOptions = header.map((h, i) => ({ value: i, label: hasHeader ? `${h || `(column ${i + 1})`}` : `Column ${i + 1}` }));
  const complete = FIELDS.filter((f) => f.required).every((f) => mapping[f.key] !== undefined && mapping[f.key]! >= 0);
  const preview = React.useMemo(() => {
    if (!complete || rows.length === 0) return null;
    return mapFuelRows(rows, mapping as FuelColumnMapping, { hasHeader, dateFormat, defaultProduct });
  }, [complete, rows, mapping, hasHeader, dateFormat, defaultProduct]);

  const commit = () => {
    if (!preview || preview.rows.length === 0) return;
    importRows.mutate({ fileName: fileName.slice(0, 200), dateFormat, rows: preview.rows });
  };

  return (
    <Modal title="Import fuel-card statement" open={open} onCancel={onClose} width={860} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[
        <KitButton key="close" variant="outline" onClick={onClose}>{outcome ? "Done" : "Cancel"}</KitButton>,
        <KitButton key="import" onClick={commit} isLoading={importRows.isPending} disabled={!preview || preview.rows.length === 0 || Boolean(outcome)}>
          {preview ? `Import ${preview.rows.length} row${preview.rows.length === 1 ? "" : "s"}` : "Import"}
        </KitButton>,
      ]}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="fuel-import-file" className={LABEL}>CSV file</label>
            <input id="fuel-import-file" type="file" accept=".csv,text/csv" className="text-sm" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
          </div>
          <div className="flex flex-col gap-1">
            <span className={LABEL}>Date format</span>
            <AntdSelect value={dateFormat} onChange={(v) => setDateFormat(v)} className="h-9 w-40" options={FUEL_IMPORT_DATE_FORMATS.map((f) => ({ value: f, label: f }))} aria-label="Date format" />
          </div>
          <div className="flex flex-col gap-1">
            <span className={LABEL}>Product when no column</span>
            <AntdSelect value={defaultProduct} onChange={(v) => setDefaultProduct(v)} className="h-9 w-32" options={FUEL_PRODUCTS.map((p) => ({ value: p, label: p }))} aria-label="Default product" />
          </div>
          <span className="flex items-center gap-2 pb-2">
            <AntdCheckbox id="fuel-import-header" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} />
            <label htmlFor="fuel-import-header" className="text-sm">First row is a header</label>
          </span>
        </div>
        {rows.length > 0 ? (
          <>
            <p className="text-xs text-muted-foreground">{fileName} · {rows.length - (hasHeader ? 1 : 0)} rows{rows.length - (hasHeader ? 1 : 0) > MAX_IMPORT_ROWS ? ` (only the first ${MAX_IMPORT_ROWS.toLocaleString()} import per file)` : ""}. Map every required field; the preview updates as you go.</p>
            <div className="grid grid-cols-2 gap-x-6 gap-y-2 md:grid-cols-3">
              {FIELDS.map((f) => (
                <div key={f.key} className="flex flex-col gap-1">
                  <span className={LABEL}>{f.label}{f.required ? " *" : ""}</span>
                  <AntdSelect value={mapping[f.key] === undefined || mapping[f.key]! < 0 ? undefined : mapping[f.key]} onChange={(v) => setMapping((m) => ({ ...m, [f.key]: v ?? -1 }))} allowClear className="h-9" options={columnOptions} placeholder="Not in file" aria-label={f.label} />
                </div>
              ))}
            </div>
          </>
        ) : null}
        {preview ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2 text-sm">
              <Badge variant="success">{preview.rows.length} ready</Badge>
              {preview.errors.length ? <Badge variant="error">{preview.errors.length} rejected</Badge> : null}
              {preview.truncated ? <Badge variant="warning">truncated at {MAX_IMPORT_ROWS.toLocaleString()}</Badge> : null}
            </div>
            <div className="max-h-56 overflow-auto rounded-md border border-border text-xs">
              {preview.rows.slice(0, 50).map((r: MappedFuelRow) => (
                <div key={r.rowNumber} className="grid grid-cols-[50px_90px_70px_1fr_80px_90px] gap-2 border-b border-border/60 px-2 py-1">
                  <span className="text-muted-foreground">#{r.rowNumber}</span><span>{r.purchasedOn}</span><span>{r.unitNumber}</span><span className="truncate">{[r.vendorName, r.location].filter(Boolean).join(" · ") || "—"} · {r.jurisdiction} · {r.productType}</span>
                  <span className="text-right tabular-nums">{formatGallons(r.gallonsThousandths)}</span><span className="text-right tabular-nums">{formatUSD(r.totalCents)}</span>
                </div>
              ))}
              {preview.rows.length > 50 ? <p className="px-2 py-1 text-muted-foreground">… and {preview.rows.length - 50} more</p> : null}
            </div>
            {preview.errors.length ? (
              <div className="max-h-32 overflow-auto rounded-md border border-danger/40 p-2 text-xs">
                {preview.errors.slice(0, 40).map((e, i) => <p key={i}>Row {e.rowNumber}: {e.field} — {e.message}</p>)}
                {preview.errors.length > 40 ? <p className="text-muted-foreground">… and {preview.errors.length - 40} more</p> : null}
              </div>
            ) : null}
          </div>
        ) : rows.length > 0 ? <p className="text-sm text-muted-foreground">Map the required fields to see the preview.</p> : null}
        {outcome ? (
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <p><strong>{outcome.inserted}</strong> imported · <strong>{outcome.duplicates}</strong> already on the ledger (skipped){outcome.unresolved.length ? <> · <strong>{outcome.unresolved.length}</strong> not imported</> : null}</p>
            {outcome.unresolved.length ? (
              <ul className="mt-1 max-h-32 overflow-auto text-xs text-muted-foreground">
                {outcome.unresolved.slice(0, 40).map((u) => <li key={u.rowNumber}>Row {u.rowNumber}: {u.reason === "unit-not-found" ? `no active truck numbered "${u.unitNumber}"` : "driver name not found"}</li>)}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
