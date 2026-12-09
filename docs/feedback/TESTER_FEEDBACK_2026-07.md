# Car-haul tester feedback — 2026-07 (owner/dispatcher/manager walkthrough)

Source: `Technical_Improvements_Loadboard_Billing.pdf` (external tester, car-haul
company stakeholders). Triaged 2026-07-15 against the UX phase plan
(`docs/UX_AUDIT.md`). Each item carries its disposition — where it ships.

## Loadboard

### Driver management → P3
- Drivers list alphabetical.
- Add/Remove drivers from the loadboard WITHOUT touching their user accounts;
  searchable selection; roster persisted across sessions; not every active user
  auto-appears.
- Warn before removing a driver who still has loads in the visible week.
- Removing from board never deletes loads/history.

### Load ordering → P3 (needs `boardPosition` column)
- Per-driver daily order = actual pickup sequence; position numbers displayed
  and auto-renumbered; drag-and-drop reorder; order persists across refresh +
  sessions.
- ENTIRE load box is the drag handle (tester: today only the bottom drags).

### Unassigned loads → P3 (owner overruled position ask 2026-07-15)
- Tester wanted the holding area at TOP; owner re-confirmed "real drivers
  first, Unassigned at the bottom" — lane position UNCHANGED. Shipping the
  visibility half instead: warning styling (red/amber outline) on unassigned
  cards + a header count chip that jumps to the lane; drag-to-assign unchanged.

### Order IDs & split loads → P6 (data model — NOT wiring)
- Multiple load entries share one Order ID; Order ID non-unique; split loads
  share one order + one total price. Today `@@unique([orgId, loadNumber])`
  forbids this. Needs an Order entity + cents-split rules (money.ts law,
  adversarial review).

### Multiple vehicles → P6 (data model)
- N vehicles per load/Order ID, individually viewable/editable, grouped
  assignment (one driver), expandable load box top-to-bottom, vehicle count
  shown collapsed. Today vehicle = one free-text field + one VIN.

### Delivery status → P3
- Delivered/Undelivered dropdown directly on the load box.
- STRONGER visual warning for undelivered ("current highlighting is too weak").
- Appearance updates automatically on status change.

### New Load workflow → P3 (contains a suspected LIVE BUG)
- New Load + Rate Confirmation upload → load lands on the currently open week
  immediately, no refresh; unassigned loads land in the holding area.
- "Do not allow newly created loads to disappear after being saved" — tester
  hit vanishing loads. Hypothesis: null/out-of-week pickupDate makes the card
  land outside the visible week grid. Reproduce before fixing.

### Duplicate orders → split
- Simple duplicate (copy fields into a prefilled New Load) → P3.
- Duplicate-with-"same order?"-prompt keeping one Order ID + grouped total pay,
  split across drivers → P6 (requires Order entity).

### Driver statements → P3
- "Send Statement" button in the driver's weekly summary; Email OR Telegram;
  preview before sending; record date/time/method/sender after send.
  (Email + NotificationLog exist; Telegram channel + board entry point are new.)

## Billing → P4
- Billing page in three sections: Upcoming Payments (sent, not due) / Recently
  Paid / Action Required (overdue + follow-up + anomalies).
- Drag-and-drop between sections = status change, persisted immediately;
  confirmation + payment date/amount before Recently Paid (MarkPaidDialog
  exists); full status-change history with who/when (AuditLog exists).
- Per-item follow-up actions: Send Email / Make Phone Call / Review Issue
  (wire to existing ar-follow-ups).
- Show Invoice Due Date, Payment Status, Payer, Amount, Required Action per row.

## Phase routing summary
| Bucket | Items | Where |
|---|---|---|
| Loadboard UX + driver loop | roster, ordering, unassigned-top, status control, new-load fix, duplicate-prefill, statements | **P3** |
| Billing swim lanes + actions | 3-section dashboard, drag status, follow-up tags | **P4** |
| Order/Vehicle data model | shared Order IDs, split loads, multi-vehicle | **P6** (new phase, spec first) |
