/**
 * What `inbox-screen.tsx`'s conversation row DECIDES (B2-1). Zero server
 * imports, zero RN imports — same shape as the other screen contracts in this
 * directory.
 *
 * Root cause this fixes: the row's preview line always printed the message's
 * raw `authorName`, even when the viewer wrote it themselves ("Marcus Reed:
 * …" instead of "You: …") — and the row's accessibility label never carried
 * who-said-what at all, only the counterparty's name, so a VoiceOver user
 * got strictly less information than a sighted one reading the preview line.
 */
import type { OperationsConversation, OperationsMessage } from '@/domain/types';

/** The last message in a conversation, or null for an empty thread. */
export function inboxRowLatestMessage(
  conversation: Pick<OperationsConversation, 'messages'>
): OperationsMessage | null {
  return conversation.messages.at(-1) ?? null;
}

/**
 * The row's preview text: the sender attributed as "You" when the viewer
 * wrote it, otherwise the sender's real name — never the raw author name for
 * the viewer's own message.
 */
export function inboxRowPreview({
  latest,
  viewerId,
}: {
  latest: OperationsMessage | null;
  viewerId: string;
}): string {
  if (!latest) return 'No messages';
  const who = latest.authorUserId === viewerId ? 'You' : latest.authorName;
  return `${who}: ${latest.body}`;
}

/**
 * The row's accessibility label. It used to be just "Open conversation with
 * {driverName}[, Waiting on your reply]" — identical to the visible title,
 * carrying none of the preview line's who-said-what a sighted reader gets for
 * free. It now announces the same preview text the row renders.
 */
export function inboxRowAccessibilityLabel({
  conversation,
  needsReply,
  viewerId,
}: {
  conversation: Pick<OperationsConversation, 'driverName' | 'messages'>;
  needsReply: boolean;
  viewerId: string;
}): string {
  const preview = inboxRowPreview({
    latest: inboxRowLatestMessage(conversation),
    viewerId,
  });
  return `Open conversation with ${conversation.driverName}. ${preview}${
    needsReply ? '. Waiting on your reply' : ''
  }`;
}
