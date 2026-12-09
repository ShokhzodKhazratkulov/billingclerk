/**
 * WHICH PAYMENT FORMATS CAN NOTHING READ? — the census that should have run first.
 *
 * Every payer found broken so far (Syngin, Cox, PAL, ACV, SuperPay, CarsArrive) was found by
 * accident: someone noticed a payment that had not been booked, and only then was that payer's
 * format examined. That is a terrible way to find blind spots — it scales with luck.
 *
 * This asks the question directly: across the whole mailbox, which emails LOOK like payments
 * but produce ZERO evidence rows, and who sends them? Each row is a format nothing can read —
 * i.e. a place where real money can be sitting unbooked right now.
 *
 * Ranked by how much it plausibly matters: a sender whose zero-yield emails carry dollar
 * amounts, and whom our invoice book still shows a balance with, comes first.
 *
 * READ-ONLY.
 *
 * Usage: node .audit-build/find-unparsed.mjs --emails=…json --out=…md
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { normalizePayerName } from "@/lib/recon-agent/normalize";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

interface SweptEmail {
  date: string | null; subject: string; from: string; domain: string;
  attachments: string[]; zeroYield: boolean; visionPending: number;
  lines: { amountCents: number | null }[];
}

/** The tight payment-intent vocabulary — an email matching this is CLAIMING a payment. */
const INTENT =
  /\b(remittance|remit(?:ted)?|vendpymt|superpaid|superpay|payment\s+(?:advice|confirmation|notification|received|issued|sent)|has\s+issued\s+payment|you\s+(?:got|received)\s+.{0,20}paid|proof\s+of\s+payment|direct\s+deposit|paystub|voucher)\b/i;
const AMOUNT = /\$\s?\d[\d,]*(?:\.\d{2})?/;

async function main() {
  const emailsPath = arg("emails");
  const outPath = arg("out");
  const doc = JSON.parse(readFileSync(emailsPath, "utf8")) as { emails: SweptEmail[] };

  // Who do we still have money outstanding with? A blind format for one of these payers is
  // where unbooked cash actually hides.
  const openByPayer = new Map<string, { n: number; cents: number; name: string }>();
  // RLS: the audit role is NOT rolbypassrls, so a bare findMany on a tenant table is denied
  // (C-1). Every read here runs inside withOrg for the org under audit.
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const orgId = arg("org", "") || process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error("cannot resolve orgId; pass --org=<id> or set GMAIL_ORG_ID");
  const openRows = await withOrg(orgId, async (tx) =>
    tx.financials.findMany({
      where: { orgId, invoiceStatus: { not: "Paid" } },
      select: { grossRate: true, load: { select: { customer: { select: { name: true } } } } },
    })
  );
  for (const f of openRows) {
    const name = f.load?.customer?.name ?? "?";
    const k = normalizePayerName(name);
    const cur = openByPayer.get(k) ?? { n: 0, cents: 0, name };
    openByPayer.set(k, { n: cur.n + 1, cents: cur.cents + f.grossRate, name });
  }

  interface Row {
    sender: string; domain: string; zeroYield: number; withAmount: number;
    withAttachment: number; visionPending: number; examples: string[];
    openInvoices: number; openCents: number; openName: string | null;
  }
  const bySender = new Map<string, Row>();
  for (const e of doc.emails) {
    if (!e.zeroYield) continue;
    if (!INTENT.test(e.subject ?? "")) continue; // only emails that CLAIM a payment
    const sender = (e.from.match(/<([^>]+)>/)?.[1] ?? e.from ?? e.domain).toLowerCase();
    const row = bySender.get(sender) ?? {
      sender, domain: e.domain, zeroYield: 0, withAmount: 0, withAttachment: 0,
      visionPending: 0, examples: [], openInvoices: 0, openCents: 0, openName: null,
    };
    row.zeroYield++;
    if (AMOUNT.test(e.subject)) row.withAmount++;
    if (e.attachments.length) row.withAttachment++;
    if (e.visionPending) row.visionPending++;
    if (row.examples.length < 3) row.examples.push(`${e.date?.slice(0, 10) ?? "?"} "${e.subject.slice(0, 72)}"`);
    bySender.set(sender, row);
  }

  // Tie each sender to any outstanding balance, by domain stem against the customer name.
  for (const row of bySender.values()) {
    const stem = row.domain.split(".")[0].replace(/[^a-z0-9]/gi, "").toUpperCase();
    if (stem.length < 4) continue;
    for (const [k, v] of openByPayer) {
      if (k.includes(stem) || stem.includes(k)) {
        row.openInvoices = v.n; row.openCents = v.cents; row.openName = v.name;
        break;
      }
    }
  }

  const rows = [...bySender.values()].sort(
    (a, b) => b.openCents - a.openCents || b.zeroYield - a.zeroYield
  );

  const md: string[] = [];
  md.push("# Payment emails nothing can read — the blind-spot census", "");
  md.push(
    "Every entry is a sender whose emails CLAIM a payment in the subject yet produce zero evidence rows. Each is a format no adapter understands, so money named in it is invisible to the agent. Ranked by the balance still open with that payer.",
    ""
  );
  md.push(
    `Swept ${doc.emails.length} collected emails; ${rows.reduce((n, r) => n + r.zeroYield, 0)} payment-claiming emails across ${rows.length} senders yielded nothing.`,
    ""
  );
  md.push("| Sender | Zero-yield | Subject names $ | Has attachment | Needs OCR | Open with this payer | Examples |");
  md.push("|---|---|---|---|---|---|---|");
  for (const r of rows)
    md.push(
      `| ${r.sender} | ${r.zeroYield} | ${r.withAmount} | ${r.withAttachment} | ${r.visionPending} | ${r.openInvoices ? `${r.openInvoices} · ${money(r.openCents)}` : "—"} | ${r.examples.join("<br>").replace(/\|/g, "/")} |`
    );

  writeFileSync(outPath, md.join("\n"));
  console.error(`[census] ${rows.length} senders with unreadable payment mail → ${outPath}`);
  for (const r of rows.slice(0, 14))
    console.error(`  ${String(r.zeroYield).padStart(4)} × ${r.sender.padEnd(44)} open ${r.openInvoices ? money(r.openCents) : "—"}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
