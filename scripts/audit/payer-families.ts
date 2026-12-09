// Payer FAMILY map — the entity whose money lands in the bank, the email senders that speak for it,
// and the Haulspan Customer records it pays for. Built from the MEASURED bank originator labels
// (Apr 1 – Sep 9 2026), the archived/IMAP sender domains, and the live Customer table. A family is
// the unit of cash reconciliation: money from one family can never be credited to another's load.
//
// `verified` = the bank↔customer link was proven by a document (remittance total == ACH amount, or
// the ACH addenda naming one of the customer's loads). Unverified links are hypotheses the audit
// reports as such and never books from.
export interface Family {
  key: string;
  label: string;
  bank?: RegExp;            // bank payerLabel / description
  customers?: RegExp;       // Customer.name (and denormalized Load.customerName)
  senders?: RegExp;         // email From / domain
  rails: string;            // how the money arrives
  kind: "broker" | "cheque" | "zelle" | "internal" | "refund" | "verify" | "non-freight";
}

export const FAMILIES: Family[] = [
  { key: "SYNGIN", label: "Syngin Technology", bank: /^Syngin Technolog/i, customers: /^syng[il]n technology$/i, senders: /netsuite\.com|rtsynergy\.com/i, rails: "weekly batch ACH + VENDPYMT PDF", kind: "broker" },
  { key: "COX-READY", label: "Ready Logistics (Cox/Manheim)", bank: /^MANHEIM US\b/i, customers: /^Ready Logistics$/i, senders: /coxautoinc\.com|manheim\.com/i, rails: "EDI batch ACH + Remittance Advice + Supplier Details Letter CSV", kind: "broker" },
  { key: "OPENLANE-CARSARRIVE", label: "CarsArrive (OPENLANE)", bank: /^OPENLANE INC/i, customers: /^cars ?arrive network( inc\.?)?$/i, senders: /carsarrive\.com|openlane/i, rails: "ACH from OPENLANE + CARSARRIVE payment email", kind: "broker" },
  { key: "ACV", label: "ACV", bank: /^ACV Auctions/i, customers: /^ACV( Auctions| Transportation( LLC)?)?$/i, senders: /acvauctions\.com/i, rails: "ACH + Payment Notification voucher (ref = ACH NTE)", kind: "broker" },
  { key: "METRO-ACERTUS", label: "Acertus (Metrogistics)", bank: /^METROGISTICS/i, customers: /^acertus$/i, senders: /acertusdelivers\.com|metrogistics/i, rails: "ACH + Payment Notification", kind: "broker" },
  { key: "RPM", label: "RPM Freight Systems", bank: /^RPMFREIGHTSY/i, customers: /^RPM Freight Systems,? LLC$/i, senders: /triumphpay\.com/i, rails: "TriumphPay ACH", kind: "broker" },
  { key: "ROADANA", label: "Roadana Logistics", bank: /^ROADANALLC/i, customers: /^Roadana/i, rails: "TriumphPay ACH", kind: "broker" },
  { key: "DIRECTCONNECT", label: "Direct Connect Logistix", bank: /^DIRECTCONNEC/i, customers: /^Direct Connect Logistix/i, senders: /directconnectlogistix/i, rails: "TriumphPay ACH", kind: "broker" },
  { key: "MONTWAY", label: "Montway", bank: /^MONTWAY LLC/i, customers: /^Montway/i, senders: /montway\.com/i, rails: "ACH", kind: "broker" },
  { key: "PAL", label: "Preowned Auto Logistics (PAL)", bank: /^Preowned Auto\b/i, customers: /^(PAL|Preowned|Preowned Auto Logistics, Inc\.)$/i, senders: /palmoves\.com/i, rails: "ACH batch + Remittance Advice PDF", kind: "broker" },
  { key: "POSEY", label: "Posey Logistics", bank: /^POSEYLOGISTI/i, customers: /^Posey/i, rails: "CORP PAY ACH", kind: "broker" },
  { key: "ROADRUNNER", label: "RoadRunner (V2 RapidPay)", bank: /^V2 LOGISTICS/i, customers: /^RoadRunner Auto Transport$/i, senders: /v2logistics/i, rails: "RapidPay ACH (PMT INFO = load)", kind: "broker" },
  { key: "CARPOOL", label: "Carpool Logistics", bank: /^Carpool Logistic/i, customers: /^Carpool( Logistics)?$/i, senders: /carpoollogistics/i, rails: "MercuryACH (PMT INFO = loads)", kind: "broker" },
  { key: "CSF", label: "CSF Logistics", bank: /^CSF LOGISTICS/i, customers: /^CSF Logistics$/i, rails: "ACH (PMT INFO = loads)", kind: "broker" },
  { key: "CRESTLINE", label: "Crestline", bank: /^CRESTLINE/i, customers: /^Crestline/i, senders: /epaymanager\.com/i, rails: "ePayManager ACH (ID = load)", kind: "broker" },
  { key: "FREIGHTTEC", label: "Freight Tec", bank: /^FREIGHT TEC/i, customers: /^Freight Tec/i, rails: "ACH", kind: "broker" },
  { key: "USHIP", label: "uShip (Relay)", bank: /^RELAY PAYMENTS/i, customers: /^(uShip, Inc\.|USHIP LOGISTICS LLC)$/i, senders: /relaypayments\.com/i, rails: "Relay ACH", kind: "broker" },
  { key: "USKO", label: "Usko Logistics", bank: /^USKO LOGISTICS/i, customers: /^Usko Logistics/i, senders: /uskologistics\.com/i, rails: "ACH + scanned statement", kind: "broker" },
  { key: "DASH", label: "Dash Auto Wholesale (via PBandJ)", bank: /^PBANDJTRANSP/i, customers: /^Dash Auto Wholesale/i, rails: "CORP PAY ACH", kind: "broker" },
  { key: "AHX", label: "Auto Hauler Exchange", bank: /Auto Hauler Exchange/i, customers: /^Auto Hauler Exchange/i, senders: /autohaulerx\.com/i, rails: "transfer", kind: "broker" },
  { key: "BEACON", label: "Beacon Shipping", bank: /^BEACON SHIPPING/i, customers: /^Beacon Shipping/i, rails: "ACH (PMT INFO = order)", kind: "broker" },
  { key: "GORENTALS", label: "Go Rentals", bank: /^Go Rentals/i, customers: /^Go Rentals/i, rails: "CTX ACH", kind: "broker" },
  { key: "TREXPRESS", label: "TR Express", bank: /^TR EXPRESS/i, customers: /TR Express/i, rails: "BILL_PAY ACH", kind: "broker" },
  { key: "STL", label: "STL Trans", bank: /^STL TRANS/i, customers: /^STL Trans/i, rails: "ACH", kind: "broker" },
  { key: "SHERPA", label: "Sherpa Auto Transport", bank: /^SHERPA711/i, customers: /^Sherpa/i, rails: "CORP PAY ACH", kind: "broker" },
  { key: "ADT", label: "Auction Direct Transport", bank: /^ADTLLC/i, customers: /^Auction Direct Transport/i, rails: "ACH", kind: "broker" },
  { key: "CULVER", label: "Culver Carriers", bank: /^CULVER CARRIERS/i, customers: /^Culver/i, rails: "ACH", kind: "broker" },
  { key: "COPART", label: "Copart", bank: /^COPART/i, customers: /^Copart/i, rails: "ACH", kind: "broker" },
  { key: "FINEST", label: "The Finest Carrier", bank: /^THE FINEST CARRI/i, customers: /^(Finest|The Finest Carrier Logistics,? Inc\.?)$/i, rails: "ACH", kind: "broker" },
  { key: "CAR2SELL", label: "Car2Sell", bank: /^CAR2SELL/i, customers: /^Car2Sell/i, rails: "ACH", kind: "broker" },
  { key: "JCT", label: "JCT Automotive", bank: /^JCT AUTOMOTIVE/i, customers: /^JCT/i, senders: /jctautomotive\.com/i, rails: "ACH", kind: "broker" },
  { key: "ROMTRANS", label: "ROM Trans", bank: /^ROM TRANS/i, customers: /^ROM Trans/i, rails: "ACH", kind: "broker" },
  { key: "PROFESSIONAL", label: "Professional (load12441)", bank: /^Professional Loc/i, customers: /^Professional Trans/i, rails: "ACH", kind: "broker" },
  { key: "GIVEMETHEVIN", label: "GiveMeTheVIN", bank: /^GIVEMETHEVIN/i, customers: /give ?me ?the ?vin/i, rails: "ACH", kind: "broker" },
  { key: "SD-DEALERDIRECT", label: "Dealer Direct (SuperPay)", bank: /^Dealer Direct Tr/i, customers: /^Dealer Direct/i, rails: "SuperPay ACH (DES = load)", kind: "broker" },
  { key: "SD-OPTIMUS", label: "Optimus (SuperPay)", bank: /^Optimus Transpor/i, customers: /^Optimus/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-MAAC", label: "Maac (SuperPay)", bank: /^Maac Logistics/i, customers: /^Maac/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-TURNTIME", label: "TurnTime (SuperPay)", bank: /^TurnTime LLC/i, customers: /^Turn ?time/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-FOX", label: "Fox Auto (SuperPay)", bank: /^FOX AUTO TRANSPO/i, customers: /^Fox Auto/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-CARDROP", label: "Car Drop (SuperPay)", bank: /^Car Drop Inc/i, customers: /^Car Drop/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-HELPFUL", label: "Helpful (SuperPay)", bank: /^Helpful Logistic/i, customers: /^Helpful/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-SUMNER", label: "Sumner (SuperPay)", bank: /^Sumner Solutions/i, customers: /^Sumner/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-LUBE", label: "Lube Avto (SuperPay)", bank: /^Lube Avto/i, customers: /^Lube Avto/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "SD-MBA", label: "MBA Logistics (SuperPay)", bank: /^MBA Logistics/i, customers: /^MBA Logistics/i, rails: "SuperPay ACH", kind: "broker" },
  { key: "BC-ADCOCK", label: "Adcock (Bill.com)", bank: /^Adcock Direct/i, customers: /^Adcock/i, rails: "Bill.com ACH (Inv #)", kind: "broker" },
  { key: "BC-AMFREIGHT", label: "AMFREIGHT (Bill.com)", bank: /^AMFREIGHT LLC DES:Receivable/i, customers: /^AMFREIGHT/i, rails: "Bill.com ACH", kind: "broker" },
  { key: "BC-UNITEDROUTES", label: "United Routes (Bill.com)", bank: /^United Routes LL DES:Bill\.com/i, customers: /^United Routes/i, rails: "Bill.com ACH", kind: "broker" },
  { key: "BC-ATS", label: "Auto Transport Society (Bill.com)", bank: /^Auto Transport S DES:Receivable/i, customers: /^Auto Transport Soci/i, rails: "Bill.com ACH", kind: "broker" },
  // ---- money that is not a broker ACH -------------------------------------------------------
  { key: "~VERIFY", label: "ACH account-verification micro-deposit", bank: /DES:ACCTVERIFY/i, rails: "micro-deposit", kind: "verify" },
  { key: "~CHEQUE", label: "Mobile cheque deposit", bank: /BKOFAMERICA MOBILE|MOBILE DEPOSIT/i, rails: "cheque (no reference)", kind: "cheque" },
  { key: "~ZELLE", label: "Zelle", bank: /^Zelle payment from/i, rails: "Zelle", kind: "zelle" },
  { key: "~INTERNAL", label: "Transfer from own/related account", bank: /transfer from CHK/i, rails: "internal transfer", kind: "internal" },
  { key: "~REFUND", label: "Card refund / purchase reversal", bank: /REFUND|CHECKCARD|AMAZON|WAL-?MART|Walmart/i, rails: "card", kind: "refund" },
  { key: "~RITCHIE", label: "Ritchie Bros auction proceeds", bank: /^RITCHIE BROS/i, rails: "auction payout", kind: "non-freight" },
];

export function familyOfBank(label: string | null, description: string): Family | null {
  const hay = `${label ?? ""} ${description}`;
  // verify / non-broker rails first, so "AMFREIGHT … ACCTVERIFY" never counts as freight cash.
  for (const f of FAMILIES.filter((x) => x.kind !== "broker")) if (f.bank?.test(hay)) return f;
  for (const f of FAMILIES.filter((x) => x.kind === "broker")) if (f.bank && (f.bank.test(label ?? "") || f.bank.test(description))) return f;
  return null;
}
export function familyOfCustomer(name: string | null | undefined): Family | null {
  if (!name) return null;
  for (const f of FAMILIES) if (f.customers?.test(name.trim())) return f;
  return null;
}
export function familyOfSender(from: string, subject: string): Family | null {
  // ePayManager speaks for several brokers — the subject names which ("Remittance Details for CRESTLINE …").
  if (/epaymanager/i.test(from)) {
    if (/crestline/i.test(subject)) return FAMILIES.find((f) => f.key === "CRESTLINE")!;
    if (/freight ?tec/i.test(subject)) return FAMILIES.find((f) => f.key === "FREIGHTTEC")!;
    return null;
  }
  // Super Dispatch is only the RAILS; "SuperPay from <Broker>" names the payer family.
  if (/superdispatch\.com/i.test(from)) {
    const broker = subject.match(/SuperPay from (.+)$/i)?.[1]?.trim() ?? "";
    return FAMILIES.find((f) => f.key.startsWith("SD-") && f.customers?.test(broker)) ?? null;
  }
  // TriumphPay speaks for RPM, Roadana and Direct Connect — the body/subject names which.
  if (/triumphpay/i.test(from)) {
    if (/roadana/i.test(`${from} ${subject}`)) return FAMILIES.find((f) => f.key === "ROADANA")!;
    if (/direct ?connect/i.test(subject)) return FAMILIES.find((f) => f.key === "DIRECTCONNECT")!;
    return FAMILIES.find((f) => f.key === "RPM")!;
  }
  for (const f of FAMILIES) if (f.senders?.test(from)) return f;
  return null;
}
