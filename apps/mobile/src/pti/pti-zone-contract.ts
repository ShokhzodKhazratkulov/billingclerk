/**
 * The WALK, as a pure model.
 *
 * `pti-walk-screen.tsx` is a renderer over this file and nothing else: which
 * zones exist and in what order, what a row says, what the one primary button
 * says, what the close screen's verdict and attestation read, and how a
 * "still present" prior defect lands in today's answers. All of it decides
 * correctness, none of it needs a renderer to test — same reason
 * `pti-domain.ts` exists (there is no React in the mobile test environment).
 *
 * TWO template generations flow through here for one release (C-65): v2
 * carries `walkOrder` + `help`, v1 carries neither and its 10 sections are the
 * zones in template order. Neither shape may render differently *badly*: an
 * offline phone holding a v1 draft still walks this screen.
 */

import {
  answerKey,
  confirmSectionClear,
  defaultPtiSeverity,
  type DefectSummary,
  type PtiAnswer,
  type PtiAnswers,
  type PtiItemConditional,
  type PtiPriorDisposition,
  type PtiPriorDispositionEntry,
  type PtiPriorReviewRecord,
  type PtiPriorReviewWirePayload,
  type PtiSeverity,
  type PtiTemplate,
  type PtiTemplateItem,
  type PtiTemplateSection,
  type PtiZoneTiming,
} from './pti-domain';

export interface PtiZone {
  key: string;
  label: string;
  /** 1-based position in the walk — what "Zone 2 of 5" counts. */
  position: number;
  section: PtiTemplateSection;
  items: PtiTemplateItem[];
  /** Set when every item in the zone shares one condition, so the WHOLE zone
   *  can be declared not applicable in one tap. A zone whose items disagree
   *  (or carry none) is never skippable. */
  conditional: PtiItemConditional | null;
}

/**
 * Zones in the order the driver physically walks them.
 *
 * `walkOrder` decides ONLY when every section carries one — a template where
 * some sections have it and some do not is a v1/v2 mix we have no ordering
 * story for, and quietly sorting the annotated ones to the front would move a
 * driver around the rig in an order nobody designed. Template order is the
 * honest fallback. Sort is stable on `walkOrder` ties.
 */
export function buildPtiZones(template: PtiTemplate): PtiZone[] {
  const sections = [...template.sections];
  const ordered = sections.every(
    (section) => typeof section.walkOrder === 'number'
  )
    ? sections
        .map((section, index) => ({ section, index }))
        .sort(
          (left, right) =>
            (left.section.walkOrder ?? 0) - (right.section.walkOrder ?? 0) ||
            left.index - right.index
        )
        .map((entry) => entry.section)
    : sections;

  return ordered.map((section, index) => ({
    key: section.key,
    label: section.label,
    position: index + 1,
    section,
    items: section.items,
    conditional: zoneConditional(section),
  }));
}

function zoneConditional(section: PtiTemplateSection): PtiItemConditional | null {
  if (section.items.length === 0) return null;
  const first = section.items[0].conditional;
  if (!first) return null;
  return section.items.every((item) => item.conditional === first) ? first : null;
}

/** The one secondary control a conditional zone offers, in the driver's words. */
export function zoneSkipLabel(conditional: PtiItemConditional): string {
  switch (conditional) {
    case 'loaded':
      return 'Not applicable — bobtail / empty';
    case 'trailer':
      return 'Not applicable — no trailer';
    case 'screwDeck':
      return 'Not applicable — no screw decks';
  }
}

export function severityWord(severity: PtiSeverity): string {
  switch (severity) {
    case 'Minor':
      return 'Minor';
    case 'NeedsRepair':
      return 'Needs repair';
    case 'OutOfService':
      return 'Out of service';
  }
}

export type PtiRowTone = 'neutral' | 'danger';

export interface PtiRowState {
  tone: PtiRowTone;
  /** The trailing status word, or null while the row is untouched. */
  statusWord: string | null;
  hasDefect: boolean;
}

/**
 * What ONE walk row says. There is no Pass control on the row (spec §2): an
 * untouched row is silent, "All clear" makes it a quiet "Clear", and only a
 * defect earns colour.
 */
export function ptiRowState(
  answer: PtiAnswer | undefined
): PtiRowState {
  if (!answer) return { tone: 'neutral', statusWord: null, hasDefect: false };
  if (answer.result === 'Fail') {
    const severity = answer.severity ?? 'NeedsRepair';
    return {
      tone: 'danger',
      statusWord: `Defect · ${severityWord(severity)}`,
      hasDefect: true,
    };
  }
  return {
    tone: 'neutral',
    statusWord: answer.result === 'NA' ? 'Not applicable' : 'Clear',
    hasDefect: false,
  };
}

