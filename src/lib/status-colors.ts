/**
 * ONE status→variant authority (P-TIER3.9). The same status must read as the
 * same color everywhere it appears — before this, the mapping lived as
 * copy-pasted ternaries in dispatch-board, load-drawer, command-palette,
 * customers-section, and settlements-section, and any future tweak would have
 * had to find them all. Mappings below preserve those sites' existing
 * semantics exactly (verified against each before consolidation).
 *
 * Variants render as a src/components/kit/status-dot.tsx dot (pipeline status
 * call sites) or a src/components/kit/badge.tsx Tag (non-status chips only,
 * e.g. the COD marker in billing-columns.tsx) — success / info / error /
 * warning / neutral either way.
 *
 * COLORED DOT VS NEUTRAL DOT — the ruling (color contract R4, 2026-08-18):
 * color is rationed to a state that needs the user's attention or marks a
 * genuine terminal outcome; a DEFAULT/normal-progress state gets no color at
 * all, because "this load is sitting in the ordinary first stage of its
 * life" is not information the amber channel should spend itself on. That is
 * why every function below now maps its default case to "neutral" rather
 * than "warning": Pending (loadStatusVariant) and Draft (settlementStatusVariant)
 * are the everyday resting state of a new load/statement, not an exception —
 * on the WEEK view, which is the DEFAULT dispatch mode, Pending is also the
 * most common status on the board, so painting it amber was rationing
 * failure at the biggest possible scale, not a rare edge case. Overdue
 * (invoiceStatusVariant) keeps "error": an overdue invoice is the textbook
 * "genuine needs-attention" case the contract carves color out for.
 * Cancelled/Voided keep "error" too — not because the user must act on them,
 * but because they are a real bad-terminal outcome the reference grammar
 * (SuperDispatch/Ship.Cars) still lets a red dot mark. Delivered/Paid keep
 * "success" (terminal-good). InTransit/Finalized keep "info" as a SEMANTIC
 * name, but be clear about what that renders: R2 retired info as a hue, so
 * --info and --muted-foreground resolve to one value (#5A6472 light, #A9B1BB
 * dark) and an InTransit dot is pixel-identical to a Pending one. That is the
 * intended end state, not an oversight — the reference grammar puts ZERO
 * status color on load rows and lets the LABEL carry the state. The variant
 * name survives so the semantic mapping stays readable and so info can be
 * given a hue again in one place if a dispatcher ever proves it is needed;
 * status-dot-contrast.test.ts asserts the current collapse so it cannot drift
 * silently either way. Sent (invoiceStatusVariant) keeps its pre-existing
 * "warning" — deliberately unchanged, see that function's own comment.
 */

export type StatusVariant = "success" | "info" | "error" | "warning" | "neutral";

/** Load lifecycle: Delivered=done, InTransit=in-flight, Cancelled=dead,
 *  Pending (and anything unknown)=the ordinary default state — neutral, not
 *  an attention signal. See the ruling in this file's top doc comment. */
export function loadStatusVariant(status: string | null | undefined): StatusVariant {
  switch (status) {
    case "Delivered": return "success";
    case "InTransit": return "info";
    case "Cancelled": return "error";
    default: return "neutral";
  }
}

/** Invoice AR state: Paid=collected, Overdue=needs collecting, Sent=emailed to
 *  the broker (further along than a minted-but-unsent invoice, so it reads
 *  warning/amber — stronger than Invoiced's info/blue), Invoiced=number minted
 *  but not yet sent, anything else (incl. unbilled null)=neutral. */
export function invoiceStatusVariant(status: string | null | undefined): StatusVariant {
  switch (status) {
    case "Paid": return "success";
    case "Overdue": return "error";
    case "Sent": return "warning";
    case "Invoiced": return "info";
    default: return "neutral";
  }
}

/** Settlement lifecycle: Paid=settled, Finalized=locked, Voided=dead,
 *  Draft (and anything unknown)=still editable, the ordinary default state —
 *  neutral, not an attention signal. See the ruling in this file's top doc
 *  comment. */
export function settlementStatusVariant(status: string | null | undefined): StatusVariant {
  switch (status) {
    case "Paid": return "success";
    case "Finalized": return "info";
    case "Voided": return "error";
    default: return "neutral";
  }
}

/** Display label — the one place "InTransit" becomes "In Transit". */
export function loadStatusLabel(status: string | null | undefined): string {
  return status === "InTransit" ? "In Transit" : status || "—";
}

/**
 * Load status → solid Tailwind background class, for the two dispatch-board
 * accent treatments that are color-only (not a Badge): the week card's status
 * accent strip (dispatch-week-card.tsx) and the kanban column-header dot
 * (dispatch-board-kanban.tsx). Before this export the same 3-way mapping was
 * copy-pasted independently in both files (STATUS_ACCENT map + a ternary) —
 * drift risk the same class C-consolidation already fixed for Badge variants
 * above.
 *
 * R4 color-contract fix (2026-08-18): Pending used to return "bg-warning" —
 * a saturated amber slab on the WEEK view's accent rail, and week is the
 * DEFAULT dispatch mode (dispatch-board.tsx), so the single most common load
 * status on the whole board painted every card amber. Pending is the ordinary
 * default state, not an attention state (same ruling as loadStatusVariant's
 * default case above — this export just intentionally deviated from it
 * before). It now falls through to the same muted treatment the default case
 * already used for Cancelled/unknown, so Pending is no longer special-cased
 * here at all. InTransit=info and Delivered=money-pos are unchanged — both
 * are genuine, distinct pipeline signals a dispatcher scans for, not a
 * decorative default.
 *
 * The muted fill is SOLID, not `bg-muted-foreground/40`. The rail is a
 * non-text graphical object, so WCAG 1.4.11 asks 3:1 of it; 40% #5A6472
 * composited over the #F6F7F8 canvas is #B8BCC2 = 1.78:1, and over dark
 * #0A0C10 it is 2.34:1 — both under the floor, and the exact alpha-composite
 * trap DEFECT_LOG C-23 / D-2026-0808-26 already records. Solid #5A6472 reads
 * 5.59:1 on canvas and 5.51:1 on the dark ground.
 */
export function loadStatusAccentClass(status: string | null | undefined): string {
  switch (status) {
    case "InTransit": return "bg-info";
    case "Delivered": return "bg-money-pos";
    default: return "bg-muted-foreground";
  }
}
