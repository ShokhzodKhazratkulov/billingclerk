/**
 * The review step's presentation decisions, pulled out of the `.tsx` so they
 * stay directly testable — `apps/mobile` runs vitest in a `node` environment
 * with no React renderer, so a rule left inline in
 * `inspection-step-content.tsx` is untestable by construction (the same
 * reason `condition-diagram-contract.ts` exists beside its screen).
 *
 * Two surfaces, both from the S4 de-slop of the review step:
 *
 *  - the ONE flat status line that replaced the lavender "Evidence before
 *    signature" banner-card: a dot + one sentence, amber only while
 *    something genuinely blocks the signature — never as decoration.
 *  - the photo tile's quiet/attention split: "saved locally" is the honest
 *    DEFAULT (every required photo starts and often ends this way) and must
 *    not shout in amber caps on every tile; only a failed or in-flight
 *    upload earns a colored mark.
 */
import {
  conditionsForbidCleanClaim,
  PHOTO_ANGLES,
} from '@billingclerk/shared/inspection-shared';
import { conditionChipList } from './options';
import type { QueueStatus, SignatureRole } from './store-types';

export type ReviewLineTone = 'neutral' | 'attention';

/** The eight required angles, read off the shared checklist rather than
 *  written as `8` — the same reasoning `stop-workspace-contract.ts`'s
 *  `REQUIRED_PHOTO_COUNT` uses. */
export const REQUIRED_PHOTO_COUNT = PHOTO_ANGLES.length;

const REQUIRED_ANGLES: ReadonlySet<string> = new Set(PHOTO_ANGLES);

export interface ReviewSummaryInput {
  /** Required slots actually COVERED — see `requiredPhotoCoverage`. Never a
   *  raw `evidence.length`: a re-pick into an already-covered angle leaves
   *  the superseded original in the array (M-26). */
  photoCount: number;
  photoTotal: number;
  markCount: number;
  syncedCount: number;
  /** Non-null when something blocks the signature — the same string
   *  `preSignWarning` (capture-flow) returns. */
  signWarning: string | null;
}

export interface ReviewSummaryLine {
  tone: ReviewLineTone;
  text: string;
}

/**
 * The one line that replaced the "Evidence before signature" card's title
 * and stat row. `signWarning` is the ONLY thing that turns the dot amber —
 * the counts themselves are informational, not a verdict.
 */
export function reviewSummaryLine(input: ReviewSummaryInput): ReviewSummaryLine {
  return {
    tone: input.signWarning ? 'attention' : 'neutral',
    text: `${input.photoCount} of ${input.photoTotal} photos · ${input.markCount} condition mark${
      input.markCount === 1 ? '' : 's'
    } · ${input.syncedCount} synced`,
  };
}

/**
 * How many of the eight REQUIRED angles this session actually covers —
 * deduped by angle, so a re-pick that left a superseded original in
 * `evidence` (M-26) is not double-counted. Close-ups and other angle-less
 * extras never count toward this tally; they were never part of the eight.
 */
export function requiredPhotoCoverage(
  evidence: readonly { angle: string | null }[]
): number {
  const covered = new Set(
    evidence
      .map((item) => item.angle)
      .filter((angle): angle is string => angle !== null && REQUIRED_ANGLES.has(angle))
  );
  return covered.size;
}

/**
 * Whether an evidence item is a superseded original — an earlier photo for a
 * required angle that a later re-pick into the SAME angle left behind
 * (M-26). `evidence` is append-only, so the LAST item for a given angle is
 * the current one; every earlier item sharing that angle is superseded.
 * Angle-less photos (close-ups, extras) are never superseded by this rule —
 * two shots of the same scratch are two different marks, not a retake.
 */
export function isSupersededEvidence(
  evidence: readonly { id: string; angle: string | null }[],
  item: { id: string; angle: string | null }
): boolean {
  if (!item.angle) return false;
  const sameAngle = evidence.filter((entry) => entry.angle === item.angle);
  if (sameAngle.length <= 1) return false;
  return sameAngle[sameAngle.length - 1]?.id !== item.id;
}

/**
 * The vehicle's condition CLAIM — three states, not two. Silence ("0 marks")
 * is not the same claim as "no damage found": a vehicle nobody looked at and
 * a genuinely clean vehicle used to print the identical clean sentence, and
 * this is the distinction that keeps them apart (carried forward from the
 * pre-S4 review card, which called this out as "THREE honest states").
 */
