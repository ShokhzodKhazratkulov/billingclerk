/**
 * REC-1 adapter — ePayManager "Remittance Details" CSV (billing audit 2026-09-10).
 *
 * Crestline and Freight Tec pay through ePayManager ("CRESTLINE DES:EPAYMGR ID:CL60555",
 * "FREIGHT TEC DES:A ID:1062849"). application@epaymanager.com emails "Remittance Details for
 * <BROKER>" with a CSV attachment (all 5 in the mailbox, 2026-06-26 → 2026-08-18):
 *
 *   "Credit Date",Bank,"Payee Description","Amount Credited","Currency Type","Reference #","Voucher #","Carrier Reference #","Customer Reference #","System ID"
 *   2026-08-17,"BANK OF AMERICA XXXXXXX811",,875.00,USD,CL60555,,,,45458863
 *
 * "Reference #" is the load the carrier invoiced (Crestline "CL60555"; for Freight Tec the
 * number JKX entered as the load number) and the same token the ACH addenda prints.
 * "Customer Reference #" often carries the VIN — audit metadata (and the fallback key a human
 * uses when the reference was mistyped). "Amount Credited" is the money.
 *
 * The file is read by HEADER NAME, never by position, and a row whose cell count differs from
 * the header is skipped — the tab-in-cell column shift that broke cox-csv (audit 2026-08-17)
 * cannot bind the wrong column here.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "epaymanager-csv";
/** ePayManager is the RAILS for several brokers (Crestline, Freight Tec) and the CSV names no payer
 *  ("Payee Description" is blank), the attachment blob carries no Subject line, and the sender
 *  domain cannot be mapped to one broker. So the payer stays unresolved and the evidence lands as
 *  an AMBIGUOUS card: reference + amount + date in front of a human, never an automatic exact
 *  match. That is deliberate — reading the format is the fix; guessing the broker would not be. */
const PAYER_LABEL = "Unknown Payer";

const REQUIRED = ["Credit Date", "Amount Credited", "Reference #"] as const;

/** RFC-4180-ish split for one line: quoted cells may hold commas. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string") return [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const headerAt = lines.findIndex((l) => REQUIRED.every((h) => l.includes(h)) && l.includes("System ID"));
  if (headerAt < 0) return [];
  const header = cells(lines[headerAt]);
  const col = (name: string) => header.indexOf(name);
  const [iDate, iAmount, iRef] = REQUIRED.map(col);
  const iCustomerRef = col("Customer Reference #");
  const iVoucher = col("Voucher #");
  const iSystem = col("System ID");

  const drafts: EvidenceDraft[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    const row = cells(line);
    if (row.length !== header.length) continue; // a shifted row can never bind the wrong column
    const ref = row[iRef];
    if (!ref) continue;
    const { cents, reject } = parseAmountAtBoundary(row[iAmount]);
    if (reject || cents === null) continue;
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: ref,
      amountCents: cents,
      evidenceDate: parseDateAtBoundary(row[iDate]),
      parsedBy: adapterTag(NAME),
      rawExtract: {
        row: line.trim().slice(0, 300),
        reference: ref,
        customerReference: iCustomerRef >= 0 ? row[iCustomerRef] || null : null,
        voucher: iVoucher >= 0 ? row[iVoucher] || null : null,
        systemId: iSystem >= 0 ? row[iSystem] || null : null,
        source: "epaymanager-remittance-csv",
      },
    });
  }
  return drafts;
}

export const epaymanagerCsvAdapter: ReconAdapter = { name: NAME, parse };
