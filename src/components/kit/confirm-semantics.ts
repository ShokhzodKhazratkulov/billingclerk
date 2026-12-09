/**
 * Accessibility semantics for Ant's imperative confirmation panel.
 *
 * Ant 6.5.3 exposes this exact focus-trapped node through `panelRef`, while
 * @rc-component/dialog hardcodes its role to `dialog`. Destructive prompts are
 * alerts that require an explicit response, so upgrade that node instead of
 * nesting a second dialog role inside it.
 */
export type ConfirmPanelNode = Pick<HTMLDivElement, "setAttribute">;

export function applyConfirmPanelSemantics(
  node: ConfirmPanelNode | null,
  descriptionId: string
): void {
  if (!node) return;

  node.setAttribute("role", "alertdialog");
  node.setAttribute("aria-describedby", descriptionId);
}
