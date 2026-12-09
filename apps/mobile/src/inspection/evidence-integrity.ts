/**
 * Whether a captured photo is usable as evidence.
 *
 * The outbox accepted whatever the camera handed it. A zero-byte write from a
 * storage failure, or the same frame enqueued twice because a tap registered
 * twice, both counted toward "8 of 8 captured" — the audit ledger's worst
 * observed failure in the reference journey, where every thumbnail was a
 * duplicate and the inspection still declared itself complete.
 *
 * Pure: it takes the facts the file system already reports (byte length and
 * content digest) and returns a verdict. No native imports, so it is testable
 * without a device.
 */

export type EvidenceRejection = 'unreadable' | 'empty' | 'truncated' | 'duplicate';

/** The smallest plausible JPEG a camera produces. A real capture from any iOS
 *  or Android camera is tens of kilobytes; anything under this is a header
 *  fragment from an interrupted write, not a photograph. */
export const MIN_EVIDENCE_BYTES = 1024;

export interface EvidenceFacts {
  /** Byte length of the durable copy. */
  bytes: number;
  /** Content digest of the durable copy, or null when the file could not be
   *  read back at all. */
  digest: string | null;
}

export interface ExistingEvidence {
  digest: string | null;
  /** The required capture slot this evidence fills, or null for supplemental
   *  photos. */
  angle: string | null;
}

export function evidenceRejectionMessage(rejection: EvidenceRejection): string {
  switch (rejection) {
    case 'unreadable':
      return 'That photo could not be read back from storage. Take it again.';
    case 'empty':
      return 'That photo saved as an empty file. Take it again.';
    case 'truncated':
      return 'That photo did not finish saving. Take it again.';
    case 'duplicate':
      return 'That is the same photo you already captured for this inspection. Take a new one.';
  }
}

/**
 * Classify one capture, or return null when it is usable.
 *
 * Duplicates are refused for REQUIRED evidence only — a supplemental photo the
 * driver deliberately attaches twice is their business, but a required slot
 * filled by a byte-identical copy of another slot is a slot with no evidence
 * in it.
 */
export function classifyEvidence(
  candidate: EvidenceFacts & { angle: string | null },
  existing: readonly ExistingEvidence[]
): EvidenceRejection | null {
  if (candidate.digest === null) return 'unreadable';
  if (candidate.bytes <= 0) return 'empty';
  if (candidate.bytes < MIN_EVIDENCE_BYTES) return 'truncated';
  if (candidate.angle !== null) {
    const clash = existing.some((item) => item.digest === candidate.digest);
    if (clash) return 'duplicate';
  }
  return null;
}

export class EvidenceRejectedError extends Error {
  readonly rejection: EvidenceRejection;

  constructor(rejection: EvidenceRejection) {
    super(evidenceRejectionMessage(rejection));
    this.name = 'EvidenceRejectedError';
    this.rejection = rejection;
  }
}
