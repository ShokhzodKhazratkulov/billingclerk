"use client";

import { Badge } from "@/components/kit/badge";
import { cn } from "@/lib/utils";
import type { OperationsInboxConversation } from "@/lib/operations-inbox/contract";
import { relativeTimeFromNow } from "@/lib/operations-inbox/model";

/**
 * The conversation roster pane. Purely presentational — the surface owns the
 * `useOperationsInboxList()` query and hands down the array already in
 * display order (C-4: no copy of the server list is kept here).
 */
export function ConversationList({
  conversations,
  activeId,
  now,
  hasMore = false,
  onSelect,
}: {
  conversations: readonly OperationsInboxConversation[];
  activeId: string | null;
  now: Date;
  /** True when the list is capped (newest 100 Active) and older conversations
   *  exist. No pagination — this just renders a quiet footer hint. */
  hasMore?: boolean;
  onSelect: (conversationId: string) => void;
}) {
  return (
    <ul role="list" aria-label="Driver conversations" className="h-full divide-y overflow-y-auto">
      {conversations.map((conversation) => {
        const unread = conversation.unreadCount > 0;
        const selected = conversation.id === activeId;
        return (
          <li key={conversation.id}>
            <button
              type="button"
              onClick={() => onSelect(conversation.id)}
              aria-current={selected ? "true" : undefined}
              className={cn(
                "flex w-full flex-col gap-1 px-3 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                selected && "bg-muted"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    "truncate text-sm",
                    unread ? "font-semibold text-foreground" : "font-medium text-foreground/80"
                  )}
                >
                  {conversation.driverName}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {relativeTimeFromNow(conversation.lastMessageAt, now)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {conversation.loadNumber && (
                  <Badge variant="neutral" className="shrink-0">
                    {conversation.loadNumber}
                  </Badge>
                )}
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-xs",
                    unread ? "font-medium text-foreground" : "text-muted-foreground"
                  )}
                >
                  {conversation.lastMessage
                    ? `${conversation.lastMessage.authorName}: ${conversation.lastMessage.body}`
                    : "No messages yet"}
                </span>
                {unread && (
                  <Badge
                    variant="default"
                    className="shrink-0 rounded-full px-1.5"
                    aria-label={`${conversation.unreadCount} unread`}
                  >
                    {conversation.unreadCount}
                  </Badge>
                )}
              </div>
            </button>
          </li>
        );
      })}
      {hasMore && (
        <li className="px-3 py-2 text-center text-xs text-muted-foreground">
          Older conversations are not shown.
        </li>
      )}
    </ul>
  );
}
