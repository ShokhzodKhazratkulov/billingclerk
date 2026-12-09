/** Initial-submit evidence rules shared by the HTTP preflight and transaction. */
import { z } from "zod";
import { clientMutationIdSchema } from "@/lib/validation";
import type { PtiValidatedItem } from "@/lib/pti-validation";
import { PTI_PHOTO_CAP } from "@/lib/pti-evidence-limits";

export const ptiSubmitPhotoSchema = z.object({
  sectionKey: z.string().min(1).max(60),
  itemKey: z.string().min(1).max(60),
  clientMutationId: clientMutationIdSchema,
  // A dedicated namespace prevents a photo from aliasing signature or text parts.
  fileField: z.string().regex(/^photo_[A-Za-z0-9_-]{1,100}$/),
}).strict();

export const ptiSubmitPhotosSchema = z.array(ptiSubmitPhotoSchema).max(PTI_PHOTO_CAP)
  .superRefine((photos, context) => {
    for (const field of ["clientMutationId", "fileField"] as const) {
      const seen = new Set<string>();
      for (const [index, photo] of photos.entries()) {
        if (seen.has(photo[field])) context.addIssue({
          code: "custom", path: [index, field], message: `Duplicate photo ${field}`,
        });
        seen.add(photo[field]);
      }
    }
  });

export type PtiSubmitPhotoManifest = z.infer<typeof ptiSubmitPhotoSchema>;
export type PtiStoredSubmitPhoto = Omit<PtiSubmitPhotoManifest, "fileField"> & { fileKey: string };
type ItemKey = { sectionKey: string; itemKey: string };
const keyFor = (item: ItemKey) => JSON.stringify([item.sectionKey, item.itemKey]);

export type PtiEvidenceCheck =
  | { ok: true }
  | { ok: false; reason: "invalid_photos"; issues: string[] }
  | { ok: false; reason: "photo_required"; issues: string[]; missingItems: ItemKey[] };

export function validatePtiSubmitEvidence(
  items: readonly PtiValidatedItem[],
  photos: readonly (ItemKey & { clientMutationId: string })[],
  requireDefectPhoto: boolean,
): PtiEvidenceCheck {
  const itemKeys = new Set(items.map(keyFor));
  const photoKeys = new Set<string>();
  const mutationIds = new Set<string>();
  const issues: string[] = [];
  if (photos.length > PTI_PHOTO_CAP) issues.push(`At most ${PTI_PHOTO_CAP} photos are allowed.`);
  for (const photo of photos) {
    const key = keyFor(photo);
    if (!itemKeys.has(key)) issues.push(`Photo does not match a checklist item: ${photo.sectionKey}/${photo.itemKey}.`);
    if (mutationIds.has(photo.clientMutationId)) issues.push("Duplicate photo clientMutationId.");
    mutationIds.add(photo.clientMutationId);
    photoKeys.add(key);
  }
  if (issues.length) return { ok: false, reason: "invalid_photos", issues };
  const missingItems = requireDefectPhoto
    ? items.filter((item) => item.result === "Fail" && !photoKeys.has(keyFor(item)))
        .map(({ sectionKey, itemKey }) => ({ sectionKey, itemKey }))
    : [];
  return missingItems.length ? {
    ok: false, reason: "photo_required", missingItems,
    issues: ["Add a photo to each failed checklist item before submitting."],
  } : { ok: true };
}