export type ReviewConditionClaim =
  | 'unstated'
  | 'clean'
  | 'marked'
  /**
   * D2-7. A visibility chip (Dark / Rain / Snow / Dirty vehicle) stands with
   * no marks and no clean claim. This is a STATEMENT about the vehicle — the
   * S2 attestation-visibility ruling (RELEASE_SOURCE_PIN_LOG, 2026-08-16) —
   * and `canFinish` has honoured it since. The review step did not: it read
   * `markCount === 0 && !noDamageAt` as silence and printed "Confirm this
   * vehicle's condition." over a driver who had already been honest, beside
   * a primary that let them through anyway. Two lies in one screen.
   */
  | 'limited';

export function reviewConditionClaim(
  markCount: number,
  noDamageAt: string | null,
  /** This phase's ticked capture-step chips. REQUIRED, not optional: an
   *  optional argument would let a caller keep the pre-S2 behaviour by simply
   *  not passing it, which is exactly how the defect above survived. */
  conditions: readonly string[]
): ReviewConditionClaim {
  if (markCount > 0) return 'marked';
  if (noDamageAt) return 'clean';
  // The SAME predicate `canFinish`, `transport.ts` and `conditionExitSatisfied`
  // read. A second spelling of "a chip was ticked" here is the drift the
  // shared helper exists to prevent (C-17).
  return conditionsForbidCleanClaim(conditions) ? 'limited' : 'unstated';
}

/**
 * The second, optional line under the flat summary. `null` for `'marked'` —
 * the condition-marks list right below already says what was found, so a
 * third restatement here would be noise, not a signal.
 */
export function reviewConditionClaimLine(
  claim: ReviewConditionClaim,
  conditions: readonly string[] = []
): ReviewSummaryLine | null {
  switch (claim) {
    case 'unstated':
      // The one genuine attention state: nothing has been asserted about
      // this vehicle's condition yet, and Continue to sign is still ahead.
      return { tone: 'attention', text: "Confirm this vehicle's condition." };
    case 'clean':
      return { tone: 'neutral', text: 'You reported no damage on this vehicle.' };
    case 'limited':
      // Neutral, and it names the chip the driver actually tapped — through
      // `conditionChipList`, the same authority the diagram screen's refusal
      // uses, so the two surfaces can never call it by different names.
      return {
        tone: 'neutral',
        text: `Reporting no damage — you marked ${conditionChipList(
          conditions
        )}. A vehicle inspected that way cannot be reported clean.`,
      };
    case 'marked':
      return null;
  }
}

/** The photo grid tile: quiet by default, attention only while genuinely
 *  exceptional. `queued` (saved on this iPhone, not yet uploaded) and `done`
 *  (synced) are both ordinary outcomes of the SAME durable-first design —
 *  neither is a warning. */
export type EvidenceTileEmphasis = 'quiet' | 'attention';

export interface EvidenceTilePresentation {
  emphasis: EvidenceTileEmphasis;
  label: string;
}

export function evidenceTilePresentation(status: QueueStatus): EvidenceTilePresentation {
  switch (status) {
    case 'failed':
    case 'blocked':
      return { emphasis: 'attention', label: 'Upload failed' };
    case 'syncing':
      return { emphasis: 'attention', label: 'Uploading' };
    case 'done':
      return { emphasis: 'quiet', label: 'Synced' };
    case 'queued':
      return { emphasis: 'quiet', label: 'Saved locally' };
    default:
      return { emphasis: 'quiet', label: 'Saved locally' };
  }
}

/**
 * The evidence GRID's presentation for one tile — `evidenceTilePresentation`
 * plus the one fact it cannot see on its own: whether this item has been
 * superseded by a later re-pick into the same angle (M-26). A superseded
 * original stays in the list (this is still legal evidence of what the
 * driver captured) but reads "Replaced", quietly, rather than "Synced" or
 * "Saved locally" — which would claim it is still the evidence of record for
 * that angle.
 */
export function evidenceTilePresentationFor(
  item: { id: string; angle: string | null; status: QueueStatus },
  evidence: readonly { id: string; angle: string | null }[]
): EvidenceTilePresentation {
  // A superseded original that FAILED or is BLOCKED keeps its attention mark:
  // "Replaced" is a quieter outcome than the one that actually needs the
  // driver, and the tile that owns the failure must still show it.
  if (
    isSupersededEvidence(evidence, item) &&
    item.status !== 'failed' &&
    item.status !== 'blocked'
  ) {
    return { emphasis: 'quiet', label: 'Replaced' };
  }
  return evidenceTilePresentation(item.status);
}

// ───────────────────────────────────────────────────────────────────────────
// D2 (slop-fix wave, 2026-09-08): the wizard's tone, remedy-label and
// step-readiness decisions, moved here for the same reason everything above
// is here — this package runs vitest in `node` with no renderer, so a rule
// left in the `.tsx` is untestable by construction.
// ───────────────────────────────────────────────────────────────────────────

