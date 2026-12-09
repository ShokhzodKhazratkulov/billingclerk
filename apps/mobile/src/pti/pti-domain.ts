/**
 * Pure PTI (pre-trip inspection) domain logic.
 *
 * Lives with no native/React imports because the mobile test environment has
 * no renderer — every rule that decides correctness (can the driver submit?
 * is a Fail missing its required note? what does "safe to operate" mean?)
 * must be reachable from a plain `vitest run`, or it goes untested until a
 * device catches it. Mirrors the precedent in
 * `providers/workspace-availability.ts`.
 */

export type PtiResult = 'Pass' | 'Fail' | 'NA';
export type PtiSeverity = 'Minor' | 'NeedsRepair' | 'OutOfService';
export type PtiType = 'PreTrip' | 'PostTrip';

/** Which condition a whole zone can be declared "not applicable" for. */
export type PtiItemConditional = 'loaded' | 'trailer' | 'screwDeck';

export interface PtiTemplateItem {
  key: string;
  label: string;
  critical: boolean;
  /**
   * v2 content only, and OPTIONAL for exactly one release: a v1 template row
   * (49 items, no walk order) is still active on the server and still parses,
   * so every reader here must render correctly with all three absent. See
   * `pti-zone-contract.ts` — the walk screen builds zones from either shape.
   */
  help?: string;
  federalPart?: string;
  conditional?: PtiItemConditional;
}

export interface PtiTemplateSection {
  key: string;
  label: string;
  items: PtiTemplateItem[];
  /** 1-based position in the driver's physical walk (v2 content only). */
  walkOrder?: number;
}

export interface PtiTemplate {
  id: string;
  equipmentType: string;
  name: string;
  version: number;
  /** Content generation: 1 = the 49-item checklist, 2 = the 19-item walk.
   *  Absent from a server that predates the redesign ⇒ generation 1. */
  contentVersion?: number;
  sections: PtiTemplateSection[];
}

export interface PtiAnswer {
  result: PtiResult;
  note: string | null;
  severity: PtiSeverity | null;
}

export type PtiAnswers = Record<string, PtiAnswer>;

/** 49 CFR 396.13(b): what the driver decided about ONE defect on the previous
 *  report. `Confirmed` = the carrier's certification is accepted and the
 *  defect is closed; `StillPresent` = it is carried forward into today. */
export type PtiPriorDisposition = 'Confirmed' | 'StillPresent';

/**
 * ONE disposition as the DRAFT holds it.
 *
 * `sectionKey`/`itemKey` are not on the wire — they are what lets the submit
 * re-derive the disposition from today's answers instead of trusting a choice
 * the driver made minutes and several screens ago (F3). Without them the phone
 * cannot tell, offline and hours later, which of today's rows a `StillPresent`
 * was about, and the server refuses the WHOLE submission when the two
 * disagree (`invalid_prior_review`). Absent on an entry written before this
 * fix; `normalizeDraft` backfills them as empty, which forces `Confirmed` —
 * the only disposition that can never contradict today's answers.
 */
export interface PtiPriorDispositionEntry {
  defectId: string;
  disposition: PtiPriorDisposition;
  sectionKey: string;
  itemKey: string;
}

/** The `priorReview` part exactly as the server parses it. The draft's richer
 *  entry is projected down to this at the transport, so the local bookkeeping
 *  that makes the re-derivation possible never leaks onto the wire. */
export interface PtiPriorReviewWirePayload {
  inspectionId: string;
  dispositions: { defectId: string; disposition: PtiPriorDisposition }[];
}

/**
 * The 396.13(c) review certification, carried inside TODAY's submission —
 * the same outbox command, the same transaction, and covered by the same
 * drawn signature. Null until the driver passes the gate; a rig whose last
 * report was clean never has one.
 */
export interface PtiPriorReviewRecord {
  inspectionId: string;
  dispositions: PtiPriorDispositionEntry[];
}

/**
 * Per-zone telemetry (spec §2, principle 7). Silent and NEVER a gate: it
 * exists so the owner's weekly review can see a pencil-whipped walk, not so
 * the app can refuse one.
 */
export interface PtiZoneTiming {
  zoneKey: string;
  enteredAt: string;
  clearedAt: string | null;
}

export interface PtiSubmissionItem {
  sectionKey: string;
  itemKey: string;
  result: PtiResult;
  note?: string;
  severity?: PtiSeverity;
}

export interface SectionProgress {
  answered: number;
  total: number;
  complete: boolean;
}

export interface OverallProgress {
  answered: number;
  total: number;
}

export interface DefectSummary {
  minor: number;
  needsRepair: number;
  outOfService: number;
  total: number;
  hasDefects: boolean;
  hasOutOfService: boolean;
}

/** Safety defaults are part of the attestation, not presentation. A failed
 * critical check can only mean OutOfService; an ordinary failed check starts
 * at NeedsRepair and may be explicitly reclassified by the driver. */
export function defaultPtiSeverity(item: PtiTemplateItem): PtiSeverity {
  return item.critical ? 'OutOfService' : 'NeedsRepair';
}

/** Every answer is addressed by this composite key — a template's item keys
 *  are only unique within their own section. */
export function answerKey(sectionKey: string, itemKey: string): string {
  return `${sectionKey}::${itemKey}`;
}

export function allTemplateItems(
  template: PtiTemplate
): { section: PtiTemplateSection; item: PtiTemplateItem }[] {
  return template.sections.flatMap((section) =>
    section.items.map((item) => ({ section, item }))
  );
}

