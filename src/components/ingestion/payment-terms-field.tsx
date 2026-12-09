"use client";

/**
 * Payment-terms picker for LoadReviewForm, extracted to a sibling module to
 * keep load-review-form.tsx under the LOC ceiling (docs/ENGINEERING_STANDARDS.md
 * "Limits"). A plain free-text Input let dispatchers type anything (typos,
 * inconsistent phrasing — "2 days", "Net-7", "net30") which downstream due-date
 * math (date-utils calculateDueDate) has to pattern-match against. The dropdown
 * stores its visible canonical string directly; "Other…" keeps the escape hatch
 * for a genuinely unusual broker term AND for a parsed/autofilled value that
 * isn't one of the presets, without silently discarding that source text.
 */
import { Select as AntdSelect } from "antd";
import React from "react";
import type { Control } from "react-hook-form";
import { useController } from "react-hook-form";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { Input } from "@/components/kit/input";
import {
  PAYMENT_TERMS_OTHER,
  PAYMENT_TERMS_PRESETS,
  paymentTermsSelectValue,
  paymentTermsValueAfterSelection,
} from "@/lib/load-review-form-defaults";
import type { LoadFormInput } from "@/lib/validation";

export function PaymentTermsField({
  control,
  error,
}: {
  control: Control<LoadFormInput>;
  error?: string;
}) {
  // useController (not watch) so this subtree only re-renders on ITS OWN field
  // change, not every keystroke elsewhere in the 500+-line parent form.
  const { field } = useController({ control, name: "paymentTerms" });
  const currentValue = field.value ?? "";
  const storedSelectValue = paymentTermsSelectValue(currentValue);
  // Blank is a real unselected state. Remember an explicit "Other…" choice so
  // its input remains mounted while the operator begins typing; parsed custom
  // text independently selects the same escape hatch and stays verbatim.
  const [editingCustom, setEditingCustom] = React.useState(false);
  const selectValue = storedSelectValue ?? (
    editingCustom ? PAYMENT_TERMS_OTHER : undefined
  );
  const showFreeText =
    storedSelectValue === PAYMENT_TERMS_OTHER || editingCustom;

  React.useEffect(() => {
    if (
      storedSelectValue !== undefined &&
      storedSelectValue !== PAYMENT_TERMS_OTHER
    ) {
      setEditingCustom(false);
    }
  }, [storedSelectValue]);

  return (
    <Field error={error}>
      <FieldLabel>Payment terms</FieldLabel>
      <FieldControl>
        <AntdSelect
          className="w-full"
          status={error ? "error" : undefined}
          value={selectValue}
          placeholder="Select payment terms…"
          showSearch={{ optionFilterProp: "label" }}
          // Eighteen short options do not need virtualization. Keeping every
          // option in the accessibility tree also makes keyboard/typeahead and
          // browser automation deterministic inside the Add Load Drawer.
          virtual={false}
          listHeight={480}
          // Match the shared Select adapter's proven nested-Drawer lifecycle:
          // a closed popup must leave the portal stack immediately so it cannot
          // consume the Drawer's next Escape key.
          transitionName=""
          onBlur={field.onBlur}
          onChange={(next) => {
            const custom = next === PAYMENT_TERMS_OTHER;
            setEditingCustom(custom);
            // Switching a preset to "Other…" clears that preset so the operator
            // can type. Re-selecting "Other…" for an existing parsed/custom
            // value must keep its source text intact.
            field.onChange(paymentTermsValueAfterSelection(currentValue, next));
          }}
          options={[
            ...PAYMENT_TERMS_PRESETS.map((preset) => ({ value: preset, label: preset })),
            // Single "escape hatch" option covers three cases at once: blank
            // (nothing picked yet), a hand-typed custom term, and a parsed/
            // autofilled value outside the fixed list — none of those are
            // ever silently dropped, they just show as this one option
            // selected.
            { value: PAYMENT_TERMS_OTHER, label: PAYMENT_TERMS_OTHER },
          ]}
        />
      </FieldControl>
      {showFreeText && (
        <Input
          name={field.name}
          value={currentValue}
          onBlur={field.onBlur}
          onChange={field.onChange}
          uiSize="lg"
          placeholder="Enter broker payment terms…"
          className="mt-2"
        />
      )}
    </Field>
  );
}