export interface PtiZoneState {
  answered: number;
  total: number;
  defectCount: number;
  outOfServiceCount: number;
  /** Every item has an answer — the zone can be left without expanding it. */
  complete: boolean;
  notApplicable: boolean;
}

export function ptiZoneState(zone: PtiZone, answers: PtiAnswers): PtiZoneState {
  let answered = 0;
  let defectCount = 0;
  let outOfServiceCount = 0;
  let notApplicable = zone.items.length > 0;
  for (const item of zone.items) {
    const answer = answers[answerKey(zone.key, item.key)];
    if (!answer) {
      notApplicable = false;
      continue;
    }
    answered += 1;
    if (answer.result !== 'NA') notApplicable = false;
    if (answer.result === 'Fail') {
      defectCount += 1;
      if ((answer.severity ?? defaultPtiSeverity(item)) === 'OutOfService') {
        outOfServiceCount += 1;
      }
    }
  }
  return {
    answered,
    total: zone.items.length,
    defectCount,
    outOfServiceCount,
    complete: zone.items.length > 0 && answered === zone.items.length,
    notApplicable,
  };
}

/**
 * The ONE primary, and what it says.
 *
 * A zone with no defects: "All clear — next zone" — the affirmative record
 * (principle 2), which expands to Pass over every untouched row. Once the
 * driver has logged a defect the button is no longer a claim about the zone,
 * so it stops making one.
 */
export function walkPrimaryLabel(input: {
  isLastZone: boolean;
  defectCount: number;
  /** The whole zone was declared not applicable — "All clear" would be a
   *  claim about equipment the driver just said is not there. */
  notApplicable?: boolean;
}): string {
  if (input.isLastZone) return 'Review & sign';
  if (input.notApplicable) return 'Continue';
  if (input.defectCount > 0) {
    const noun = input.defectCount === 1 ? 'defect' : 'defects';
    return `Continue · ${input.defectCount} ${noun}`;
  }
  return 'All clear — next zone';
}

export function zoneStepperLabel(zone: PtiZone, zoneCount: number): string {
  return `Zone ${zone.position} of ${zoneCount} · ${zone.label}`;
}

export function zoneStepperAccessibilityLabel(
  zone: PtiZone,
  zoneCount: number
): string {
  return `Zone ${zone.position} of ${zoneCount}, ${zone.label}`;
}

/** "All clear": every untouched row in THIS zone becomes Pass, and nothing
 *  the driver already decided is overwritten (`confirmSectionClear`). */
export function clearZoneAnswers(zone: PtiZone, answers: PtiAnswers): PtiAnswers {
  return confirmSectionClear(zone.section, answers);
}

/** The whole zone is not applicable — bobtail, empty, no screw decks. Every
 *  row becomes N/A, INCLUDING rows the driver already answered: the condition
 *  is a fact about the rig, not about one item. */
export function notApplicableZoneAnswers(
  zone: PtiZone,
  answers: PtiAnswers
): PtiAnswers {
  const next = { ...answers };
  for (const item of zone.items) {
    next[answerKey(zone.key, item.key)] = {
      result: 'NA',
      note: null,
      severity: null,
    };
  }
  return next;
}

// ---------------------------------------------------------------------------
// Close screen
// ---------------------------------------------------------------------------

/** "No defects found" / "2 defects · 1 out of service". */
export function verdictHeadline(summary: DefectSummary): string {
  if (!summary.hasDefects) return 'No defects found';
  const noun = summary.total === 1 ? 'defect' : 'defects';
  return summary.outOfService > 0
    ? `${summary.total} ${noun} · ${summary.outOfService} out of service`
    : `${summary.total} ${noun}`;
}

/**
 * DERIVED from severity, never chosen (spec §2 screen 3 / C-2): the driver
 * declared the severity, the server re-derives the same thing, and no extra
 * Safe/Unsafe control exists to disagree with either.
 */
export function verdictSafetyLine(safe: boolean): string {
  return safe
    ? 'Safe to operate'
    : 'Not safe to operate — will be placed out of service';
}

/**
 * The rig, as a CERTIFICATION names it.
 *
 * `equipmentOption.label` is a routing label — `pti-equipment.ts` builds it as
 * "Truck 101 + Trailer 7 · assigned trip" / "· your rig" — and the qualifier
 * has no business inside a legal sentence ("I inspected Truck 101 + Trailer 7 ·
 * assigned trip on Sep 9"). The units are the equipment; the clause after them
 * is dispatch bookkeeping.
 */
export function attestationEquipmentLabel(label: string): string {
  const [units] = label.split(' · ');
  return units.trim().length > 0 ? units.trim() : label;
}

/**
 * The read-then-agree attestation. The 396.13 sentence appears ONLY when a
 * prior review actually happened — claiming a driver reviewed a report the
 * app never showed them would be a false certification.
 */
