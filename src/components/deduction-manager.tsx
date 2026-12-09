"use client";

/**
 * Phase S — Driver deduction manager. A slide-over (Sheet) that manages ONE
 * driver's deduction CONFIG that feeds every future statement:
 *   - Recurring deductions: a flat + per-mile charge applied each statement
 *     (e.g. an admin fee, an ELD lease). Toggle active without deleting.
 *   - Deduction plans: an amortized total drawn down over N installments
 *     (e.g. a $1,200 damage claim over 12 weeks). Shows draw progress + the
 *     remaining balance, cancellable while Active.
 *
 * Data flows through the driver-scoped use-deductions hooks — every mutation
 * invalidates its query family and toasts the server error by default.
 *
 * Money discipline (AGENTS.md): the API speaks INTEGER CENTS. Dollar inputs are
 * plain text fields parsed via money.toCents at the submit boundary — never a
 * type=number float piped straight to the wire. Reads render via formatUSD.
 */
import React, { useState } from "react";
import { toast } from "@/components/kit/toast";
import { Plus } from "@/components/kit/icons";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/kit/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Input } from "@/components/kit/input";
import { Button } from "@/components/kit/button";
import { Switch } from "@/components/kit/switch";
import { Progress } from "@/components/kit/progress";
import { Badge } from "@/components/kit/badge";
import { Separator } from "@/components/kit/separator";
import { Skeleton } from "@/components/kit/skeleton";
import { useConfirm } from "@/components/kit/confirm";
import { formatUSD, toCents } from "@/lib/money";
import { DEDUCTION_CATEGORIES } from "@/lib/deduction-categories";
import { useDrivers } from "@/lib/hooks/use-loads";
import {
  useDeductionPlans,
  useRecurringDeductions,
  useCreateDeductionPlan,
  useUpdateDeductionPlan,
  useCreateRecurringDeduction,
  useUpdateRecurringDeduction,
  type DeductionPlan,
  type RecurringDeduction,
} from "@/lib/hooks/use-deductions";

interface DeductionManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The driver the settlement builder currently has selected, if any. */
  initialDriverId?: string;
}

/**
 * The panel. Driver picker at top; below it the recurring list + add form and
 * the plans list + add form. Reuses the settlements section's driver-list
 * pattern (all drivers, including Inactive — a retired driver may still have a
 * final settlement with deductions to draw down).
 */
