"use client";

/**
 * eBOL public capture — structured damage entries (C-8: zero server imports).
 *
 * v1 captures damage DATAPOINTS (code + area + note) — the graphical diagram
 * is deferred. Codes come from the shared 19-code legend; the collapsible
 * legend renders the full set so a driver standing at the car can decode
 * "MS — Multiple Scratches" without leaving the form. Entries are immediate
 * rows (POST/DELETE against the token routes); the parent owns the list.
 */
import * as React from "react";
import { X, Plus } from "@phosphor-icons/react";
import { tmaToast as toast } from "@/components/tma/tma-toast";
import { requestJson } from "@/lib/hooks/request-json";
import { DAMAGE_CODES, DAMAGE_CODE_LIST, type DamageCode, type FrameViewValue } from "@/lib/inspection-shared";
import { FRAME_VIEWS } from "@/lib/vehicle-frames";
import { Input } from "@/components/tma/tma-form-controls";
import { Button } from "@/components/tma/tma-button";

export interface InspectDamage {
  id: string;
  code: string;
  area: string | null;
  note: string | null;
  // S4 car-frame marker placement — null on a list-only entry (no diagram tap).
  view?: FrameViewValue | null;
  x?: number | null;
  y?: number | null;
}

export function DamageSection({
  token,
  damages,
  onDamagesChange,
  signed,
  onPhaseSigned,
}: {
  token: string;
  damages: InspectDamage[];
  onDamagesChange: React.Dispatch<React.SetStateAction<InspectDamage[]>>;
  signed: boolean;
  onPhaseSigned: () => void;
}) {
  const [adding, setAdding] = React.useState(false);
  const [code, setCode] = React.useState<DamageCode>("S");
  const [area, setArea] = React.useState("");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const handleAlreadySigned = (message: string): boolean => {
    if (message.includes("already been signed")) {
      onPhaseSigned();
      return true;
    }
    return false;
  };

  const addDamage = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await requestJson<{ damage: InspectDamage }>("/api/inspect/damage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          code,
          area: area.trim() || null,
          note: note.trim() || null,
        }),
      });
      onDamagesChange((prev) => [...prev, res.damage]);
      setArea("");
      setNote("");
      setAdding(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't add damage";
      if (!handleAlreadySigned(message)) toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const deleteDamage = async (id: string) => {
    try {
      await requestJson<{ ok: true }>(
        `/api/inspect/damage?token=${encodeURIComponent(token)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      onDamagesChange((prev) => prev.filter((d) => d.id !== id));
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't delete damage";
      if (!handleAlreadySigned(message)) toast.error(message);
    }
  };

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">Damage</h2>

      {damages.length === 0 && (
        <p className="text-sm text-muted-foreground">No damage recorded.</p>
      )}
      {damages.length > 0 && (
        <ul className="divide-y rounded-md border">
          {damages.map((d, i) => (
            <li key={d.id} className="flex items-start gap-2 px-3 py-2.5">
              {/* Shared numbering (index in THIS phase's full damages array) —
                  the same number a frame marker for this entry shows, so the
                  list and the diagram cross-reference each other. */}
              <span className="tma-type-caption mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground">
                {i + 1}
              </span>
              <span className="mt-0.5 inline-flex shrink-0 items-center rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">
                {d.code}
              </span>
              <span className="min-w-0 flex-1 text-sm">
                <span className="font-medium text-foreground">
                  {DAMAGE_CODES[d.code as DamageCode] ?? d.code}
                </span>
                {d.area && <span className="text-muted-foreground"> · {d.area}</span>}
                {d.view && (
                  <span className="tma-type-caption ml-1 inline-flex items-center rounded-md border border-border px-1 py-0 text-muted-foreground">
                    {FRAME_VIEWS.find((v) => v.value === d.view)?.label ?? d.view}
                  </span>
                )}
                {d.note && <span className="block text-xs text-muted-foreground">{d.note}</span>}
              </span>
              {!signed && (
                <button
                  type="button"
                  aria-label={`Delete ${d.code} damage entry`}
                  onClick={() => deleteDamage(d.id)}
                  className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                >
                  <X className="size-4" weight="bold" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!signed &&
        (adding ? (
          <div className="space-y-2 rounded-md border p-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">Damage code</span>
              <select
                value={code}
                onChange={(e) => setCode(e.target.value as DamageCode)}
                className="h-11 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                {DAMAGE_CODE_LIST.map((c) => (
                  <option key={c} value={c}>
                    {c} — {DAMAGE_CODES[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1" htmlFor="damage-area">
              <span className="text-xs font-medium text-muted-foreground">Area</span>
              <Input
                id="damage-area"
                uiSize="lg"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                placeholder="e.g. left front door"
                maxLength={120}
              />
            </label>
            <label className="flex flex-col gap-1" htmlFor="damage-note">
              <span className="text-xs font-medium text-muted-foreground">Note</span>
              <Input
                id="damage-note"
                uiSize="lg"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional detail"
                maxLength={500}
              />
            </label>
            <div className="flex gap-2 pt-1">
              <Button type="button" className="h-11 flex-1" onClick={addDamage} isLoading={saving}>
                Add
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => setAdding(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full gap-2"
            onClick={() => setAdding(true)}
          >
            <Plus className="size-4" weight="bold" /> Add damage
          </Button>
        ))}

      <details className="rounded-md border px-3 py-2">
        <summary className="flex min-h-[var(--tma-touch-target-min,2.75rem)] cursor-pointer items-center text-sm font-medium text-foreground">
          Damage code legend
        </summary>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
          {DAMAGE_CODE_LIST.map((c) => (
            <div key={c} className="text-xs text-muted-foreground">
              <span className="font-mono font-semibold text-foreground">{c}</span> {DAMAGE_CODES[c]}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
