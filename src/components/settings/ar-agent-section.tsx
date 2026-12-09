"use client";

/**
 * AR Collections Agent settings card (Stage 4). Sits on the Notifications tab
 * (same "org operational policy" grant as the delivery-prefs toggles it lives
 * next to — owner/admin, mirroring PUT /api/agent-config's requireRole).
 *
 * Mirrors NotificationsSection's card/layout/typography: a kill switch Switch,
 * an autonomy Select with plain-language descriptions, and two small number
 * inputs for the daily caps. All state comes from useAgentConfig/
 * useUpdateAgentConfig (C-4 — no useState(serverConfig) copy); the Save button
 * only fires on a real dirty diff, matching CompanySection's dirty-tracking.
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/kit/toast";
import { Robot } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Switch } from "@/components/kit/switch";
import { Input } from "@/components/kit/input";
import { Button } from "@/components/kit/button";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  useAgentConfig,
  useUpdateAgentConfig,
  type AgentConfig,
} from "@/lib/hooks/use-agent-config";

/** Every value the STORED column may hold — WIDER than `AgentConfig["autonomy"]`
 *  on purpose, so the copy lookup below still renders a label for a row written
 *  before na-policy-v1 was signed. The server coerces those to `draft-only` on
 *  read, so this is defence, not a live case. */
type StoredAutonomy = "draft-only" | "auto-level-1" | "full-auto";

const AUTONOMY_COPY: Record<StoredAutonomy, { label: string; description: string }> = {
  "draft-only": {
    label: "Draft only",
    description: "Every email needs your approval — nothing sends on its own.",
  },
  // The two legacy tiers keep their copy so a config row STORED before the
  // na-policy-v1 signature still renders a label instead of crashing this
  // lookup. They are no longer offered — see SELECTABLE_AUTONOMY.
  "auto-level-1": {
    label: "Auto level 1 (retired)",
    description:
      "Retired. Autonomy above draft-only requires the signed §4.4 gate; the server auto-send ceiling is 0.",
  },
  "full-auto": {
    label: "Full auto (retired)",
    description:
      "Retired. Autonomy above draft-only requires the signed §4.4 gate; the server auto-send ceiling is 0.",
  },
};

/**
 * What this control may OFFER. Signed `na-policy-v1` Decision 3 fixes autonomy
 * at `draft-only`, and `arAgentConfigSchema` (src/lib/validation.ts) now 400s
 * anything else — so offering the retired tiers here would be a picker whose
 * every other choice fails on save. Hardcoded rather than imported from
 * `@/lib/ar-agent/config`'s `SERVER_ACCEPTED_AUTONOMY`: that module is
 * `server-only` and this is a "use client" component (DEFECT_LOG C-8).
 *
 * EXPORTED SO THE DUPLICATION IS TESTED, not merely commented. C-8 forces the
 * two lists to be separate literals; nothing but a test can force them to stay
 * EQUAL, and a picker that drifts wider than the server's accepted set is a
 * control whose every extra choice 400s on save.
 * `ar-agent-section.autonomy.test.ts` asserts this list equals
 * `SERVER_ACCEPTED_AUTONOMY` element for element.
 */
export const SELECTABLE_AUTONOMY: AgentConfig["autonomy"][] = ["draft-only"];