export function attestationParagraph(input: {
  equipmentLabel: string;
  dateLabel: string;
  defectCount: number;
  safe: boolean;
  priorReviewed: boolean;
}): string {
  const finding =
    input.defectCount === 0
      ? 'found no defects'
      : `reported the ${input.defectCount} defect${input.defectCount === 1 ? '' : 's'} listed`;
  const reviewed = input.priorReviewed
    ? ' I reviewed the last inspection report on this equipment.'
    : '';
  const condition = input.safe
    ? ' I am satisfied it is in safe operating condition.'
    : ' It is NOT safe to operate and I am placing it out of service.';
  const citations = input.priorReviewed
    ? '49 CFR 392.7 · 396.11 · 396.13'
    : '49 CFR 392.7 · 396.11';
  return `I inspected ${input.equipmentLabel} on ${input.dateLabel} and ${finding}.${reviewed}${condition} ${citations}`;
}

// ---------------------------------------------------------------------------
// Prior report gate
// ---------------------------------------------------------------------------

/**
 * The shape the gate reads, structurally — a type-only mirror of
 * `ptiPriorDefectSchema` so this module stays free of the zod import.
 *
 * There is deliberately no client-side 396.13(c) trailer filter here: the
 * server already applies it (see `ptiLastInspectionSchema`'s own comment,
 * "already filtered per 49 CFR 396.13(c) server-side"), it is the only side
 * that holds the prior inspection's `trailerId`, and a second half-informed
 * filter on this side could only ever hide a defect the driver must see.
 */
export interface PtiPriorDefectLike {
  id: string;
  sectionKey: string;
  itemKey: string;
  label: string;
  severity: PtiSeverity;
  status: 'Open' | 'Repaired' | 'DeferredSafe';
  note: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  /**
   * Whether this defect's item still exists on TODAY's template. Server-sent
   * (`MobilePtiPriorDefect.onTodaysChecklist`) once that field lands; ABSENT
   * from a server that predates it, which is why `priorDefectOnTodaysChecklist`
   * falls back to looking the key up in the template the phone already holds.
   */
  onTodaysChecklist?: boolean;
}

/**
 * Can the driver still say "still present" about this defect?
 *
 * Only if today's checklist has the row it would land on. v1→v2 merged rows —
 * a v1 "no_leaks" has no v2 home — so a `StillPresent` on a retired key is a
 * disposition the submission can never satisfy, and the server refuses the
 * WHOLE inspection for it (`invalid_prior_review`, F2). The gate renders those
 * read-only instead: the driver still SEES the defect and the carrier's
 * certification, they just cannot make a promise today's answers cannot keep.
 *
 * The server's own answer wins when it sends one; the template lookup is the
 * fallback, not a second opinion.
 */
export function priorDefectOnTodaysChecklist(
  defect: PtiPriorDefectLike,
  template: PtiTemplate
): boolean {
  if (typeof defect.onTodaysChecklist === 'boolean') return defect.onTodaysChecklist;
  return templateAnswerKeys(template).has(
    answerKey(defect.sectionKey, defect.itemKey)
  );
}

function templateAnswerKeys(template: PtiTemplate): Set<string> {
  return new Set(
    template.sections.flatMap((section) =>
      section.items.map((item) => answerKey(section.key, item.key))
    )
  );
}

/**
 * The CARRIER's certification state, in the driver's words. C-18: the
 * deciding fact is on screen — a driver cannot judge "still present?" without
 * knowing whether anyone repaired it.
 */
export function certificationLine(defect: PtiPriorDefectLike): string {
  if (defect.status === 'Repaired') {
    return defect.resolutionNote
      ? `Repaired · ${defect.resolutionNote}`
      : 'Repaired by the carrier';
  }
  if (defect.status === 'DeferredSafe') {
    return 'Repair not necessary — certified safe to operate';
  }
  return 'Not yet certified by the shop';
}

/**
 * "Still present" pre-fills today's matching item with a Fail carrying the
 * prior severity and a carried-forward note the driver may edit.
 *
 * A defect whose item is not in TODAY's template is dropped, not guessed at:
 * v1→v2 merged rows, so a v1 defect key ("no_leaks") has no v2 home, and
 * inventing one would put a Fail on an item the driver never looked at.
 * `Confirmed` writes nothing — a driver never clears a defect (only the
 * carrier certifies, 396.11(a)(3)), they merely stop carrying it.
 */
