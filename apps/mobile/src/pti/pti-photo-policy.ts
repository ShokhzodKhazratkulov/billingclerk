import { answerKey, type PtiAnswers, type PtiTemplateSection } from './pti-domain';

/** A photo for one check cannot satisfy another, including carried-forward defects. */
export function missingPtiPhotoKeys(
  sections: readonly PtiTemplateSection[],
  answers: PtiAnswers,
  photos: readonly { sectionKey: string; itemKey: string; localUri: string }[],
  required: boolean,
): string[] {
  if (!required) return [];
  const evidenced = new Set(photos.filter((photo) => photo.localUri.length > 0)
    .map((photo) => answerKey(photo.sectionKey, photo.itemKey)));
  return sections.flatMap((section) => section.items
    .map((item) => answerKey(section.key, item.key))
    .filter((key) => answers[key]?.result === 'Fail' && !evidenced.has(key)));
}
