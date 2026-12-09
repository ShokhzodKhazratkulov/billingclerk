/**
 * Reconciliation agent (precision-v2) — the PURE sender-domain → payer-label map. No I/O,
 * no db, no server imports: an EXPLICIT allowlist (never guessing) mirroring the tier-1
 * allowlist domains the Gmail poller already trusts, so an extractor that produced evidence
 * with NO payer can be back-filled from the sending domain.
 *
 * WHY explicit-only (L2 discipline, same as PAYER_FAMILIES): a wrong payer auto-fill is the
 * id-reused-across-brokers false hit the audit warns about. We map ONLY the handful of
 * domains whose remittances the deterministic adapters see, and we NEVER infer a label from
 * an unknown domain. The label is a human-readable payerLabel (display + the normalizePayer
 * match key), not a customer id — signal-2 still resolves it against the org's customers.
 *
 * These labels are chosen so normalizePayerName() maps them to the SAME key the org's
 * Customer row + PAYER_FAMILIES use (e.g. "Acertus" → ACERTUS, a MetroGistics family member;
 * "Montway Auto Transport" → MONTWAYAUTOTRANSPORT).
 */

/** Domain (or domain suffix) → payer label. Suffix-matched: "pay.acertusdelivers.com"
 *  resolves via "acertusdelivers.com". Lowercased keys. */
const DOMAIN_PAYER_LABEL: ReadonlyArray<readonly [string, string]> = [
  ["acertusdelivers.com", "Acertus"],
  ["acertus.com", "Acertus"],
  ["metrogistics.com", "Acertus"], // MetroGistics = ACERTUS's pre-rebrand name (public record)
  ["montway.com", "Montway Auto Transport"],
  ["syngin.com", "Syngin"],
  ["acvauctions.com", "ACV"],
  ["carsarrive.com", "CarsArrive"],
  ["manheim.com", "Manheim"],
  ["coxautoinc.com", "Cox Automotive"],
  ["readyauto.com", "Ready Logistics"],
];

/** Resolve a payer label from a sender domain via the EXPLICIT allowlist, or null when the
 *  domain is not one we map (never a guess). Suffix-matched so a sub-domain resolves. Pure. */
export function payerLabelForDomain(domain: string | null | undefined): string | null {
  if (typeof domain !== "string") return null;
  const d = domain.toLowerCase().replace(/[>\s]+$/, "");
  if (d === "") return null;
  for (const [suffix, label] of DOMAIN_PAYER_LABEL) {
    if (d === suffix || d.endsWith(`.${suffix}`)) return label;
  }
  return null;
}
