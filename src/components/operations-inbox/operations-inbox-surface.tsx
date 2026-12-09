"use client";

/**
 * `/inbox` — driver<->dispatch messages (owner ruling 2026-09-10; same word
 * as the mobile Inbox tab, which has no web reader today).
 *
 * C-4: the query cache (`useOperationsInboxList`) is the only state for the
 * conversation list — the only `useState` here is UI selection (which id is
 * open, whether the compose dialog is open), never a copy of server rows.
 *
 * Selection lives in the URL (`?c=<conversationId>`) via this repo's
 * `useUrlState` primitive, so a thread is shareable/refreshable.
 * `pickDefaultConversation` seeds that param exactly ONCE, only when the
 * page is opened with no id at all (a true fresh visit) — see the seeding
 * effect below. After that `rawSelectedId` is fully explicit: the mobile
 * "Back" control sets it to `null` and it stays `null`.
 *
 * A REQUESTED-BUT-ABSENT id (a stale link, or a conversation outside the
 * `hasMore`-capped window) is NOT silently substituted with a different
 * conversation (review finding, 2026-09-10 — the old fallback both showed
 * the wrong thread AND marked it read, since the read-through effect fires
 * on whatever ends up "active"). It renders an explicit
 * `ConversationNotFound` state instead — see the render below.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/kit/app-shell";
import { Button } from "@/components/kit/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/kit/page-header";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { ChatCircleDots, Plus, X } from "@/components/kit/icons";
import { nullableStringCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useIsBelow } from "@/lib/hooks/use-media-query";
import { useOperationsInboxList } from "@/lib/hooks/use-operations-inbox";
import {
  conversationSortKey,
  inboxMovedNoticeKey,
  pickDefaultConversation,
  shouldShowMovedNotice,
} from "@/lib/operations-inbox/model";
import { cn } from "@/lib/utils";
import { ConversationList } from "./conversation-list";
import { NewMessageDialog } from "./new-message-dialog";
import { ThreadView } from "./thread-view";

/** Best-effort read; storage errors (Safari private mode, blocked cookies,
 *  quota) fail OPEN — see `shouldShowMovedNotice`'s file header. */
function readMovedNoticeDismissed(): string | null {
  try {
    return window.localStorage.getItem(inboxMovedNoticeKey);
  } catch {
    return null;
  }
}

/** Best-effort write; a failure here just means the notice reappears next
 *  visit — never a crash, never blocks the dismiss action itself. */
function writeMovedNoticeDismissed(): void {
  try {
    window.localStorage.setItem(inboxMovedNoticeKey, "1");
  } catch {
    // Intentionally swallowed — see file comment above.
  }
}

