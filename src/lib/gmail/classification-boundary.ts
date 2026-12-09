/**
 * Fail-closed identity and intake checks around the slow AI classifier.
 *
 * Gmail and the tenant settings database cannot share one transaction, so the
 * policy is checked once before AI and again against fresh provider labels
 * immediately before any Gmail label mutation.
 */
import "server-only";
import { GmailClassificationIntakeExcluded } from "@/lib/gmail/classification-intake";
import {
  readGmailIntakePolicy,
  readGmailMessageLabels,
} from "@/lib/gmail/intake-policy";
import { gmailMessageMatchesIntakePolicy } from "@/lib/gmail/intake-policy-shared";
import { getGmailMessageForClassification } from "@/lib/gmail/messages";

export class GmailClassificationBoundaryError extends Error {
  readonly code: string;

  constructor(code: string, cause: unknown) {
    super("Gmail classification boundary could not be verified", { cause });
    this.name = "GmailClassificationBoundaryError";
    this.code = code;
  }
}

function assertIdentity(
  actual: { id: string; threadId: string },
  expected: { id: string; threadId: string }
): void {
  if (actual.id !== expected.id || actual.threadId !== expected.threadId) {
    throw new Error("Gmail message identity changed before classification");
  }
}

export async function readClassifiableGmailMessage(args: {
  orgId: string;
  connectionId: string;
  message: { id: string; threadId: string };
}) {
  try {
    const current = await getGmailMessageForClassification(
      args.orgId,
      args.connectionId,
      args.message.id
    );
    assertIdentity(current, args.message);
    const policy = await readGmailIntakePolicy(
      args.orgId,
      args.connectionId
    );
    if (!gmailMessageMatchesIntakePolicy(current.labelIds, policy)) {
      throw new GmailClassificationIntakeExcluded();
    }
    return current;
  } catch (error) {
    if (error instanceof GmailClassificationIntakeExcluded) throw error;
    throw new GmailClassificationBoundaryError(
      "classification_intake_unverified",
      error
    );
  }
}

export async function revalidateGmailClassificationBoundary(args: {
  orgId: string;
  connectionId: string;
  message: { id: string; threadId: string };
}): Promise<void> {
  try {
    const labelIds = await readGmailMessageLabels(
      args.orgId,
      args.connectionId,
      args.message
    );
    const policy = await readGmailIntakePolicy(
      args.orgId,
      args.connectionId
    );
    if (!gmailMessageMatchesIntakePolicy(labelIds, policy)) {
      throw new GmailClassificationIntakeExcluded();
    }
  } catch (error) {
    if (error instanceof GmailClassificationIntakeExcluded) throw error;
    throw new GmailClassificationBoundaryError(
      "classification_intake_revalidation_failed",
      error
    );
  }
}