export function ARAgentSection() {
  const { data: config, isLoading } = useAgentConfig();
  const update = useUpdateAgentConfig();

  // Local form mirrors CompanySection's hydrate-once pattern: a ref guard
  // decides whether to hydrate (never re-hydrates on an unrelated cache
  // refresh, so an in-progress edit is never clobbered). Intentional one-shot
  // sync from the fetched config into local form state — the sanctioned shape
  // dispatch-board.tsx already disables the same lint rule for.
  const [form, setForm] = useState<AgentConfig | null>(null);
  const hydrated = useRef(false);
  useEffect(() => {
    if (!config || hydrated.current) return;
    hydrated.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForm(config);
  }, [config]);

  if (isLoading || !form) {
    return (
      <Card className="gap-4 p-6 sm:p-8 animate-pulse">
        <div className="h-5 w-48 rounded bg-muted" />
        <div className="h-16 rounded bg-muted/60" />
      </Card>
    );
  }

  const dirty =
    !!config &&
    (form.enabled !== config.enabled ||
      form.autonomy !== config.autonomy ||
      form.maxAutoSendsPerDay !== config.maxAutoSendsPerDay ||
      form.maxPerBrokerPerDay !== config.maxPerBrokerPerDay);

  const set = <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) =>
    setForm((f) => (f ? { ...f, [key]: value } : f));

  const handleSave = async () => {
    try {
      const saved = await update.mutateAsync({
        enabled: form.enabled,
        autonomy: form.autonomy,
        maxAutoSendsPerDay: form.maxAutoSendsPerDay,
        maxPerBrokerPerDay: form.maxPerBrokerPerDay,
      });
      setForm(saved);
      toast.success("Collections automation settings saved.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save.");
    }
  };

  const clampInt = (raw: string, fallback: number): number => {
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };

  return (
    <Card className="gap-6 p-6 sm:p-8">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <Robot className="w-5 h-5 text-muted-foreground shrink-0" weight="duotone" />
          <div>
            <h3 className="text-sm font-bold text-foreground">Collections automation</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Drafts payment reminders for past-due invoices. Review every draft in Decisions before it sends.
            </p>
          </div>
        </div>
        <Switch
          checked={form.enabled}
          disabled={update.isPending}
          onCheckedChange={(v) => set("enabled", v)}
          aria-label="Enable collections automation"
        />
      </div>

      <div className={form.enabled ? "space-y-5" : "space-y-5 pointer-events-none"}>
        <Field description={AUTONOMY_COPY[form.autonomy].description}>
          <FieldLabel>Autonomy</FieldLabel>
          <FieldControl>
            <Select
              value={form.autonomy}
              onValueChange={(v) => set("autonomy", v as AgentConfig["autonomy"])}
              disabled={!form.enabled || update.isPending}
            >
              <SelectTrigger aria-label="Autonomy" className="w-full sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SELECTABLE_AUTONOMY.map((v) => (
                  <SelectItem key={v} value={v}>
                    {AUTONOMY_COPY[v].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldControl>
        </Field>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field description="Org-wide ceiling on automatic sends per day.">
            <FieldLabel>Max auto-sends / day</FieldLabel>
            <FieldControl>
              <Input
                type="number"
                min={0}
                inputMode="numeric"
                value={form.maxAutoSendsPerDay}
                disabled={!form.enabled || update.isPending}
                onChange={(e) => set("maxAutoSendsPerDay", clampInt(e.target.value, form.maxAutoSendsPerDay))}
              />
            </FieldControl>
          </Field>
          <Field description="Ceiling per broker per day (blast control).">
            <FieldLabel>Max per broker / day</FieldLabel>
            <FieldControl>
              <Input
                type="number"
                min={0}
                inputMode="numeric"
                value={form.maxPerBrokerPerDay}
                disabled={!form.enabled || update.isPending}
                onChange={(e) => set("maxPerBrokerPerDay", clampInt(e.target.value, form.maxPerBrokerPerDay))}
              />
            </FieldControl>
          </Field>
        </div>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleSave} isLoading={update.isPending} disabled={!dirty || update.isPending}>
          Save changes
        </Button>
      </div>

      {/* R4 — a static doc note, not a live status: whether Resend inbound +
          the AI credential set are actually configured isn't knowable here,
          so this just tells an admin WHERE to look rather than drawing a
          true/false indicator this component can't honestly compute (C-2:
          never fake server-side state as a client-side badge). */}
      <p className="text-xs text-muted-foreground border-t pt-4">
        Replies appear in Decisions when inbound email and AI classification are configured.
      </p>
    </Card>
  );
}