export function carryForwardAnswers(input: {
  template: PtiTemplate;
  defects: PtiPriorDefectLike[];
  /** Only the id and the choice are read here — the entry's `sectionKey` /
   *  `itemKey` exist for the submit-time re-derivation (F3), and the defect
   *  row itself is the address this function uses. */
  dispositions: readonly { defectId: string; disposition: PtiPriorDisposition }[];
  answers: PtiAnswers;
}): PtiAnswers {
  const carried = new Set(
    input.dispositions
      .filter((entry) => entry.disposition === 'StillPresent')
      .map((entry) => entry.defectId)
  );
  const templateKeys = templateAnswerKeys(input.template);
  const next = { ...input.answers };
  for (const defect of input.defects) {
    if (!carried.has(defect.id)) continue;
    const key = answerKey(defect.sectionKey, defect.itemKey);
    if (!templateKeys.has(key)) continue;
    next[key] = {
      result: 'Fail',
      severity: defect.severity,
      note: `Carried forward: ${defect.note ?? defect.label}`,
    };
  }
  return next;
}

/**
 * THE SUBMISSION'S disposition list, re-derived from today's answers (F3).
 *
 * The gate runs first and the walk runs after it, so the driver's answer to
 * "still present?" is a claim about a row they had not yet looked at. Nothing
 * stopped them from then clearing that row — or from "All clear" filling it —
 * and the server refuses the WHOLE signed submission when a `StillPresent`
 * names an item that is not Fail today (`invalid_prior_review`). That refusal
 * is not retryable: it lands the inspection in `blocked` on the first attempt,
 * which is a signed DVIR the server will never hold.
 *
 * So the wire value is never the stored choice. It is what today's answers
 * actually say: `StillPresent` iff the item is a Fail right now, `Confirmed`
 * otherwise. That can never contradict the items in the same request, and it
 * is also the more truthful record — the walk is where the driver actually
 * looked at the equipment.
 *
 * An entry with no `itemKey` (written before this fix shipped) is forced to
 * `Confirmed`: it is the one disposition that cannot be refused, and guessing
 * would be the defect again.
 */
export function resolvePriorReviewForSubmission(
  priorReview: PtiPriorReviewRecord,
  answers: PtiAnswers
): PtiPriorReviewWirePayload {
  return {
    inspectionId: priorReview.inspectionId,
    dispositions: priorReview.dispositions.map((entry) => ({
      defectId: entry.defectId,
      disposition: stillPresentToday(entry, answers) ? 'StillPresent' : 'Confirmed',
    })),
  };
}

function stillPresentToday(
  entry: PtiPriorDispositionEntry,
  answers: PtiAnswers
): boolean {
  if (!entry.sectionKey || !entry.itemKey) return false;
  return answers[answerKey(entry.sectionKey, entry.itemKey)]?.result === 'Fail';
}

/**
 * The zone rows a submission may carry (F4).
 *
 * A zone the driver entered and never left has `clearedAt: null` — the natural
 * shape of "still standing there" — and the server's schema requires both
 * stamps. One null 400s the whole submission, so a half-open row is dropped
 * rather than sent: an unfinished measurement is not worth a refused DVIR, and
 * the zone the driver never left is exactly the one the telemetry has nothing
 * to say about.
 */
export function submittableZoneTimings(
  timings: readonly PtiZoneTiming[]
): PtiZoneTiming[] {
  return timings.filter((timing) => timing.clearedAt !== null);
}

// ---------------------------------------------------------------------------
// Zone telemetry
// ---------------------------------------------------------------------------

/** Records entry into a zone. Re-entering a zone the driver already left
 *  keeps the ORIGINAL `enteredAt` and reopens it — a second visit is part of
 *  the same walk, and resetting the clock would erase the time spent. */
export function recordZoneEntered(
  timings: readonly PtiZoneTiming[],
  zoneKey: string,
  at: string
): PtiZoneTiming[] {
  const existing = timings.find((timing) => timing.zoneKey === zoneKey);
  if (existing) {
    return timings.map((timing) =>
      timing.zoneKey === zoneKey ? { ...timing, clearedAt: null } : timing
    );
  }
  return [...timings, { zoneKey, enteredAt: at, clearedAt: null }];
}

/** Records that the driver left a zone by its primary. A zone never entered
 *  (a jump backwards, a resumed draft) is recorded with both stamps so the
 *  row is never half-written. */
export function recordZoneCleared(
  timings: readonly PtiZoneTiming[],
  zoneKey: string,
  at: string
): PtiZoneTiming[] {
  if (!timings.some((timing) => timing.zoneKey === zoneKey)) {
    return [...timings, { zoneKey, enteredAt: at, clearedAt: at }];
  }
  return timings.map((timing) =>
    timing.zoneKey === zoneKey ? { ...timing, clearedAt: at } : timing
  );
}

/** "19 checks · about 2 min" — the Today card's honest estimate. The minute
 *  figure is the FMCSA burden estimate for a DVIR, not a promise. */
export function ptiCheckCountLabel(template: PtiTemplate): string {
  const count = template.sections.reduce(
    (sum, section) => sum + section.items.length,
    0
  );
  return `${count} check${count === 1 ? '' : 's'} · about 2 min`;
}
