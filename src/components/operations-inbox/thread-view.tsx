"use client";

/**
 * The open thread: header, day-grouped bubbles, and the reply composer.
 *
 * Owns its own `useOperationsThread` query (C-4: the cache is the only
 * state — no message list is ever copied into `useState` here) and its own
 * read-through mark-read effect: opening a thread with `unreadCount > 0`
 * marks it read once, and again whenever a poll brings NEW unread messages
 * while the tab is visible (`shouldMarkRead`, `src/lib/operations-inbox/model.ts`).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { CaretLeft, ChatCircleDots } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { EmptyState } from "@/components/empty-state";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { cn } from "@/lib/utils";
import type { OperationsInboxMessage } from "@/lib/operations-inbox/contract";
import { useMarkOperationsRead, useOperationsThread } from "@/lib/hooks/use-operations-inbox";
import {
  dayGroupLabel,
  formatMessageTime,
  groupMessagesByDay,
  readThroughKey,
  shouldMarkRead,
} from "@/lib/operations-inbox/model";
import { ReplyComposer } from "./reply-composer";

function subscribeVisibility(onChange: () => void) {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
function visibilitySnapshot(): boolean {
  return typeof document === "undefined" ? true : document.visibilityState === "visible";
}
/** SSR-safe "is this tab visible" — mirrors the `useSyncExternalStore` triple
 *  `src/lib/hooks/use-media-query.ts` documents as the house pattern for
 *  client-only truth. Defaulting the server snapshot to `true` only affects
 *  the mark-read effect's timing, never the initial DOM shape, so it carries
 *  none of that file's hydration-mismatch risk. */
function useTabVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, visibilitySnapshot, () => true);
}

export function ThreadView({
  conversationId,
  tz,
  now,
  showBack,
  onBack,
}: {
  conversationId: string;
  tz: string;
  now: Date;
  showBack: boolean;
  onBack: () => void;
}) {
  const thread = useOperationsThread(conversationId);
  const markRead = useMarkOperationsRead();
  const isVisible = useTabVisible();
  const scrollRef = useRef<HTMLDivElement>(null);

  const conversation = thread.data?.conversation ?? null;
  const messages = useMemo(() => thread.data?.messages ?? [], [thread.data]);
  const groups = useMemo(() => groupMessagesByDay(messages, tz), [messages, tz]);

  // Review finding 2026-09-10: keyed on the newest message's id, NOT
  // unreadCount — see readThroughKey's own header for why a count-based key
  // let a same-valued LATER burst go permanently unmarked. A FAILED
  // mark-read clears the ref so the next poll retries instead of treating
  // "attempted" as "succeeded" forever.
  const markedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!conversation || !shouldMarkRead(conversation, isVisible)) return;
    const key = readThroughKey(conversation.id, messages);
    if (markedRef.current === key) return;
    markedRef.current = key;
    markRead.mutate(
      { conversationId: conversation.id },
      {
        onError: () => {
          if (markedRef.current === key) markedRef.current = null;
        },
      }
    );
  }, [conversation, messages, isVisible, markRead]);

  // Auto-scroll to newest on the FIRST render of a thread, or when the
  // reader is already within ~80px of the bottom — never yank the scroll
  // position out from under someone reading older history when a poll
  // brings new messages (review finding 2026-09-10).
  const lastScrolledConversationId = useRef<string | null>(null);
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const isNewThread = lastScrolledConversationId.current !== conversationId;
    lastScrolledConversationId.current = conversationId;
    const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
    if (isNewThread || distanceFromBottom < 80) {
      node.scrollTop = node.scrollHeight;
    }
  }, [conversationId, messages.length]);

  if (thread.isLoading) {
    return (
      <div className="flex h-full flex-col p-3">
        {showBack && <BackControl onBack={onBack} />}
        <TableSkeleton rows={6} cols={1} />
      </div>
    );
  }

  if (thread.error || !conversation) {
    return (
      <div className="flex h-full flex-col p-4">
        {showBack && <BackControl onBack={onBack} />}
        <QueryError
          message={thread.error?.message ?? "This conversation could not be found."}
          onRetry={() => void thread.refetch()}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        {showBack && (
          <Button variant="ghost" size="icon" aria-label="Back to conversations" onClick={onBack}>
            <CaretLeft aria-hidden="true" />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{conversation.driverName}</p>
          <p className="truncate text-xs text-muted-foreground">
            {conversation.loadNumber ? `Load ${conversation.loadNumber} · ` : ""}
            {conversation.subject}
          </p>
        </div>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4">
        {groups.length === 0 ? (
          <EmptyState
            icon={ChatCircleDots}
            title="No messages yet"
            description="Say hello — messages appear here once you or the driver sends one."
          />
        ) : (
          groups.map((group) => (
            <div key={group.day} className="space-y-2">
              <p className="text-center text-xs font-medium text-muted-foreground">
                {dayGroupLabel(group.day, tz, now)}
              </p>
              {group.messages.map((message) => (
                <MessageBubble key={message.id} message={message} tz={tz} />
              ))}
            </div>
          ))
        )}
      </div>
      {/* Keyed by conversation id (review finding 2026-09-10): without a
          key, switching to an ALREADY-cached thread re-renders the SAME
          composer instance with a new `conversationId` prop, and its
          internal draft/refusal/requestId state does not reset on a prop
          change alone — a typed-but-unsent reply to driver A could be sent
          to driver B. The key forces a fresh mount per conversation. */}
      <ReplyComposer key={conversation.id} conversationId={conversation.id} />
    </div>
  );
}

function BackControl({ onBack }: { onBack: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onBack} className="mb-3 self-start">
      <CaretLeft aria-hidden="true" />
      Back
    </Button>
  );
}

function MessageBubble({ message, tz }: { message: OperationsInboxMessage; tz: string }) {
  return (
    <div className={cn("flex flex-col", message.mine ? "items-end" : "items-start")}>
      <div
        className={cn(
          "max-w-[80%] rounded-2xl px-3 py-2 text-sm",
          message.mine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
        )}
      >
        {!message.mine && (
          <p className="mb-0.5 text-xs font-semibold opacity-80">
            {message.authorName} · {message.authorRole}
          </p>
        )}
        <p className="whitespace-pre-wrap break-words">{message.body}</p>
      </div>
      <span className="mt-0.5 px-1 text-[11px] text-muted-foreground">
        {formatMessageTime(message.createdAt, tz)}
      </span>
    </div>
  );
}
