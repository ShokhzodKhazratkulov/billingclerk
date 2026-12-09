/**
 * Controlled, content-driven Gmail labels.
 *
 * The classifier chooses from the code-owned taxonomy, but Gmail labels are
 * created lazily only when that category actually occurs. This keeps a new
 * carrier inbox clean while preventing arbitrary model-invented labels.
 */
import "server-only";
import { gmailFetch, GmailConnectionError } from "@/lib/gmail/client";
import {
  GMAIL_CATEGORY_LABELS,
  type GmailCategory,
} from "@/lib/gmail/types";

interface Label {
  id: string;
  name: string;
}

interface LabelList {
  labels?: Label[];
}

const categoryByName = new Map(
  Object.entries(GMAIL_CATEGORY_LABELS).map(([category, name]) => [
    name,
    category as GmailCategory,
  ])
);

function managedLabels(labels: Label[]): Map<GmailCategory, string> {
  const result = new Map<GmailCategory, string>();
  for (const label of labels) {
    const category = categoryByName.get(label.name);
    if (category && label.id) result.set(category, label.id);
  }
  return result;
}

/** Return existing managed labels without pre-populating an empty mailbox. */
export async function ensureGmailCategoryLabels(
  orgId: string,
  connectionId: string
): Promise<Map<GmailCategory, string>> {
  const list = await gmailFetch<LabelList>(orgId, connectionId, "/labels");
  return managedLabels(list.labels ?? []);
}

async function ensureSelectedLabel(args: {
  orgId: string;
  connectionId: string;
  category: GmailCategory;
  labels: Map<GmailCategory, string>;
}): Promise<string> {
  const existing = args.labels.get(args.category);
  if (existing) return existing;

  const name = GMAIL_CATEGORY_LABELS[args.category];
  let createError: GmailConnectionError | null = null;
  try {
    const created = await gmailFetch<Label>(
      args.orgId,
      args.connectionId,
      "/labels",
      {
        method: "POST",
        body: JSON.stringify({
          name,
          labelListVisibility: "labelShow",
          messageListVisibility: "show",
        }),
      }
    );
    if (created.id && created.name === name) {
      args.labels.set(args.category, created.id);
      return created.id;
    }
  } catch (error) {
    // Concurrent deliveries can both observe the label missing. Gmail rejects
    // one create; relisting adopts the winner. Non-provider failures stay loud.
    if (!(error instanceof GmailConnectionError)) throw error;
    createError = error;
  }

  const refreshed = await gmailFetch<LabelList>(
    args.orgId,
    args.connectionId,
    "/labels"
  );
  const refreshedManaged = managedLabels(refreshed.labels ?? []);
  for (const [category, id] of refreshedManaged) {
    args.labels.set(category, id);
  }
  const winner = args.labels.get(args.category);
  if (winner) return winner;
  if (createError) throw createError;
  throw new Error(`Gmail label setup incomplete for ${args.category}`);
}

export async function applyGmailCategoryLabel(args: {
  orgId: string;
  connectionId: string;
  messageId: string;
  category: GmailCategory;
  labels: Map<GmailCategory, string>;
}): Promise<string> {
  const selected = await ensureSelectedLabel(args);
  const removeLabelIds = [...args.labels.values()].filter(
    (id) => id !== selected
  );
  await gmailFetch(
    args.orgId,
    args.connectionId,
    `/messages/${encodeURIComponent(args.messageId)}/modify`,
    {
      method: "POST",
      body: JSON.stringify({ addLabelIds: [selected], removeLabelIds }),
    }
  );
  return selected;
}