/** The sync banner's five states. Owned here rather than in the `.tsx` so the
 *  tone map below is the single authority both the banner and its test read. */
export type SyncBannerStatus =
  | 'offline'
  | 'queued'
  | 'syncing'
  | 'synced'
  | 'failed';

/** `containerFor`'s tone vocabulary, narrowed to the four this banner uses.
 *  Spelled as a string union rather than imported from `@/design/containers`
 *  so this module keeps its zero-component-import shape. */
export type SyncBannerTone = 'neutral' | 'info' | 'success' | 'danger';

export interface SyncBannerPresentation {
  tone: SyncBannerTone;
  icon:
    | 'exclamationmark.icloud.fill'
    | 'wifi.slash'
    | 'iphone.and.arrow.forward'
    | 'checkmark.icloud.fill'
    | 'arrow.triangle.2.circlepath';
  title: string;
  /** The line under the title when the screen has no message of its own. */
  detail: string;
}

/**
 * D2-1. The banner used to paint `queued`/`offline` amber and `failed` red
 * with the title "Sync needs attention" — over a body that read "Signed and
 * saved." Two crimes in one object: the ordinary durable-first state was
 * drawn as an exception (contradicting this module's own ruling that queued
 * is the QUIET default), and a danger title sat over success copy.
 *
 * So: queued/offline are NEUTRAL — nothing is wrong, the evidence is on the
 * phone exactly as designed — and danger is reserved for a send that
 * actually failed, with a title scoped to the SEND ("Evidence not sent yet")
 * rather than a vague summons. Green stays on `synced` alone, which is the
 * terminal-good state the spec rations it to.
 */
export function syncBannerPresentation(
  status: SyncBannerStatus,
  input: { pending: number; synced: number; deviceName: string }
): SyncBannerPresentation {
  switch (status) {
    case 'failed':
      return {
        tone: 'danger',
        icon: 'exclamationmark.icloud.fill',
        title: 'Evidence not sent yet',
        detail: `Saved on this ${input.deviceName}. Retry when you have signal.`,
      };
    case 'offline':
      return {
        tone: 'neutral',
        icon: 'wifi.slash',
        title: `${input.pending} saved on this ${input.deviceName}`,
        detail: 'No signal. Evidence sends itself when you are back online.',
      };
    case 'queued':
      return {
        tone: 'neutral',
        icon: 'iphone.and.arrow.forward',
        title: `${input.pending} saved on this ${input.deviceName}`,
        detail: 'Saved safely on this device. Sync whenever signal is available.',
      };
    case 'syncing':
      return {
        tone: 'info',
        icon: 'arrow.triangle.2.circlepath',
        title: `Syncing ${input.pending} ${input.pending === 1 ? 'item' : 'items'}`,
        detail: 'Sending evidence to the office.',
      };
    case 'synced':
      return {
        tone: 'success',
        icon: 'checkmark.icloud.fill',
        title: `${input.synced} items synced`,
        detail: 'The office has this evidence.',
      };
  }
}

/** The statuses that still owe the office something, so still offer a
 *  remedy. `blocked` is a `QueueStatus` the banner folds into `failed`; it is
 *  accepted here so the label rule covers the whole failure family. */
export type SyncActionStatus = 'queued' | 'offline' | 'failed' | 'blocked';

/**
 * D2-2. "Retry evidence sync" was hardcoded on the accessibility label for
 * `['failed','offline','queued']` alike, so a driver who had never attempted
 * a send was told to RETRY one. The word is derived from the status now:
 * nothing has been retried until something has failed.
 */
export function syncButtonLabel(status: SyncActionStatus): string {
  return status === 'failed' || status === 'blocked'
    ? 'Retry evidence sync'
    : 'Send evidence now';
}

/** Whether the banner offers the remedy control at all. `syncing` and
 *  `synced` owe nothing, so they show no button. */
export function syncActionOffered(status: SyncBannerStatus): boolean {
  return status === 'failed' || status === 'offline' || status === 'queued';
}

/** The banner's status narrowed to the action family, for the label. */
export function syncActionStatus(status: SyncBannerStatus): SyncActionStatus {
  return status === 'failed' ? 'failed' : status === 'offline' ? 'offline' : 'queued';
}

