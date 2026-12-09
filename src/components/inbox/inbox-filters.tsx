"use client";

/**
 * FILTER CHIPS — and `sourceAgent` is a CHIP, never a TAB.
 *
 * That is a deliberate design law, not a styling preference. Tabs partition the
 * queue: with one agent's tab selected, the other agents' work is off-screen AND
 * the header's totals stop describing what the owner is looking at. The surface
 * being replaced had four per-agent tabs, and 88 cards accumulated behind them
 * because no single screen ever showed the whole queue. A chip is additive and
 * removable, the "All" state is the default, and the envelope's totals are
 * recomputed under whatever chip is active (`read.ts`), so the number in the
 * header always describes the rows on the screen.
 *
 * C-8: contract types only.
 */
import { X } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { INBOX_VIEWS, type InboxView } from "@/lib/inbox/list-types";
import { inboxAgentLabel } from "@/lib/inbox/presentation";
import { cn } from "@/lib/utils";

export interface InboxFilterState {
  view: InboxView;
  sourceAgent: string | null;
  kind: string | null;
  q: string;
}

function Chip({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  // MERGE NOTE (release ← main): a native <button>/<input> pair here would trip
  // the Ant migration ratchet (`antd-migration-guard.test.ts`) that this branch
  // enforces. Same markup contract (aria-pressed toggle chip), on the kit
  // primitives every other filter bar on this branch already uses.
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-7 rounded-full px-3 text-xs font-medium transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-muted"
      )}
    >
      {label}
    </Button>
  );
}

export function InboxFilters({
  value,
  agents,
  onChange,
  onClear,
}: {
  value: InboxFilterState;
  /** Agents present in the loaded rows — see `agentsInView`'s stated limitation. */
  agents: readonly string[];
  onChange: (next: Partial<InboxFilterState>) => void;
  onClear: () => void;
}) {
  const engaged = value.sourceAgent !== null || value.kind !== null || value.q.trim().length > 0;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">View</span>
        {INBOX_VIEWS.map((view) => (
          <Chip
            key={view}
            active={value.view === view}
            label={view === "open" ? "Open work" : "Activity"}
            onClick={() => onChange({ view })}
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">Workstream</span>
        <Chip
          active={value.sourceAgent === null}
          label="All"
          onClick={() => onChange({ sourceAgent: null })}
        />
        {agents.map((agent) => (
          <Chip
            key={agent}
            active={value.sourceAgent === agent}
            label={inboxAgentLabel(agent)}
            onClick={() => onChange({ sourceAgent: value.sourceAgent === agent ? null : agent })}
          />
        ))}
      </div>

      <div className="flex min-w-56 flex-1 flex-wrap items-center gap-2">
        <Input
          type="search"
          value={value.q}
          onChange={(event) => onChange({ q: event.target.value })}
          placeholder="Search this work"
          aria-label="Search decisions"
          className="h-9 w-full min-w-48 flex-1 rounded-md border border-border bg-background px-3 text-sm"
        />
        {engaged && (
          <Button size="sm" variant="ghost" onClick={onClear}>
            <X className="size-4" aria-hidden /> Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}