export const DeductionManager: React.FC<DeductionManagerProps> = ({
  open,
  onOpenChange,
  initialDriverId,
}) => {
  const { data: drivers = [] } = useDrivers();
  // Derived default (no setState-in-effect): the passed-in driver, else the
  // first driver, until the user explicitly picks one in the panel.
  const [picked, setPicked] = useState("");
  const driverId = picked || initialDriverId || drivers[0]?.id || "";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-screen max-w-none sm:w-[560px] sm:max-w-[94vw]">
        <SheetHeader>
          <SheetTitle>Driver deductions</SheetTitle>
          <SheetDescription>
            Recurring charges and amortized plans that apply to this driver&rsquo;s future statements.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-muted-foreground">Driver</span>
            {drivers.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add a driver first.</p>
            ) : (
              <Select value={driverId} onValueChange={setPicked}>
                <SelectTrigger className="w-full" aria-label="Driver">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {drivers.map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </label>

          {driverId && (
            <>
              <RecurringPanel driverId={driverId} />
              <Separator />
              <PlansPanel driverId={driverId} />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};

// ─── Recurring deductions ────────────────────────────────────────────────────

// Keep the "Uncategorized" option on a stable sentinel that translates to null
// at the submit boundary (P2-3).
const UNCATEGORIZED = "__none__";

const RecurringPanel: React.FC<{ driverId: string }> = ({ driverId }) => {
  const { data: recurring = [], isLoading } = useRecurringDeductions(driverId);
  const update = useUpdateRecurringDeduction();
  const create = useCreateRecurringDeduction();

  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<string>(UNCATEGORIZED);
  const [flat, setFlat] = useState("");
  const [perMile, setPerMile] = useState("");

  const onAdd = () => {
    const desc = description.trim();
    if (!desc) return toast.error("Enter a description.");
    const flatCents = toCents(flat);
    const perMileCents = toCents(perMile);
    if (flatCents === 0 && perMileCents === 0) {
      return toast.error("Enter a flat amount or a per-mile rate.");
    }
    create.mutate(
      {
        driverId,
        description: desc,
        // Sentinel → null (uncategorized); a real category passes straight through.
        category: category === UNCATEGORIZED ? null : category,
        flatCents,
        perMileCents,
      },
      {
        onSuccess: () => {
          setDescription("");
          setCategory(UNCATEGORIZED);
          setFlat("");
          setPerMile("");
        },
      }
    );
  };

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Recurring deductions</h3>
        <p className="text-xs text-muted-foreground">Flat + per-mile, applied to every statement.</p>
      </div>

      <div className="divide-y border rounded-md">
        {isLoading ? (
          <div className="p-3 space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : recurring.length === 0 ? (
          <div className="p-3 text-sm text-muted-foreground">No recurring deductions.</div>
        ) : (
          recurring.map((r) => (
            <RecurringRow
              key={r.id}
              rec={r}
              onToggle={(active) => update.mutate({ id: r.id, active })}
              onCategory={(category) => update.mutate({ id: r.id, category })}
              toggling={update.isPending}
            />
          ))
        )}
      </div>

      {/* Add form */}
      <div className="rounded-md border bg-muted/20 p-3 space-y-2">
        <Input
          placeholder="Description (e.g. ELD lease)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          aria-label="Recurring description"
        />
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-full" aria-label="Recurring category">
            <SelectValue placeholder="Category" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={UNCATEGORIZED}>Uncategorized</SelectItem>
            {DEDUCTION_CATEGORIES.map((c) => (
              <SelectItem key={c} value={c}>{c}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Input
            inputMode="decimal"
            placeholder="Flat $"
            value={flat}
            onChange={(e) => setFlat(e.target.value)}
            aria-label="Recurring flat amount in dollars"
            className="flex-1"
          />
          <Input
            inputMode="decimal"
            placeholder="Per-mile $"
            value={perMile}
            onChange={(e) => setPerMile(e.target.value)}
            aria-label="Recurring per-mile rate in dollars"
            className="flex-1"
          />
          <Button size="sm" onClick={onAdd} isLoading={create.isPending}>
            <Plus weight="bold" className="w-3 h-3" /> Add
          </Button>
        </div>
      </div>
    </section>
  );
};

const RecurringRow: React.FC<{
  rec: RecurringDeduction;
  onToggle: (active: boolean) => void;
  onCategory: (category: string | null) => void;
  toggling: boolean;
}> = ({ rec, onToggle, onCategory, toggling }) => (
  <div className="flex items-center justify-between gap-3 px-3 py-2.5">
    <div className="min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-sm font-medium text-foreground truncate">{rec.description}</span>
        {/* P2-3 (stack-review F-C): cost-center is EDITABLE on existing rows —
            a mis-categorized deduction would otherwise mis-tag QBO Bill lines
            forever (the backend PATCH always supported recategorizing; only the
            control was missing). Same sentinel↔null translation as the add form. */}
        <Select
          value={rec.category ?? UNCATEGORIZED}
          onValueChange={(v) => onCategory(v === UNCATEGORIZED ? null : v)}
          disabled={toggling}
        >
          <SelectTrigger
            className="h-6 w-auto shrink-0 gap-1 border-dashed px-2 text-[10px] font-medium"
            aria-label={`Category for ${rec.description}`}
          >
            <SelectValue placeholder="Category" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={UNCATEGORIZED}>Uncategorized</SelectItem>
            {DEDUCTION_CATEGORIES.map((c) => (
              <SelectItem key={c} value={c}>{c}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">
        {formatUSD(rec.flatCents)} flat
        {rec.perMileCents > 0 && <> · {formatUSD(rec.perMileCents)}/mi</>}
      </div>
    </div>
    <label className="flex items-center gap-2 shrink-0">
      <span className="text-xs text-muted-foreground">{rec.active ? "Active" : "Off"}</span>
      <Switch
        checked={rec.active}
        onCheckedChange={onToggle}
        disabled={toggling}
        aria-label={`Toggle ${rec.description}`}
      />
    </label>
  </div>
);

// ─── Deduction plans ─────────────────────────────────────────────────────────

const PlansPanel: React.FC<{ driverId: string }> = ({ driverId }) => {
  const { data: plans = [], isLoading } = useDeductionPlans(driverId);
  const create = useCreateDeductionPlan();
  const update = useUpdateDeductionPlan();
  const confirm = useConfirm();

  const [description, setDescription] = useState("");
  const [total, setTotal] = useState("");
  const [installments, setInstallments] = useState("");

  const onAdd = () => {
    const desc = description.trim();
    if (!desc) return toast.error("Enter a description.");
    const totalAmountCents = toCents(total);
    if (totalAmountCents <= 0) return toast.error("Enter a total greater than $0.");
    const n = parseInt(installments, 10);
    if (!Number.isInteger(n) || n < 1) return toast.error("Enter a whole number of installments (1 or more).");
    create.mutate(
      { driverId, description: desc, totalAmountCents, installments: n },
      {
        onSuccess: () => {
          setDescription("");
          setTotal("");
          setInstallments("");
        },
      }
    );
  };

  const onCancel = async (plan: DeductionPlan) => {
    const ok = await confirm({
      title: `Cancel plan "${plan.description}"?`,
      body:
        `Stops drawing future installments. ${formatUSD(plan.appliedCents)} of ` +
        `${formatUSD(plan.totalAmountCents)} has already been drawn and stays on past statements.`,
      confirmLabel: "Cancel plan",
      destructive: true,
    });
    if (ok) update.mutate({ id: plan.id, action: "cancel" });
  };

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Deduction plans</h3>
        <p className="text-xs text-muted-foreground">An amortized total drawn down over installments.</p>
      </div>

      <div className="space-y-2">
        {isLoading ? (
          <div className="rounded-md border p-3 space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-2 w-full" />
          </div>
        ) : plans.length === 0 ? (
          <div className="rounded-md border p-3 text-sm text-muted-foreground">No deduction plans.</div>
        ) : (
          plans.map((p) => (
            <PlanRow
              key={p.id}
              plan={p}
              onCancel={() => void onCancel(p)}
              cancelling={update.isPending}
            />
          ))
        )}
      </div>

      {/* Add form */}
      <div className="rounded-md border bg-muted/20 p-3 space-y-2">
        <Input
          placeholder="Description (e.g. Damage claim)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          aria-label="Plan description"
        />
        <div className="flex items-center gap-2">
          <Input
            inputMode="decimal"
            placeholder="Total $"
            value={total}
            onChange={(e) => setTotal(e.target.value)}
            aria-label="Plan total in dollars"
            className="flex-1"
          />
          <Input
            inputMode="numeric"
            placeholder="Installments"
            value={installments}
            onChange={(e) => setInstallments(e.target.value)}
            aria-label="Number of installments"
            className="w-32"
          />
          <Button size="sm" onClick={onAdd} isLoading={create.isPending}>
            <Plus weight="bold" className="w-3 h-3" /> Add
          </Button>
        </div>
      </div>
    </section>
  );
};

const PlanRow: React.FC<{
  plan: DeductionPlan;
  onCancel: () => void;
  cancelling: boolean;
}> = ({ plan, onCancel, cancelling }) => {
  const remainingCents = Math.max(plan.totalAmountCents - plan.appliedCents, 0);
  // Drawn count from applied vs per-installment; guarded against a 0 per-installment.
  const drawn =
    plan.perInstallmentCents > 0
      ? Math.min(Math.round(plan.appliedCents / plan.perInstallmentCents), plan.installments)
      : plan.appliedCents >= plan.totalAmountCents
      ? plan.installments
      : 0;
  const pct = plan.totalAmountCents > 0 ? (plan.appliedCents / plan.totalAmountCents) * 100 : 0;
  const isActive = plan.status === "Active";

  return (
    <div className="rounded-md border p-3 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground truncate">{plan.description}</div>
          <div className="text-xs text-muted-foreground tabular-nums">
            {formatUSD(plan.totalAmountCents)} total · {formatUSD(plan.perInstallmentCents)}/installment
          </div>
        </div>
        {isActive ? (
          <Button
            variant="destructive"
            size="sm"
            onClick={onCancel}
            isLoading={cancelling}
            className="shrink-0"
          >
            Cancel
          </Button>
        ) : (
          <Badge variant="secondary" className="shrink-0">{plan.status}</Badge>
        )}
      </div>
      <Progress value={Math.min(pct, 100)} />
      <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
        <span>{drawn} of {plan.installments} drawn</span>
        <span>{formatUSD(remainingCents)} remaining</span>
      </div>
    </div>
  );
};
