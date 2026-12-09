import crypto from "node:crypto";
import type {
  InspectionToken,
  LoadInspection,
  Prisma,
} from "@prisma/client";
import prisma from "@/lib/db";
import {
  parseInspectionExecutionScope,
  type InspectionExecutionScope,
} from "@/lib/inspection-execution-scope";
import type { InspectionPhase } from "@/lib/inspection-shared";
import { withOrg } from "@/lib/with-org";

type Db = Prisma.TransactionClient | typeof prisma;

/** Capture links live 7 days; minting a new one revokes the old (rotate). */
export const INSPECTION_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Mint a fresh capture token for one phase, revoking any prior unrevoked
 * same-phase tokens first (rotate — at most one live link per phase). Token
 * table is RLS-exempt, so `db` may be bare prisma OR a withOrg tx.
 */
export async function rotateInspectionToken(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  executionScope: InspectionExecutionScope,
  db: Db = prisma
): Promise<InspectionToken> {
  await db.inspectionToken.updateMany({
    where: { orgId, inspectionId, phase, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return db.inspectionToken.create({
    data: {
      // Invite-flow precedent: 32 bytes of CSPRNG entropy IS the access control
      // for this pre-auth surface (plaintext + @unique lookup).
      token: crypto.randomBytes(32).toString("base64url"),
      orgId,
      inspectionId,
      phase,
      executionScope: executionScope as Prisma.InputJsonObject,
      expiresAt: new Date(Date.now() + INSPECTION_TOKEN_TTL_MS),
    },
  });
}

export type ResolvedInspectionToken =
  | { state: "invalid" | "expired" | "revoked" }
  | {
      state: "ok";
      /** The token ROW's cuid — the public routes' rate-limit key (never the
       *  plaintext token: Redis keys shouldn't carry the credential). */
      tokenId: string;
      orgId: string;
      inspectionId: string;
      phase: InspectionPhase;
      executionScope: InspectionExecutionScope;
      inspection: LoadInspection;
    };

/**
 * Resolve a public capture token to its inspection. Two-step by necessity:
 * the token row is read on BARE prisma (RLS-exempt — no org known yet), then
 * the inspection row is read inside withOrg (RLS-governed; an include on the
 * exempt findUnique could not cross the RLS wall). A token whose inspection
 * is Voided (or gone) resolves invalid — voiding kills its links.
 */
export async function resolveInspectionToken(
  token: string | null | undefined
): Promise<ResolvedInspectionToken> {
  if (!token) return { state: "invalid" };
  const row = await prisma.inspectionToken.findUnique({ where: { token } });
  if (!row) return { state: "invalid" };
  if (row.revokedAt) return { state: "revoked" };
  if (row.expiresAt.getTime() < Date.now()) return { state: "expired" };
  const executionScope = parseInspectionExecutionScope(row.executionScope);
  // Tokens issued before durable execution scoping landed are deliberately
  // unusable. They live for at most seven days and can be rotated from the
  // authenticated mint surface; guessing Direct authority here would preserve
  // the exact owner-drift hole this field closes.
  if (!executionScope) return { state: "invalid" };
  const inspection = await withOrg(row.orgId, (tx) =>
    tx.loadInspection.findFirst({
      where: { id: row.inspectionId, orgId: row.orgId },
    })
  );
  if (!inspection || inspection.status === "Voided") {
    return { state: "invalid" };
  }
  return {
    state: "ok",
    tokenId: row.id,
    orgId: row.orgId,
    inspectionId: row.inspectionId,
    phase: row.phase === "Delivery" ? "Delivery" : "Pickup",
    executionScope,
    inspection,
  };
}
