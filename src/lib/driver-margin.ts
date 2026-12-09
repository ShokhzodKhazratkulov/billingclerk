/**
 * Driver-type margin convention. `marginPercent` ALWAYS means ONE thing in
 * STORAGE and every server/API/settlement consumer: the percentage of a
 * load's gross the COMPANY keeps as net profit (the driver gets the rest).
 * settle() consumes it directly — see src/lib/money.ts. This module's
 * defaults and semantics are unchanged by the UI-edge flip below.
 *
 * UI PRESENTATION (owner decision): every margin input and driver-facing
 * label now shows the DRIVER-PAY % instead (what the driver keeps), because
 * that's the number drivers and dispatchers think in. The conversion is a
 * plain `100 − x` reflection at the UI edge only — see
 * companyCutToDriverPay/driverPayToCompanyCut in src/lib/margin.ts. Storage,
 * the API payload field, and DEFAULT_COMPANY_KEEP below all stay company-cut.
 *
 * The number that "feels right" differs by driver type, so we default it per
 * type when a driver is created, but every driver's margin stays fully editable:
 *
 *  - Company Driver: the company owns the truck + costs, so it keeps the larger
 *    share (default 70% -> driver gets 30%).
 *  - Owner Operator: the driver owns the truck and carries the costs, so they
 *    keep the larger share; the company takes a small dispatch cut (default 10%
 *    company -> driver gets 90%).
 *  - Lease Driver: in between (default 40% company -> driver gets 60%).
 *
 * Keeping ONE meaning in storage (company-keep %) avoids the ambiguity of "is
 * 30% the driver's cut or the company's cut" — in the database it's always
 * the company's; the UI is what translates it for the human reading it.
 */
export const DEFAULT_COMPANY_KEEP: Record<string, number> = {
  "Company Driver": 70,
  "Owner Operator": 10,
  "Lease Driver": 40,
};

/** Default company-keep % for a driver type (falls back to 70 for unknowns). */
export function defaultCompanyKeep(type: string | null | undefined): number {
  if (!type) return 70;
  const v = DEFAULT_COMPANY_KEEP[type];
  return typeof v === "number" ? v : 70;
}

/**
 * Validate a stored org-level company-keep override (OrgConfig
 * "default_company_keep") against the settle() contract. Only a finite
 * 0 < x <= 100 is usable — anything else (unset, garbage, 0, negative, >100)
 * means "not configured" and falls back to the Company-Driver default, so a
 * stray "0" can't take settle()'s keep-everything no-margin branch by accident
 * and an out-of-range value can't make every bot ingest throw (it's a
 * MoneyError inside settle()). An EXPLICIT in-range 100 still means the company
 * keeps 100% — that's a deliberate setting, not garbage. Audit #41.
 */
export function normalizeCompanyKeep(raw: string | null | undefined): number {
  const parsed = raw == null ? NaN : parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 100
    ? parsed
    : defaultCompanyKeep("Company Driver");
}
