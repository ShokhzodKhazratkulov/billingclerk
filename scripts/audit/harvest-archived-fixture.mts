/**
 * Harvest ONE archived .eml document into a REDACTED golden fixture.
 *
 * The corpus rule (golden/README.md): every new production reconciliation bug gets its real
 * email committed here — redacted — BEFORE the fix closes, so the fix lands with a regression
 * lock. This reads a Document already archived in object storage (no live provider access,
 * and the exact bytes production
 * ingested).
 *
 * Emits the intake blob the pipeline actually sees ("Subject: …\n<body>"), redacted via the
 * production redactPii, and REFUSES to write if redaction changed what the adapters read or
 * left a PII violation behind.
 *
 * Usage: node .audit-build/harvest-archived-fixture.mjs (--doc=<documentId> | --eml=<path>) --name=<file.txt> \
 *          [--dir=src/lib/recon-agent/golden/fixtures]
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { extractBlobs } from "@/lib/recon-agent/gmail-message-intake";
import { withOrg } from "@/lib/with-org";
import { getDocumentStream } from "@/lib/storage";
import { redactPii, findRedactionViolations } from "@/lib/recon-agent/golden/redact";
import { dispatchAdapters } from "@/lib/recon-agent/adapters";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}

async function readAll(key: string): Promise<Buffer> {
  const stream = await getDocumentStream(key);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
  return Buffer.concat(chunks);
}

async function main() {
  const docId = arg("doc", "");
  const name = arg("name");
  const dir = arg("dir", "src/lib/recon-agent/golden/fixtures");
  const orgId = arg("org", "") || process.env.GMAIL_ORG_ID || "org_default";

  // --eml=<path> reads a message from a local read-only mailbox sweep instead of an archived
  // Document — for payer formats production never archived (the connection was down, or the
  // message predates intake). Same redaction and equivalence refusals either way.
  const emlPath = arg("eml", "");
  if (!emlPath && !docId) throw new Error("pass --doc=<documentId> or --eml=<path>");
  let bytes: Buffer;
  if (emlPath) {
    bytes = readFileSync(emlPath);
  } else {
    const [doc] = await withOrg(orgId, async (tx) =>
      tx.document.findMany({ where: { orgId, id: docId }, select: { key: true, filename: true } })
    );
    if (!doc) throw new Error(`no Document ${docId} in org ${orgId}`);
    bytes = await readAll(doc.key);
  }
  const mail = await simpleParser(bytes);
  // --blob=attachment captures the ATTACHMENT text the adapters read (a CSV letter, a PDF's
  // text layer) rather than the email body; the body is the default (an .eml whose remittance
  // is prose). Both are the intake blob verbatim — nothing is reformatted.
  // --blob=attachment:N picks the Nth attachment blob (1-based) when the load-bearing text is
  // not in the first one (a rate confirmation behind a cover sheet).
  const which = arg("blob", "body");
  let raw: string;
  if (which.startsWith("attachment")) {
    const { blobs } = await extractBlobs(mail);
    const nth = Number(which.split(":")[1] ?? "1");
    const att = blobs.filter((b) => b.origin === "attachment")[nth - 1];
    if (!att) throw new Error(`${docId || emlPath} has no attachment blob #${nth} to capture`);
    raw = att.text;
  } else {
    raw = `Subject: ${mail.subject ?? ""}\n${mail.text ?? ""}`;
  }
  const redacted = redactPii(raw);

  // Redaction must not touch a single load-bearing money field (same check harvest-fixtures runs).
  const money = (drafts: ReturnType<typeof dispatchAdapters>) =>
    JSON.stringify(drafts.map((d) => ({
      payerLabel: d.payerLabel, claimedRef: d.claimedRef, amountCents: d.amountCents,
      evidenceDate: d.evidenceDate, parsedBy: d.parsedBy,
      statedTotalCents: (d.rawExtract as { statedTotalCents?: unknown }).statedTotalCents ?? null,
    })));
  const before = money(dispatchAdapters(raw));
  const after = money(dispatchAdapters(redacted));
  if (before !== after) {
    console.error(`[harvest] REFUSING ${name}: redaction changed adapter output`);
    console.error(`  before: ${before}\n  after:  ${after}`);
    process.exit(2);
  }
  const violations = findRedactionViolations(redacted);
  if (violations.length > 0) {
    console.error(`[harvest] REFUSING ${name}: ${violations.length} redaction violations remain`);
    for (const v of violations.slice(0, 5)) console.error(`  ${JSON.stringify(v)}`);
    process.exit(2);
  }
  writeFileSync(join(dir, name), redacted);
  console.error(`[harvest] wrote ${join(dir, name)} (${redacted.length} chars; raw adapters yield ${JSON.parse(after).length} drafts)`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
