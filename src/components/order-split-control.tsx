"use client";

import * as React from "react";
import { Scissors } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { useSplitOrder } from "@/lib/hooks/use-order-vehicles";
import type { Driver, Load } from "@/lib/hooks/use-loads";
import { formatUSD, settle, splitCents, toCents, toDollars } from "@/lib/money";
import { companyCutToDriverPay } from "@/lib/margin";

const NO_SPLIT_DRIVER = "__no_split_driver__";

function dollars(cents: number): string {
  return toDollars(cents).toFixed(2);
}

export function OrderSplitControl({ load, drivers }: { load: Load; drivers: Driver[] }) {
  const driverSelectId = React.useId();
  const assigned = React.useMemo(
    () => (load.order?.vehicles ?? []).filter((vehicle) => vehicle.assignedLoadId === load.id),
    [load.id, load.order?.vehicles]
  );
  const canSplit =
    !!load.orderId &&
    assigned.length >= 2 &&
    assigned.length === load.order?.vehicles.length &&
    load.order?.financials?.invoiceStatus === "Pending";
  const [open, setOpen] = React.useState(false);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [driverId, setDriverId] = React.useState("");
  const [sourceGross, setSourceGross] = React.useState("");
  const [sourcePay, setSourcePay] = React.useState("");
  const [newGross, setNewGross] = React.useState("");
  const [newPay, setNewPay] = React.useState("");
  const [dirty, setDirty] = React.useState(false);
  const split = useSplitOrder();
  const version = load.order?.updatedAt;

  // The panel seeds selection/allocations once from props, but a loadsKey
  // invalidation (another session editing the same Order) can refresh `load`
  // while the panel sits open. Reset the whole form on every version change —
  // stale `selected` ids could reference vehicles that no longer exist, and a
  // partial resync (e.g. keep selection, drop allocations) would silently
  // conserve the WRONG Order total. Same pattern as load-vehicle-editor.tsx,
  // except here even a dirty form resets: a half-edited split against a
  // superseded Order is unsafe to keep, not just unsafe to silently overwrite.
  React.useEffect(() => {
    if (!open) return;
    setSelected([]);
    setDriverId("");
    setSourceGross("");
    setSourcePay("");
    setNewGross("");
    setNewPay("");
    if (dirty) toast.info("This Order changed elsewhere — the split form was reset.");
    setDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const applySuggestion = React.useCallback((vehicleIds: string[], nextDriverId: string) => {
    const gross = load.order?.financials?.grossRate;
    if (gross == null || assigned.length < 2) return;
    const perVehicle = splitCents(gross, assigned.length);
    const selectedSet = new Set(vehicleIds);
    let movedGross = 0;
    let remainingGross = 0;
    assigned.forEach((vehicle, index) => {
      if (selectedSet.has(vehicle.id)) movedGross += perVehicle[index];
      else remainingGross += perVehicle[index];
    });
    const sourceDriver = drivers.find((driver) => driver.id === load.driverId);
    const nextDriver = drivers.find((driver) => driver.id === nextDriverId);
    const sourceSettlement = settle(remainingGross, sourceDriver?.marginPercent);
    const nextSettlement = settle(movedGross, nextDriver?.marginPercent);
    setSourceGross(dollars(sourceSettlement.grossRate));
    setSourcePay(dollars(sourceSettlement.driverPay));
    setNewGross(dollars(nextSettlement.grossRate));
    setNewPay(dollars(nextSettlement.driverPay));
  }, [assigned, drivers, load.driverId, load.order?.financials?.grossRate]);

  if (!canSplit) return null;
  const toggleVehicle = (id: string) => {
    const next = selected.includes(id)
      ? selected.filter((vehicleId) => vehicleId !== id)
      : [...selected, id];
    setSelected(next);
    applySuggestion(next, driverId);
    setDirty(true);
  };
  const chooseDriver = (id: string) => {
    setDriverId(id);
    applySuggestion(selected, id);
    setDirty(true);
  };
  const confirm = () => {
    if (!load.orderId || !load.order?.updatedAt) return;
    if (!driverId || selected.length < 1 || selected.length >= assigned.length) {
      toast.error("Choose a driver and some—but not all—Vehicles.");
      return;
    }
    const sourceAllocation = {
      allocatedGrossCents: toCents(sourceGross),
      driverPayCents: toCents(sourcePay),
    };
    const newAllocation = {
      allocatedGrossCents: toCents(newGross),
      driverPayCents: toCents(newPay),
    };
    const total = sourceAllocation.allocatedGrossCents + newAllocation.allocatedGrossCents;
    if (total !== load.order.financials?.grossRate) {
      toast.error(`Load allocations must total ${formatUSD(load.order.financials?.grossRate)} exactly.`);
      return;
    }
    split.mutate({
      orderId: load.orderId,
      sourceLoadId: load.id,
      selectedVehicleIds: selected,
      newDriverId: driverId,
      expectedOrderUpdatedAt: load.order.updatedAt,
      sourceAllocation,
      newAllocation,
    }, {
      onSuccess: () => {
        setOpen(false);
        setDirty(false);
        toast.success("Order split confirmed. Both Load allocations conserve the Order total.");
      },
      onError: (error) => toast.error(error.message),
    });
  };

  return (
    <section className="space-y-3 rounded-lg border border-dashed p-3">
      {!open ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Scissors className="size-4" /> Split Order across Loads
        </Button>
      ) : (
        <>
          <div>
            <h3 className="text-sm font-semibold">Review Order split</h3>
            <p className="text-xs text-muted-foreground">
              Select Vehicles for the new Load, then review every cent. Suggestions use Vehicle count and each selected driver&apos;s company-cut margin.
            </p>
          </div>
          <div className="space-y-1">
            {assigned.map((vehicle) => (
              <Checkbox
                key={vehicle.id}
                checked={selected.includes(vehicle.id)}
                onCheckedChange={() => toggleVehicle(vehicle.id)}
                className="flex w-full items-center rounded border px-2 py-2 text-xs [&_.ant-checkbox-label]:min-w-0 [&_.ant-checkbox-label]:flex-1"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="font-medium">Vehicle {vehicle.position}</span>
                  <span className="truncate text-muted-foreground">
                    {vehicle.vehicleInfo || vehicle.rawVin || "Unidentified vehicle"}
                  </span>
                </span>
              </Checkbox>
            ))}
          </div>
          <div className="space-y-1 text-xs">
            <Label htmlFor={driverSelectId} className="font-medium">
              New Load driver
            </Label>
            <Select
              value={driverId || NO_SPLIT_DRIVER}
              onValueChange={(value) =>
                chooseDriver(value === NO_SPLIT_DRIVER ? "" : value)
              }
            >
              <SelectTrigger id={driverSelectId} className="h-10 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_SPLIT_DRIVER}>Choose driver…</SelectItem>
              {drivers.filter((driver) => driver.status === "Active").map((driver) => (
                  <SelectItem key={driver.id} value={driver.id}>
                    {driver.name} · keeps {companyCutToDriverPay(driver.marginPercent)}%
                  </SelectItem>
              ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <AllocationFields
              title="Current Load"
              gross={sourceGross}
              pay={sourcePay}
              onGross={(value) => { setSourceGross(value); setDirty(true); }}
              onPay={(value) => { setSourcePay(value); setDirty(true); }}
            />
            <AllocationFields
              title="New Load"
              gross={newGross}
              pay={newPay}
              onGross={(value) => { setNewGross(value); setDirty(true); }}
              onPay={(value) => { setNewPay(value); setDirty(true); }}
            />
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={confirm} disabled={split.isPending}>
              {split.isPending ? "Confirming…" : "Confirm exact split"}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </>
      )}
    </section>
  );
}

function AllocationFields({
  title,
  gross,
  pay,
  onGross,
  onPay,
}: {
  title: string;
  gross: string;
  pay: string;
  onGross: (value: string) => void;
  onPay: (value: string) => void;
}) {
  const idPrefix = title === "Current Load" ? "split-current" : "split-new";
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-semibold">{title}</legend>
      <label htmlFor={`${idPrefix}-gross`} className="block text-2xs text-muted-foreground">Allocated gross ($)
        <Input id={`${idPrefix}-gross`} type="number" min="0" step="0.01" value={gross} onChange={(event) => onGross(event.target.value)} />
      </label>
      <label htmlFor={`${idPrefix}-pay`} className="block text-2xs text-muted-foreground">Driver pay ($)
        <Input id={`${idPrefix}-pay`} type="number" min="0" step="0.01" value={pay} onChange={(event) => onPay(event.target.value)} />
      </label>
    </fieldset>
  );
}
