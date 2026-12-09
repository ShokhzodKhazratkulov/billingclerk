/**
 * Interactive descendants and portalled Ant controls must never activate the
 * DataTable row behind them. React events from a portal still bubble through
 * the owning row's React tree even though the popup lives under document.body.
 */
export const DATA_TABLE_INTERACTIVE_SELECTOR = [
  "button",
  "a",
  "input",
  "select",
  "textarea",
  "label",
  "[contenteditable='true']",
  "[data-no-row-click]",
  "[role='button']",
  "[role='checkbox']",
  "[role='combobox']",
  "[role='dialog']",
  "[role='listbox']",
  "[role='menu']",
  "[role='menuitem']",
  "[role='option']",
  "[role='radio']",
  "[role='switch']",
  "[role='tab']",
  ".ant-dropdown",
  ".ant-picker-dropdown",
  ".ant-popover",
  ".ant-select-dropdown",
].join(", ");

export function isDataTableInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(DATA_TABLE_INTERACTIVE_SELECTOR) !== null;
}
