/**
 * What `conversation-screen.tsx`'s native header title DECIDES (B2-3). Zero
 * server imports, zero RN imports.
 *
 * The root Stack used to hardcode this route's title to the category
 * "Operations message" for every conversation, while the body repeated the
 * real identity (driver name + subject) below it — a native title that names
 * nothing plus a duplicate identity block doing the naming instead. The
 * title now names the actual thread: the load it is about when there is one,
 * otherwise the counterparty.
 */
export function conversationTitle(
  conversation: { driverName: string; loadNumber: string | null } | null
): string {
  if (!conversation) return 'Conversation';
  return conversation.loadNumber ?? conversation.driverName;
}
