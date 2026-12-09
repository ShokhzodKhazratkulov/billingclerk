/**
 * READ-ONLY batch-payment attribution.
 *
 * Some brokers (Syngin, Ready/Manheim) pay a WEEK of loads in ONE ACH whose addenda carries
 * their own payment id and no load reference at all. Neither the email path (they send no
 * remittance) nor ref matching can attribute those credits, yet the money is plainly ours:
 * the payer's cash-in exceeds what we have booked as paid.
 *
 * This step asks the only question that can be answered deterministically: is there a set of
 * this payer's STILL-OPEN invoices that sums EXACTLY to the credit? A subset-sum with
 * solution COUNTING, not a search that stops at the first hit — because a credit that can be
 * explained two different ways is not evidence about either. Only a UNIQUE subset is
 * reported as an attribution; everything else is reported as ambiguous, with the count.
 *
 * Writes nothing. Suggests nothing be booked automatically — a human confirms each set.
 *
 * Usage:
 *   node .audit-build/batch-attribute.mjs --bank=/path/bank.json --out=/path/batches.md
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import prisma from "@/lib/db";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}

const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

interface BankDeposit {
  date: string;
  amountCents: number;
  description: string;
  payerLabel?: string | null;
}

interface Candidate {
  financialsId: string;
  loadNumber: string | null;
  grossRate: number;
  invoiceStatus: string;
  deliveryDate: Date | null;
}

/** How many distinct subsets of `items` sum to `target`, capped at `cap` (we only ever need
 *  to know "none", "exactly one", or "more than one"). Counting DP over cents, with the
 *  witness kept for the unique case. Amounts are integer cents throughout — no float sums. */
function countSubsets(
  items: Candidate[],
  target: number,
  cap = 2
): { count: number; witness: Candidate[] | null } {
  // counts[s] = number of subsets summing to s; picks[s] = one witness subset (indices).
  const counts = new Map<number, number>([[0, 1]]);
  const picks = new Map<number, number[]>([[0, []]]);
  for (let i = 0; i < items.length; i++) {
    const v = items[i].grossRate;
    // Iterate a snapshot in DESCENDING sum order so each item is used at most once.
    const sums = [...counts.keys()].sort((a, b) => b - a);
    for (const s of sums) {
      const next = s + v;
      if (next > target) continue;
      const add = counts.get(s)!;
      const prev = counts.get(next) ?? 0;
      counts.set(next, Math.min(prev + add, cap + 1));
      if (prev === 0) picks.set(next, [...picks.get(s)!, i]);
    }
  }
  const count = counts.get(target) ?? 0;
  const witness = count === 1 ? picks.get(target)!.map((i) => items[i]) : null;
  return { count, witness };
}

/** Bank payer label → the Customer names that payer settles for. */
const FAMILIES: Record<string, string[]> = {
  "SYNGIN TECHNOLOG": ["Syngin Technology"],
  "MANHEIM US": ["Ready Logistics", "Manheim", "Carsarrive Network Inc.", "CarsArrive Network"],
  "ACV AUCTIONS INC": ["ACV Transportation", "ACV Transportation LLC"],
  "PREOWNED AUTO": ["Preowned Auto Logistics, Inc.", "Preowned", "PAL"],
  RPMFREIGHTSY9170: ["RPM", "RPM Freight Systems"],
  POSEYLOGISTI1156: ["Posey Logistics"],
};

async function main() {
  const bankPath = arg("bank");
  const outPath = arg("out");
  const bank = JSON.parse(readFileSync(bankPath, "utf8")) as BankDeposit[];

  const lines: string[] = ["# Batch-payment attribution — which open invoices did each ACH pay?", ""];
  lines.push(
    "A broker that settles a week of loads in one ACH leaves no per-load reference. For each credit below, every subset of that payer's STILL-OPEN invoices was counted; only a **unique** exact-sum subset is treated as an attribution. Confirm before booking — a unique sum is strong evidence, not proof of which specific loads the payer intended."
  );
  lines.push("");

  for (const [payer, names] of Object.entries(FAMILIES)) {
    const credits = bank.filter((d) => (d.payerLabel ?? "").toUpperCase() === payer);
    if (credits.length === 0) continue;

    const open = (await prisma.financials.findMany({
      where: { invoiceStatus: { not: "Paid" }, load: { is: { customer: { is: { name: { in: names } } } } } },
      select: {
        id: true,
        grossRate: true,
        invoiceStatus: true,
        load: { select: { loadNumber: true, deliveryDate: true } },
      },
    })) as Array<{
      id: string;
      grossRate: number;
      invoiceStatus: string;
      load: { loadNumber: string | null; deliveryDate: Date | null } | null;
    }>;

    const candidates: Candidate[] = open.map((f) => ({
      financialsId: f.id,
      loadNumber: f.load?.loadNumber ?? null,
      grossRate: f.grossRate,
      invoiceStatus: f.invoiceStatus,
      deliveryDate: f.load?.deliveryDate ?? null,
    }));
    if (candidates.length === 0) continue;

    const creditTotal = credits.reduce((n, d) => n + d.amountCents, 0);
    const openTotal = candidates.reduce((n, c) => n + c.grossRate, 0);
    lines.push(`## ${payer} — ${names.join(", ")}`);
    lines.push("");
    lines.push(
      `${credits.length} credits totalling ${money(creditTotal)} in the statement window; ${candidates.length} open invoices totalling ${money(openTotal)}.`
    );
    lines.push("");

    for (const d of credits) {
      // A credit can only pay loads DELIVERED by then — a load delivered after the ACH
      // cleared was not in that batch. This both shrinks the search and stops the DP
      // "explaining" a payment with work that had not happened yet.
      const cutoff = new Date(d.date);
      cutoff.setDate(cutoff.getDate() + 3); // small grace for delivery/ACH same-week timing
      const eligible = candidates.filter((c) => c.deliveryDate !== null && c.deliveryDate <= cutoff);
      if (eligible.length === 0) {
        lines.push(`- **${d.date} ${money(d.amountCents)}** — no open invoice delivered by then; this credit paid loads already booked, or work not in this book.`);
        continue;
      }
      const { count, witness } = countSubsets(eligible, d.amountCents);
      if (count === 0) {
        lines.push(
          `- **${d.date} ${money(d.amountCents)}** — no subset of the ${eligible.length} eligible open invoices sums to it. Either it settled already-booked loads, or it was a partial/mixed batch.`
        );
      } else if (count === 1 && witness) {
        lines.push(
          `- **${d.date} ${money(d.amountCents)}** — **unique match**: ${witness.length} open invoice(s) sum exactly:`
        );
        for (const w of witness)
          lines.push(
            `    - load \`${w.loadNumber ?? "?"}\` ${money(w.grossRate)} (${w.invoiceStatus}, delivered ${w.deliveryDate?.toISOString().slice(0, 10) ?? "?"})`
          );
      } else {
        lines.push(
          `- **${d.date} ${money(d.amountCents)}** — ${count > 2 ? "more than 2" : count} different subsets of the open invoices sum to it; cannot be pinned. Needs the payer's own statement.`
        );
      }
    }
    lines.push("");
  }

  writeFileSync(outPath, lines.join("\n"));
  console.error(`[batch] → ${outPath}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
