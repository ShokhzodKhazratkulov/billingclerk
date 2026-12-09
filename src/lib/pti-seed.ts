/**
 * Insert-on-first-use PTI template seeding (org-configurable later — no admin
 * edit UI ships in this slice).
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { PTI_TEMPLATE_CONTENT_VERSION, ptiTemplateSeed } from "@/lib/pti-templates";
import type { PtiEquipmentType } from "@/lib/mobile/pti-contract";
import type { Db } from "@/lib/pti-db";

/**
 * Get the org's NEWEST ACTIVE template for an equipment type, inserting the
 * frozen seed on first use AND when the org's newest row is a stale content
 * generation.
 *
 * CONTENT ROLLOUT (2026-09-09, C-65 expand/contract). `version` is a per-org
 * sequence, so it cannot say which CONTENT an org holds; `contentVersion`
 * does. When the newest row's contentVersion is below
 * PTI_TEMPLATE_CONTENT_VERSION we insert the new content at version max+1 and
 * LEAVE THE OLD ROW ACTIVE. That is the whole expand half of the window:
 * `submitPti` accepts any active template, so a phone that went offline
 * holding a v1 draft still submits it, while every new inspection is handed
 * the newest active row by getPtiToday. Retiring v1 (isActive=false) is a
 * SEPARATE, LATER release — doing it here would 409 every queued draft.
 *
 * Race-safe by PROPAGATION, not by catch-and-retry:
 * mirrors getOrCreateActiveInspection's documented reasoning
 * (src/lib/inspection.ts) — a concurrent first-use collides on
 * @@unique([orgId, equipmentType, version]), and Postgres aborts the WHOLE
 * transaction after that error, so recovering with a query inside this same
 * (now-aborted) tx is impossible. Let the unique violation propagate; the
 * CALLER (the GET /pti/today route) retries the whole withOrg operation once
 * against a fresh tx, which then finds the winner's row.
 */
export async function ensureActivePtiTemplate(
  orgId: string,
  equipmentType: PtiEquipmentType,
  tx: Db
) {
  // Query the TOP version regardless of isActive: if the org retired its only
  // version, re-creating the seed at the CONSTANT version would collide with
  // @@unique(orgId, equipmentType, version) on every request — a permanent
  // 500 loop on the driver's home screen (review #328 F5). Seed the NEXT
  // version instead.
  const existing = await tx.ptiChecklistTemplate.findFirst({
    where: { orgId, equipmentType },
    orderBy: { version: "desc" },
  });
  // Two independent reasons to seed: nothing active (first use, or the org
  // retired its only version), or the newest row predates this build's
  // content. Both insert at max(version)+1; neither ever deactivates a row.
  if (existing?.isActive && existing.contentVersion >= PTI_TEMPLATE_CONTENT_VERSION) {
    return existing;
  }

  const seed = ptiTemplateSeed(equipmentType);
  return tx.ptiChecklistTemplate.create({
    data: {
      orgId,
      equipmentType,
      name: seed.name,
      version: (existing?.version ?? 0) + 1,
      contentVersion: seed.contentVersion,
      isActive: true,
      // Prisma's Json input type needs a plain-object-shaped value (an index
      // signature); the frozen content is nominally typed
      // (PtiChecklistSectionDef[]), so this is a structural cast, not a
      // validation bypass — settlement-assembly.ts's sourceSnapshot uses the
      // same cast for the same reason.
      sections: seed.sections as unknown as Prisma.InputJsonValue,
    },
  });
}