// ───────────────────────────────────────────────────────────────────────────
// D2-7: the wizard primary's state, per step.
//
// Every step drew its primary at full strength regardless of whether the step
// was satisfied — "Continue to review" at 0 of 8 photos, "Continue to sign"
// under a live blocker, "Finish delivery" over an empty name and an empty
// signature pad. The button was decoration; the refusal arrived afterwards as
// a thrown message, or (worse) not at all.
//
// The stop-workspace pattern instead: `disabled`, with the blocking reason in
// one muted line beneath. The predicates live here because the footer is a
// `.tsx` and this package has no renderer.
//
// The S2 ruling is preserved exactly: the review step is satisfied by a mark,
// OR a no-damage attestation, OR a ticked visibility chip. `conditionStated`
// is `canFinish`'s own three-way test, passed in rather than re-derived, so
// this cannot drift away from the predicate that gates the signature.
// ───────────────────────────────────────────────────────────────────────────

export interface StepReadinessInput {
  /** All eight required angles covered — `canProceedToSign(capture)`. */
  requiredPhotosCovered: boolean;
  /** Required slots COVERED (`requiredPhotoCoverage`), for the reason line. */
  photoCount: number;
  photoTotal: number;
  /** `damageCount > 0 || attested || conditionsRecorded` — the S2 three-way. */
  conditionStated: boolean;
  /** A non-blank signer name is on the session or in the field. */
  signerNameEntered: boolean;
  /**
   * WHICH signatures this phase still owes — empty once every role
   * `requiredSignatureRoles` names has ink on its pad or is already staged on
   * disk. Widened from a single `signaturesCaptured` boolean so the footer can
   * name the missing signer instead of the generic "the signer's signature",
   * which said nothing when Pickup owes two (a refusal a driver cannot see how
   * to satisfy is defect class C-26).
   */
  missingSignatureRoles: readonly SignatureRole[];
}

const SIGNATURE_ROLE_LABEL: Record<SignatureRole, string> = {
  consignor: 'consignor',
  driver: 'driver',
  consignee: 'consignee',
};

/**
 * "Capture the consignor's signature." / "Capture the driver's signature."
 * for one missing role, "Capture the consignor's and driver's signatures."
 * for Pickup's two. Never the old "Capture the signer's signature." — that
 * sentence was silent about WHICH of two people it meant.
 */
export function missingSignatureMessage(roles: readonly SignatureRole[]): string {
  const names = roles.map((role) => SIGNATURE_ROLE_LABEL[role]);
  if (names.length === 0) return '';
  if (names.length === 1) return `Capture the ${names[0]}'s signature.`;
  const possessives = names.map((name) => `${name}'s`);
  const last = possessives[possessives.length - 1];
  const head = possessives.slice(0, -1).join(', ');
  return `Capture the ${head} and ${last} signatures.`;
}

export interface StepReadiness {
  ready: boolean;
  /** Why the primary is disabled, in the driver's words, or null. */
  reason: string | null;
}

export function stepReadiness(
  step: 'photos' | 'review' | 'sign',
  input: StepReadinessInput
): StepReadiness {
  if (step === 'photos') {
    if (input.requiredPhotosCovered) return { ready: true, reason: null };
    const remaining = Math.max(0, input.photoTotal - input.photoCount);
    return {
      ready: false,
      reason: `${remaining} more required photo${
        remaining === 1 ? '' : 's'
      } before you can continue.`,
    };
  }
  if (step === 'review') {
    if (input.conditionStated) return { ready: true, reason: null };
    return {
      ready: false,
      // Names all three satisfiers the S2 rule accepts. A refusal a driver
      // cannot see how to satisfy is defect class C-26.
      reason:
        'Mark what you found, report no damage, or note a visibility limitation.',
    };
  }
  if (!input.signerNameEntered && input.missingSignatureRoles.length > 0) {
    return {
      ready: false,
      reason: "Enter the signer's full name and capture their signature.",
    };
  }
  if (!input.signerNameEntered) {
    return { ready: false, reason: "Enter the signer's full name." };
  }
  if (input.missingSignatureRoles.length > 0) {
    return { ready: false, reason: missingSignatureMessage(input.missingSignatureRoles) };
  }
  return { ready: true, reason: null };
}

/**
 * D2-1. The stored-signature block's one line: "Signed 10:58".
 *
 * A time, not a green reassurance chip — the legal artifact is the signature
 * IMAGE, which the block now renders; this only says when it was taken. Falls
 * back to the bare word rather than printing "Invalid Date": a signature with
 * an unreadable timestamp is still a signature.
 */
export function signedAtLabel(signedAt: string | null | undefined): string {
  if (!signedAt) return 'Signed';
  const at = new Date(signedAt);
  if (Number.isNaN(at.getTime())) return 'Signed';
  return `Signed ${at.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}
