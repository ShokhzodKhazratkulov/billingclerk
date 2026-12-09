/**
 * READ-ONLY evidence sweep over the ARCHIVED email corpus in object storage.
 *
 * The source is the `Document` spine — every relevant inbound message the connected Gmail API
 * intake archived as an .eml in R2 — rather than a fresh provider read. Use it to reconcile
 * against exactly what production ingested.
 *
 * It applies the SAME relevance gate (relevanceOf), the SAME blob extraction (extractBlobs)
 * and the SAME deterministic adapters (dispatchAdapters) as production.
 *
 * COVERAGE LIMIT — say this in any report built on it: this corpus contains what intake
 * chose to archive. An email never classified as relevant was never archived and
 * therefore cannot appear here, so a blind-spot census over this file measures "archived but
 * unparsed", NOT "never seen". A Gmail API history audit is required to measure the latter.
 *
 * It writes NOTHING: no Documents, no PaymentEvidence, no recon cards, no flags.
 *
 * Usage:
 *   node .audit-build/fetch-archived-evidence.mjs --since=2026-04-01 --out=.audit-build/archived.json
 *
 * Env: DATABASE_URL, R2_* (object storage). No Gmail credentials required.
 */
import "dotenv/config";
import { simpleParser, type ParsedMail } from "mailparser";
import { writeFileSync } from "node:fs";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { getDocumentStream } from "@/lib/storage";
import { relevanceOf, buildAllowlist, extractBlobs, senderDomain } from "@/lib/recon-agent/gmail-message-intake";
import { dispatchAdapters } from "@/lib/recon-agent/adapters";
import { stripQuotedReply } from "@/lib/recon-agent/quoted-reply";
import { normalizeRef } from "@/lib/recon-agent/normalize";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}

interface AuditEmailLine {
  payerLabel: string;
  claimedRef: string;
  normalizedRef: string;
  amountCents: number | null;
  evidenceDate: string | null;
  parsedBy: string;
  origin: "body" | "attachment";
}

interface AuditEmail {
  uid: number;
  documentId: string;
  storageKey: string;
  messageId: string | null;
  date: string | null;
  from: string;
  domain: string;
  subject: string;
  tier: 1 | 2 | "skip";
  relevanceReason: string;
  attachments: string[];
  zeroYield: boolean;
  visionPending: number;
  lines: AuditEmailLine[];
}

async function readAll(key: string): Promise<Buffer> {
  const stream = await getDocumentStream(key);
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
  return Buffer.concat(chunks);
}

async function main() {
  const since = new Date(arg("since"));
  if (Number.isNaN(since.getTime())) throw new Error("--since must be YYYY-MM-DD");
  const out = arg("out");
  const orgArg = arg("org", "");
  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  const orgId = orgArg || process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error("cannot resolve orgId; pass --org=<id> or set GMAIL_ORG_ID");

  const docs = await withOrg(orgId, async (tx) =>
    tx.document.findMany({
      where: { orgId, source: "email", mime: "message/rfc822", createdAt: { gte: since } },
      select: { id: true, key: true, filename: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    })
  );
  console.error(`[audit] ${docs.length} archived .eml documents since ${since.toISOString().slice(0, 10)}`);

  const allowlist = buildAllowlist();
  const emails: AuditEmail[] = [];
  let scanned = 0;
  let skipped = 0;
  let errors = 0;

  const CONCURRENCY = 8;
  for (let i = 0; i < docs.length; i += CONCURRENCY) {
    const slice = docs.slice(i, i + CONCURRENCY);
    const bytes = await Promise.all(
      slice.map((d) => readAll(d.key).catch((err) => { console.error(`[audit] fetch-error ${d.id}: ${(err as Error).message}`); return null; }))
    );
    for (let j = 0; j < slice.length; j++) {
      const doc = slice[j];
      const raw = bytes[j];
      scanned++;
      if (scanned % 100 === 0) console.error(`[audit] parsed ${scanned}/${docs.length}…`);
      if (!raw) { errors++; continue; }
      let mail: ParsedMail;
      try {
        mail = await simpleParser(raw);
      } catch (err) {
        errors++;
        console.error(`[audit] parse-error ${doc.id}: ${(err as Error).message}`);
        continue;
      }
      const rel = relevanceOf(mail, allowlist);
      if (rel.tier === "skip") { skipped++; continue; }

      let lines: AuditEmailLine[] = [];
      let visionPending = 0;
      try {
        const { blobs, visionCandidates } = await extractBlobs(mail);
        visionPending = visionCandidates.length;
        // PARITY WITH PRODUCTION (gmail-message-intake.ts processGmailMessage): the
        // subject is prepended to the body blob so subject-anchored adapters can see it.
        // PARITY WITH PRODUCTION (intake.ts step 0): strip the quoted reply BEFORE any adapter
        // runs. Without this, a payer's reply that QUOTES our own dunning email ("• Load
        // 715210: $700.00, due Aug 4") is mined as if the payer had claimed that payment —
        // measured 2026-08-17: two fabricated CONFIRMED claims (PAL 715210 $700, DCL 5682436
        // $450) from replies that in fact said "payment … running on the 20th" and "paperwork
        // was received". extractBlobs does NOT strip; only intake.ts does. DEFECT_LOG C-16.
        const withSubject = [
          { text: `Subject: ${mail.subject ?? ""}\n${blobs[0]?.origin === "body" ? stripQuotedReply(blobs[0].text) : ""}`, origin: "body" as const },
          ...blobs.filter((b) => b.origin !== "body").map((b) => ({ ...b, text: stripQuotedReply(b.text) })),
        ];
        for (const blob of withSubject) {
          for (const parsed of dispatchAdapters(blob.text)) {
            lines.push({
              payerLabel: parsed.payerLabel,
              claimedRef: parsed.claimedRef,
              normalizedRef: normalizeRef(parsed.claimedRef),
              amountCents: parsed.amountCents,
              evidenceDate: parsed.evidenceDate,
              parsedBy: parsed.parsedBy,
              origin: blob.origin,
            });
          }
        }
      } catch (err) {
        errors++;
        console.error(`[audit] extract-error ${doc.id}: ${(err as Error).message}`);
        lines = [];
      }

      emails.push({
        uid: i + j + 1,
        documentId: doc.id,
        storageKey: doc.key,
        messageId: mail.messageId ?? null,
        date: mail.date ? mail.date.toISOString() : doc.createdAt.toISOString(),
        from: mail.from?.text ?? "",
        domain: senderDomain(mail),
        subject: (mail.subject ?? doc.filename ?? "").slice(0, 300),
        tier: rel.tier,
        relevanceReason: rel.reason,
        attachments: (mail.attachments ?? []).map((a) => a.filename ?? "(inline)"),
        zeroYield: lines.length === 0,
        visionPending,
        lines,
      });
    }
  }

  const totalLines = emails.reduce((n, e) => n + e.lines.length, 0);
  writeFileSync(
    out,
    JSON.stringify({ mailbox: "r2-archive", since: since.toISOString(), scanned, skipped, errors, emails }, null, 2)
  );
  console.error(
    `[audit] done: scanned=${scanned} collected=${emails.length} skipped=${skipped} errors=${errors} lines=${totalLines} → ${out}`
  );
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
