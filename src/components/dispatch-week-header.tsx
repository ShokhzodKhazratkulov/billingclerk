"use client";

import * as React from "react";
import { Modal, Checkbox as AntdCheckbox } from "antd";
import { CaretLeft, CaretRight, MagnifyingGlass, UsersThree, Warning } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { KitButton } from "@/components/kit/button";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { useConfirm } from "@/components/kit/confirm";
import { addDaysUTC, formatDateUTC, mondayUTC, toDayStringUTC } from "@/lib/date-utils";
import type { Driver } from "@/lib/hooks/use-loads";
import { useUpdateLoadboardRoster } from "@/lib/hooks/use-loadboard-roster";

interface HeaderProps {
  weekMonday: Date;
  weekEnd: Date;
  onWeekChange: (monday: Date) => void;
  drivers: Driver[];
  rosterDriverIds: string[] | null;
  visibleLoadCounts: Map<string, number>;
  unassignedCount: number;
}

export function DispatchWeekHeader(props: HeaderProps) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2" role="group" aria-label="Week controls">
      <span className="mr-1 whitespace-nowrap text-sm font-semibold text-foreground tabular-nums">
        {formatDateUTC(props.weekMonday, { month: "short", day: "numeric" })} –{" "}
        {formatDateUTC(props.weekEnd, { month: "short", day: "numeric", year: "numeric" })}
      </span>
      <KitButton variant="outline" size="icon-sm" aria-label="Previous week" onClick={() => props.onWeekChange(addDaysUTC(props.weekMonday, -7))}>
        <CaretLeft weight="bold" />
      </KitButton>
      <KitButton variant="outline" size="icon-sm" aria-label="Next week" onClick={() => props.onWeekChange(addDaysUTC(props.weekMonday, 7))}>
        <CaretRight weight="bold" />
      </KitButton>
      <KitButton variant="outline" size="sm" onClick={() => props.onWeekChange(mondayUTC(new Date()))}>
        This week
      </KitButton>
      <KitDatePicker
        value={toDayStringUTC(props.weekMonday)}
        onChange={(value) => {
          if (value) props.onWeekChange(mondayUTC(new Date(`${value}T00:00:00Z`)));
        }}
        ariaLabel="Jump to week"
        className="h-8 w-[142px]"
        allowClear={false}
      />
      {props.unassignedCount > 0 && (
        <KitButton variant="secondary" size="sm" className="bg-warning-bg text-warning hover:bg-warning-bg" onClick={() => {
          const target = document.getElementById("dispatch-unassigned-lane");
          target?.scrollIntoView({ behavior: "smooth", block: "center" });
          target?.focus({ preventScroll: true });
        }}>
          <Warning weight="fill" /> Unassigned {props.unassignedCount}
        </KitButton>
      )}
      <div className="sm:ml-auto">
        <ManageDriversDialog
          drivers={props.drivers}
          rosterDriverIds={props.rosterDriverIds}
          visibleLoadCounts={props.visibleLoadCounts}
        />
      </div>
    </div>
  );
}

function ManageDriversDialog({
  drivers,
  rosterDriverIds,
  visibleLoadCounts,
}: Pick<HeaderProps, "drivers" | "rosterDriverIds" | "visibleLoadCounts">) {
  const confirm = useConfirm();
  const updateRoster = useUpdateLoadboardRoster();
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const activeDrivers = React.useMemo(
    () => drivers
      .filter((driver) => driver.status !== "Inactive")
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    [drivers]
  );
  const filteredDrivers = React.useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return activeDrivers;
    return activeDrivers.filter((driver) =>
      [driver.name, driver.type, driver.truck?.unitNumber ?? null]
        .some((value) => (value ?? "").toLowerCase().includes(query))
    );
  }, [activeDrivers, search]);

  const resetSelection = React.useCallback(() => {
    setSelected(new Set(rosterDriverIds ?? activeDrivers.map((driver) => driver.id)));
    setSearch("");
  }, [activeDrivers, rosterDriverIds]);

  const changeDriver = async (driver: Driver, checked: boolean) => {
    if (!checked) {
      const loadCount = visibleLoadCounts.get(driver.id) ?? 0;
      if (loadCount > 0) {
        const allowed = await confirm({
          title: `Hide ${driver.name} from the board?`,
          body: `${driver.name} has ${loadCount} ${loadCount === 1 ? "load" : "loads"} in this week. The lane stays visible until those loads move or leave the week.`,
          confirmLabel: "Hide driver",
        });
        if (!allowed) return;
      }
    }
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(driver.id);
      else next.delete(driver.id);
      return next;
    });
  };

  const save = () => {
    updateRoster.mutate([...selected], {
      onSuccess: () => {
        toast.success("Loadboard drivers updated.");
        setOpen(false);
      },
      onError: (error) => toast.error(error.message),
    });
  };

  const openModal = () => {
    resetSelection();
    setOpen(true);
  };

  return (
    <>
      <KitButton variant="outline" size="sm" onClick={openModal}>
        <UsersThree weight="bold" /> Manage drivers
      </KitButton>
      {/* antd Modal (BD-1 substrate): no `onOpenChange` — `open` is owned by
          this component's own state, so onCancel/the footer Cancel button
          both just set it false; the pre-open reset lives in openModal above
          (the radix Dialog version ran it from onOpenChange(true)). */}
      <Modal
        title="Manage loadboard drivers"
        open={open}
        onCancel={() => setOpen(false)}
        width={480}
        destroyOnHidden
        footer={[
          <KitButton key="cancel" variant="outline" onClick={() => setOpen(false)}>Cancel</KitButton>,
          <KitButton key="save" onClick={save} isLoading={updateRoster.isPending}>Save roster</KitButton>,
        ]}
      >
        <p className="text-sm text-muted-foreground mb-4">
          Choose the active drivers who get a board lane. Hiding a driver never changes their account or loads.
        </p>
        <div className="relative">
          <MagnifyingGlass className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search drivers"
            aria-label="Search drivers"
            className="pl-8"
          />
        </div>
        <div className="max-h-80 space-y-1 overflow-y-auto rounded-lg border p-1 mt-3">
          {filteredDrivers.map((driver) => (
            <AntdCheckbox
              key={driver.id}
              checked={selected.has(driver.id)}
              onChange={(event) => void changeDriver(driver, event.target.checked)}
              className="flex w-full cursor-pointer items-center rounded-md px-3 py-2 hover:bg-muted/60"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">{driver.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[driver.type, driver.truck?.unitNumber && `Truck ${driver.truck.unitNumber}`].filter(Boolean).join(" · ") || "Driver"}
                </span>
              </span>
            </AntdCheckbox>
          ))}
          {filteredDrivers.length === 0 && (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">No drivers match.</p>
          )}
        </div>
      </Modal>
    </>
  );
}