export function OperationsInboxSurface() {
  const list = useOperationsInboxList();
  const isNarrow = useIsBelow("lg");
  // Stable for the component's lifetime — a tz change means reloading the tab.
  const [tz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  // Transition affordance for 3 weeks of /inbox === the decision queue.
  // Default false so the server-rendered first paint (no `window`) matches
  // the client's first paint; corrected in an effect right after mount —
  // same hydration-safe tradeoff `useMediaQuery` documents.
  const [movedNoticeVisible, setMovedNoticeVisible] = useState(false);
  useEffect(() => {
    // Sanctioned one-shot mount-sync from an external system (localStorage) —
    // same shape as compliance-alerts-section.tsx / billing-view.tsx: runs
    // once (empty deps), reads outside-React state, seeds state, never
    // cascades.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMovedNoticeVisible(shouldShowMovedNotice(readMovedNoticeDismissed()));
  }, []);
  const dismissMovedNotice = () => {
    setMovedNoticeVisible(false);
    writeMovedNoticeDismissed();
  };

  // A wall clock that ticks in an EFFECT, not read during render (reading
  // Date.now() while rendering is both a lint error and a bug — see the
  // identical note on the decision-queue's inbox-surface.tsx).
  const [clock, setClock] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setClock(Date.now());
    update();
    const id = setInterval(update, 30_000);
    return () => clearInterval(id);
  }, []);
  const now = useMemo(() => new Date(clock ?? 0), [clock]);

  const [rawSelectedId, setRawSelectedId] = useState<string | null>(null);
  useUrlState("c", rawSelectedId, setRawSelectedId, nullableStringCodec);

  const conversations = useMemo(() => {
    const rows = list.data?.conversations ?? [];
    return [...rows].sort((a, b) => conversationSortKey(a) - conversationSortKey(b));
  }, [list.data]);

  const active = useMemo(
    () => pickDefaultConversation(conversations, rawSelectedId),
    [conversations, rawSelectedId]
  );

  // Seed the URL with a default conversation exactly ONCE, only for a fresh
  // visit (no `?c=` at all). Guarded by a ref so an explicit Back (which
  // also sets `rawSelectedId` to null) can never re-trigger this and undo
  // itself. Sanctioned one-shot mount-sync shape (same as
  // compliance-alerts-section.tsx / billing-view.tsx): ref-guarded, runs
  // once, never cascades.
  //
  // Reads the RAW url directly (review finding, 2026-09-10 — deep link
  // clobbered on a warm cache) rather than the `rawSelectedId` STATE
  // closure: when `list.data` is already cached at mount (Back/Forward, an
  // in-app link straight to a thread), this effect and `useUrlState`'s OWN
  // mount-hydrate effect run in the SAME commit. React does not flush a
  // sibling effect's setState mid-flush, so this effect would otherwise
  // still see the PRE-hydration `rawSelectedId` (null) and clobber the
  // just-hydrated `?c=` with an auto-picked default. Reading
  // `window.location.search` sidesteps the stale closure entirely.
  const seededSelection = useRef(false);
  useEffect(() => {
    if (seededSelection.current) return;
    if (list.data === undefined) return;
    seededSelection.current = true;
    const urlAlreadyHasSelection = new URLSearchParams(window.location.search).has("c");
    if (urlAlreadyHasSelection) return;
    if (active) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRawSelectedId(active.id);
    }
  }, [list.data, active]);

  const [newMessageOpen, setNewMessageOpen] = useState(false);
  const newMessageAction = (
    <Button size="sm" onClick={() => setNewMessageOpen(true)}>
      <Plus aria-hidden="true" />
      New message
    </Button>
  );

  // Mobile/narrow: one pane at a time, keyed off the EXPLICIT selection (not
  // `active`), so Back genuinely returns to the list. Desktop: both always.
  const showList = !isNarrow || rawSelectedId === null;
  const showThread = !isNarrow || rawSelectedId !== null;

  return (
    <AppShell>
      <div className="haulspan-page-frame space-y-3">
        <PageHeader title="Inbox" description="Driver messages" actions={newMessageAction} />
        {movedNoticeVisible && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-lg border border-border-strong bg-muted/40 px-3 py-2 text-sm"
          >
            <p className="text-foreground">
              Looking for the decision queue?{" "}
              <Link href="/decisions" className="font-medium text-primary underline underline-offset-2">
                It moved to Decisions.
              </Link>
            </p>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Dismiss"
              onClick={dismissMovedNotice}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )}
        {list.isLoading ? (
          <TableSkeleton rows={8} cols={3} />
        ) : list.error ? (
          <QueryError message={list.error.message} onRetry={() => void list.refetch()} />
        ) : conversations.length === 0 ? (
          <EmptyState
            icon={ChatCircleDots}
            variant="card"
            title="No driver messages yet"
            description="Messages between dispatch and drivers will show up here."
            action={newMessageAction}
          />
        ) : (
          <div className="flex h-[clamp(42rem,76vh,64rem)] min-h-0 overflow-hidden rounded-xl border border-border-strong bg-card shadow-raised">
            {showList && (
              <div className={cn("min-h-0", isNarrow ? "w-full" : "w-[320px] shrink-0 border-r")}>
                <ConversationList
                  conversations={conversations}
                  activeId={active?.id ?? null}
                  now={now}
                  hasMore={list.data?.hasMore ?? false}
                  onSelect={setRawSelectedId}
                />
              </div>
            )}
            {showThread && (
              <div className="min-h-0 flex-1">
                {active ? (
                  // Keyed by conversation id: switching conversations must
                  // fully remount the thread (and its child ReplyComposer)
                  // rather than re-render the same instance with a new prop
                  // — see thread-view.tsx's own comment on this key.
                  <ThreadView
                    key={active.id}
                    conversationId={active.id}
                    tz={tz}
                    now={now}
                    showBack={isNarrow}
                    onBack={() => setRawSelectedId(null)}
                  />
                ) : (
                  rawSelectedId !== null && (
                    <ConversationNotFound onBack={() => setRawSelectedId(null)} />
                  )
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <NewMessageDialog
        open={newMessageOpen}
        onClose={() => setNewMessageOpen(false)}
        onCreated={(conversationId) => setRawSelectedId(conversationId)}
      />
    </AppShell>
  );
}

/** Renders where the thread would go when `?c=` names a conversation that is
 *  not (or no longer) in the loaded list — a stale link, a conversation
 *  outside the `hasMore`-capped window, or one from another session. Never a
 *  silently-substituted thread (review finding, 2026-09-10) — see
 *  `pickDefaultConversation`'s header in model.ts. */
function ConversationNotFound({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm text-muted-foreground">That conversation is not in your recent messages.</p>
      <Button variant="outline" size="sm" onClick={onBack}>
        Back to messages
      </Button>
    </div>
  );
}
