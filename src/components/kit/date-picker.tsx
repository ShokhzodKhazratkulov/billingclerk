"use client";

/**
 * antd migration plan §5 P2a / BD-12 — the ONE place dayjs is allowed to
 * exist. antd's `DatePicker` speaks Dayjs at its own props boundary; every
 * consumer in this app speaks the house date-DAY string contract
 * ("YYYY-MM-DD", the shape src/lib/date-utils.ts + the DB store use) — same
 * contract src/components/ui/date-picker.tsx's `DatePicker` already honors.
 * This adapter converts at the edge (string in, string out) so dayjs never
 * escapes this file: no product code imports dayjs directly, and
 * date-utils.ts stays the one day-math authority (AGENTS.md).
 *
 * TZ-DRIFT GUARD (mirrors ui/date-picker.tsx's own header comment verbatim):
 * a "YYYY-MM-DD" string handed to `dayjs("2026-08-06")` gets parsed as UTC
 * midnight, and dayjs *displays* in local time — for any user west of UTC
 * that becomes the PREVIOUS calendar day. So the string is decomposed into
 * Y/M/D and fed through the native `Date(y, m-1, d)` constructor (which the
 * host JS engine always resolves in LOCAL time), then wrapped in `dayjs(...)`
 * only to satisfy antd's prop type — the underlying instant is still exactly
 * local midnight on the named day. The reverse conversion reads `.year()`/
 * `.month()`/`.date()` (dayjs's LOCAL getters, not `.utc()`) so the day the
 * user clicks is byte-for-byte the day this adapter emits, on every host TZ.
 *
 * ZERO SERVER IMPORTS (C-8): antd + dayjs are browser-only; nothing here
 * touches db/with-org/qbo/pg.
 */
import * as React from "react";
import dayjs, { type Dayjs } from "dayjs";
import { DatePicker as AntdDatePicker, type DatePickerProps as AntdDatePickerProps } from "antd";
import { computeAllPresets, type PresetRange } from "@/lib/date-presets";

// A date-day string, e.g. "2026-08-06" — the house wire format. Kept as a
// nominal alias so this file reads the same way ui/date-picker.tsx does.
export type DayString = string;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" -> a Dayjs pinned to LOCAL midnight on that day (see header
 *  TZ-drift guard). Invalid/empty -> null (antd DatePicker's "no value"). */
function dayStringToLocalDayjs(s: DayString | undefined): Dayjs | null {
  if (!s || !DAY_RE.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  const native = new Date(y, m - 1, d);
  if (Number.isNaN(native.getTime())) return null;
  return dayjs(native);
}

/** A Dayjs the user picked -> "YYYY-MM-DD" using its LOCAL Y/M/D (the exact
 *  cell clicked), never `.utc()` (see header TZ-drift guard). */
function localDayjsToDayString(d: Dayjs): DayString {
  const y = d.year();
  const m = String(d.month() + 1).padStart(2, "0");
  const day = String(d.date()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export interface KitDatePickerProps {
  value?: DayString;
  onChange?: (value: DayString | undefined) => void;
  /** Clear remains enabled by default; required-date consumers may disable it. */
  allowClear?: AntdDatePickerProps["allowClear"];
  placeholder?: string;
  disabled?: boolean;
  /** Accessible name — forwarded as antd's own aria-label passthrough. */
  ariaLabel?: string;
  /** dayjs display format for the closed trigger (default matches the house
   *  picker's own `{ month: "short", day: "numeric", year: "numeric" }`). */
  format?: string;
  className?: string;
  status?: AntdDatePickerProps["status"];
  size?: AntdDatePickerProps["size"];
  id?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean | "true" | "false";
  "aria-describedby"?: string;
  /** BD-21: caller override for the rare case a picker must render above a
   *  z-index this app's z-index tokens don't already clear (default: antd's
   *  own popupClassName-free behavior, which rides zIndexPopupBase). */
  popupClassName?: string;
}

/** antd DatePicker adapter, day-string in/out (BD-12). Forwarded ref exposes
 *  antd's own `focus`/`blur` (used by RHF's setFocus-on-error scroll, when
 *  this is wired through a `Controller` — see load-review-form.tsx). */
export const KitDatePicker = React.forwardRef<
  React.ComponentRef<typeof AntdDatePicker>,
  KitDatePickerProps
>(function KitDatePicker(
  {
    value,
    onChange,
    allowClear = true,
    placeholder = "Pick a date",
    ariaLabel,
    format = "MMM D, YYYY",
    ...rest
  },
  ref
) {
  return (
    <AntdDatePicker
      ref={ref}
      value={dayStringToLocalDayjs(value)}
      onChange={(d) => onChange?.(d ? localDayjsToDayString(d) : undefined)}
      placeholder={placeholder}
      format={format}
      aria-label={ariaLabel ?? placeholder}
      allowClear={allowClear}
      {...rest}
    />
  );
});

export interface KitDateRangePickerProps {
  value?: PresetRange;
  onChange?: (value: PresetRange | undefined) => void;
  /** Clear remains enabled by default; required-range consumers may disable it. */
  allowClear?: React.ComponentProps<
    typeof AntdDatePicker.RangePicker
  >["allowClear"];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  /** Reference instant for deterministic preset construction in tests. */
  now?: Date;
  align?: "start" | "center" | "end";
}

const RANGE_PLACEMENT: Record<
  NonNullable<KitDateRangePickerProps["align"]>,
  "bottomLeft" | "bottomRight"
> = {
  start: "bottomLeft",
  center: "bottomLeft",
  end: "bottomRight",
};

/** Ant RangePicker adapter with the same date-day/preset contract as the
 * retired Radix/react-day-picker implementation. Dayjs remains contained at
 * this boundary; callers only receive YYYY-MM-DD strings. */
export function KitDateRangePicker({
  value,
  onChange,
  allowClear = true,
  placeholder = "Pick a range",
  disabled,
  ariaLabel,
  className,
  now,
  align = "start",
}: KitDateRangePickerProps) {
  const [fallbackNow] = React.useState(() => new Date());
  const presets = React.useMemo(
    () => computeAllPresets(now ?? fallbackNow),
    [fallbackNow, now]
  );
  const selected = value?.from
    ? ([
        dayStringToLocalDayjs(value.from),
        dayStringToLocalDayjs(value.to ?? value.from),
      ] as [Dayjs | null, Dayjs | null])
    : null;
  const label = ariaLabel ?? placeholder;

  return (
    <span role="group" aria-label={label} className="inline-flex">
      <AntdDatePicker.RangePicker
        value={selected}
        onChange={(dates) => {
          const from = dates?.[0];
          const to = dates?.[1];
          onChange?.(
            from
              ? {
                  from: localDayjsToDayString(from),
                  to: localDayjsToDayString(to ?? from),
                }
              : undefined
          );
        }}
        presets={presets.map((preset) => ({
          label: preset.label,
          value: [
            dayStringToLocalDayjs(preset.range.from),
            dayStringToLocalDayjs(preset.range.to),
          ],
        }))}
        placeholder={[`${label} start`, `${label} end`]}
        disabled={disabled}
        className={className}
        placement={RANGE_PLACEMENT[align]}
        format="MMM D, YYYY"
        allowClear={allowClear}
      />
    </span>
  );
}

/** Migration aliases matching the legacy public names. */
export const DatePicker = KitDatePicker;
export const DateRangePicker = KitDateRangePicker;
export type DatePickerProps = KitDatePickerProps;
export type DateRangePickerProps = KitDateRangePickerProps;
export type { PresetRange };

export { dayStringToLocalDayjs, localDayjsToDayString };