export function sectionProgress(
  section: PtiTemplateSection,
  answers: PtiAnswers
): SectionProgress {
  const total = section.items.length;
  const answered = section.items.filter(
    (item) => answers[answerKey(section.key, item.key)] !== undefined
  ).length;
  return { answered, total, complete: total > 0 && answered === total };
}

export function overallProgress(
  template: PtiTemplate,
  answers: PtiAnswers
): OverallProgress {
  const all = allTemplateItems(template);
  const answered = all.filter(
    ({ section, item }) => answers[answerKey(section.key, item.key)] !== undefined
  ).length;
  return { answered, total: all.length };
}

/** A Fail on a critical item is not a valid answer without an explanation —
 *  the server re-derives this too (C-2: this gate is display-only here). */
export function isAnswerValid(
  item: PtiTemplateItem,
  answer: PtiAnswer | undefined
): boolean {
  if (!answer) return false;
  if (answer.result === 'Fail' && item.critical) {
    return (
      answer.severity === 'OutOfService' &&
      Boolean(answer.note && answer.note.trim().length > 0)
    );
  }
  return true;
}

/** Confirming a section clear is a single deliberate decision: preserve every
 * answer the driver already made and fill only unanswered rows with Pass. */
export function confirmSectionClear(
  section: PtiTemplateSection,
  answers: PtiAnswers
): PtiAnswers {
  const next = { ...answers };
  for (const item of section.items) {
    const key = answerKey(section.key, item.key);
    if (!next[key]) next[key] = { result: 'Pass', note: null, severity: null };
  }
  return next;
}

export function canSubmitChecklist(
  template: PtiTemplate,
  answers: PtiAnswers
): boolean {
  return allTemplateItems(template).every(({ item, section }) =>
    isAnswerValid(item, answers[answerKey(section.key, item.key)])
  );
}

/** Composite keys of every item still blocking submission, so the UI can
 *  point the driver at exactly what is missing instead of a bare "can't
 *  submit". */
export function blockingAnswerKeys(
  template: PtiTemplate,
  answers: PtiAnswers
): string[] {
  return allTemplateItems(template)
    .filter(
      ({ item, section }) =>
        !isAnswerValid(item, answers[answerKey(section.key, item.key)])
    )
    .map(({ item, section }) => answerKey(section.key, item.key));
}

export function defectSummary(
  template: PtiTemplate,
  answers: PtiAnswers
): DefectSummary {
  let minor = 0;
  let needsRepair = 0;
  let outOfService = 0;
  for (const { section, item } of allTemplateItems(template)) {
    const answer = answers[answerKey(section.key, item.key)];
    if (!answer || answer.result !== 'Fail') continue;
    const severity = answer.severity ?? defaultPtiSeverity(item);
    if (severity === 'OutOfService') outOfService += 1;
    else if (severity === 'NeedsRepair') needsRepair += 1;
    else minor += 1;
  }
  const total = minor + needsRepair + outOfService;
  return {
    minor,
    needsRepair,
    outOfService,
    total,
    hasDefects: total > 0,
    hasOutOfService: outOfService > 0,
  };
}

/**
 * Display-only. The server independently re-derives safe-to-operate from the
 * submitted items (C-2) — this never gates submission, only what the review
 * screen shows the driver before they sign.
 */
export function isSafeToOperate(
  template: PtiTemplate,
  answers: PtiAnswers
): boolean {
  return !defectSummary(template, answers).hasOutOfService;
}

export function toSubmissionItems(
  template: PtiTemplate,
  answers: PtiAnswers
): PtiSubmissionItem[] {
  return allTemplateItems(template).map(({ section, item }) => {
    const answer = answers[answerKey(section.key, item.key)];
    if (!answer) {
      throw new Error(
        `Cannot build a submission: "${item.label}" has no answer.`
      );
    }
    const entry: PtiSubmissionItem = {
      sectionKey: section.key,
      itemKey: item.key,
      result: answer.result,
    };
    if (answer.note && answer.note.trim().length > 0) entry.note = answer.note.trim();
    if (answer.result === 'Fail' && answer.severity) entry.severity = answer.severity;
    return entry;
  });
}

export function durationSeconds(startedAt: string, completedAt: string): number {
  const started = new Date(startedAt).getTime();
  const completed = new Date(completedAt).getTime();
  if (Number.isNaN(started) || Number.isNaN(completed)) return 0;
  return Math.max(0, Math.round((completed - started) / 1000));
}

/** Purely presentational — the compliance-nudge copy swap, never a gate. */
export function isSubSixtySeconds(seconds: number): boolean {
  return seconds < 60;
}

export function formatDurationLabel(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

/** Re-exported so PTI callers keep importing it from here, but the rule itself
 *  lives in ONE place now — the vehicle inspection had a second, laxer parser
 *  that silently stored unreadable input as `null`. */
export { parseOdometerInput } from '@/domain/odometer';

const MUTATION_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Minted once, when the driver STARTS an inspection, and carried across every
 *  retry and relaunch — this is the exactly-once identity the server keys its
 *  idempotency on. Character set is deliberately a subset of the server's
 *  `[A-Za-z0-9._:-]+` contract. */
export function generateClientMutationId(prefix: string): string {
  let random = '';
  for (let index = 0; index < 12; index += 1) {
    random += MUTATION_ID_ALPHABET[Math.floor(Math.random() * MUTATION_ID_ALPHABET.length)];
  }
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}
