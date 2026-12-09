/**
 * Pure render-model helpers for the driver-message `/inbox` surface.
 *
 * ZERO SERVER IMPORTS (C-8): only the STAND-IN contract types and
 * `@/lib/date-utils` (itself import-free) are pulled in, so every
 * `"use client"` component under `src/components/operations-inbox/**` can
 * import this module. Nothing here reads `document`/`window`, so it is also
 * safe to unit-test under vitest's `node` environment (see
 * `vitest.config.ts` — this repo's suite has no jsdom/browser environment,
 * so a component-rendering test would not even be collected).
 *
 * Date-day math has one authority (AGENTS.md / ENGINEERING_STANDARDS.md):
 * day-bucketing and day-start resolution route through
 * `@/lib/date-utils`'s `toDayStringInTimeZone` / `dateDayStartInTimeZone`
 * rather than re-implementing UTC-vs-local-zone day math inline here.
 */
import { dateDayStartInTimeZone, toDayStringInTimeZone } from "@/lib/date-utils";
import type {
  OperationsInboxConversation,
  OperationsInboxMessage,
} from "./contract";

// ─── conversation selection ───

/**
 * Which conversation should be "open".
 *
 * - `requestedId` given and present in `list` → that conversation.
 * - `requestedId` given and ABSENT from `list` → `null`. This is a deliberate
 *   non-fallback (review finding, 2026-09-10): silently substituting a
 *   different conversation for a stale/out-of-window `?c=` used to both show
 *   the wrong thread AND mark it read (the read-through effect fires on
 *   whatever `pickDefaultConversation` resolves to). The caller renders an
 *   explicit "not in your recent messages" state instead — see
 *   `operations-inbox-surface.tsx`.
 * - `requestedId` is `null` (no id requested at all — a true fresh visit) →
 *   first conversation with unread messages, else the first conversation,
 *   else `null` when the list is empty. This is the ONLY case the
 *   unread-priority default applies.
 *
 * `list` is read in the order the caller passed (this does no sorting of its
 * own — see `conversationSortKey` for that), so a caller that wants "most
 * recent unread" should sort before calling this.
 */
export function pickDefaultConversation(
  list: readonly OperationsInboxConversation[],
  requestedId: string | null
): OperationsInboxConversation | null {
  if (requestedId) {
    return list.find((conversation) => conversation.id === requestedId) ?? null;
  }
  const firstUnread = list.find((conversation) => conversation.unreadCount > 0);
  if (firstUnread) return firstUnread;
  return list[0] ?? null;
}

/**
 * Sort key for the conversation list: unread conversations first, then most
 * recently active first within each bucket. `UNREAD_BONUS_MS` is far larger
 * than any realistic epoch-ms timestamp spread (it is not reached until the
 * year ~5138), so it dominates the recency term without needing a
 * multi-field comparator at call sites — `list.sort((a, b) =>
 * conversationSortKey(a) - conversationSortKey(b))` is enough.
 */
const UNREAD_BONUS_MS = 100_000_000_000_000;

export function conversationSortKey(conversation: OperationsInboxConversation): number {
  const recencyMs = conversation.lastMessageAt ? new Date(conversation.lastMessageAt).getTime() : 0;
  const bonus = conversation.unreadCount > 0 ? UNREAD_BONUS_MS : 0;
  return -(recencyMs + bonus);
}

/** A thread should be marked read when it has unread messages AND the tab
 *  the user is reading it in is actually visible — a background tab must
 *  not silently consume a driver's unread signal (mirrors the §13 "poll only
 *  while visible" rule this repo's other inbox already follows). */
export function shouldMarkRead(
  conversation: Pick<OperationsInboxConversation, "unreadCount"> | null | undefined,
  isVisible: boolean
): boolean {
  return isVisible && (conversation?.unreadCount ?? 0) > 0;
}

/**
 * The mark-read dedupe key for a thread (review finding, 2026-09-10):
 * changes whenever the chronologically NEWEST message changes, never on the
 * raw `unreadCount` number. `markRead` invalidates the list+unread caches but
 * NOT (until the thread's own poll catches up) the thread query itself, so a
 * burst like "1 unread → mark read → driver sends 1 more → poll still shows
 * unreadCount: 1" produced the SAME count-based key twice — the second,
 * genuinely-new message was silently never marked. Keying on the newest
 * message's id instead means two DIFFERENT arrivals can never collide.
 * Chronological (not array-order) on purpose — never trust wire order, same
 * reasoning as `groupMessagesByDay`.
 */
export function readThroughKey(
  conversationId: string,
  messages: readonly OperationsInboxMessage[]
): string {
  if (messages.length === 0) return `${conversationId}:`;
  const newest = messages.reduce((latest, message) =>
    new Date(message.createdAt).getTime() > new Date(latest.createdAt).getTime() ? message : latest
  );
  return `${conversationId}:${newest.id}`;
}

// ─── message grouping + formatting ───

export interface MessageDayGroup {
  /** "YYYY-MM-DD" in the caller's time zone — the bucket key. */
  day: string;
  messages: OperationsInboxMessage[];
}

/**
 * Buckets messages into calendar-day groups in `tz`, defensively sorted
 * ascending by `createdAt` (both across groups and within each group) so an
 * out-of-order page from the server can never render a thread with the
 * newest message above the oldest.
 */
export function groupMessagesByDay(
  messages: readonly OperationsInboxMessage[],
  tz: string
): MessageDayGroup[] {
  const sorted = [...messages].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  const order: string[] = [];
  const byDay = new Map<string, OperationsInboxMessage[]>();
  for (const message of sorted) {
    const day = toDayStringInTimeZone(new Date(message.createdAt), tz);
    const bucket = byDay.get(day);
    if (bucket) {
      bucket.push(message);
    } else {
      byDay.set(day, [message]);
      order.push(day);
    }
  }
  return order.map((day) => ({ day, messages: byDay.get(day) as OperationsInboxMessage[] }));
}

/**
 * Human day-group label ("Today" / "Yesterday" / a full weekday date).
 * `now` is an explicit parameter (never `Date.now()` read internally) so
 * this stays deterministic and unit-testable.
 */
export function dayGroupLabel(day: string, tz: string, now: Date): string {
  const todayStr = toDayStringInTimeZone(now, tz);
  const yesterdayStr = toDayStringInTimeZone(new Date(now.getTime() - 86_400_000), tz);
  if (day === todayStr) return "Today";
  if (day === yesterdayStr) return "Yesterday";
  const start = dateDayStartInTimeZone(day, tz);
  if (!start) return day;
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: tz,
  }).format(start);
}

/** A single message bubble's timestamp, e.g. "10:32 AM". */
export function formatMessageTime(createdAt: string, tz: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(date);
}

/** Conversation-list relative time ("Just now" / "12m ago" / "3d ago" /
 *  a short date once it's far enough back to stop being "relative"). */
export function relativeTimeFromNow(iso: string | null, now: Date): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  // Floor (never round up) — elapsed time must never read as MORE than it
  // is, so 59 seconds stays "Just now" rather than jumping to "1m ago".
  const diffMin = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

// ─── moved-notice (old /inbox was the decision queue for 3 weeks) ───

/**
 * localStorage key for per-viewer dismissal of the "moved to Decisions"
 * notice. Dated so a future, unrelated notice can never collide with this
 * one's key, and a viewer who dismissed THIS notice never has to re-dismiss
 * it after an unrelated deploy touches localStorage keys elsewhere.
 */
export const inboxMovedNoticeKey = "haulspan:inbox-moved-notice:2026-09-10";

/**
 * Pure predicate over whatever `localStorage.getItem(inboxMovedNoticeKey)`
 * returned. `null` covers both "never dismissed" and "storage threw" — the
 * caller fails OPEN (passes `null`) on a read error, because the whole point
 * of this notice is rescuing a confused bookmarker/accountant, and hiding it
 * due to an unrelated storage failure defeats that. Any other stored value
 * means the viewer already dismissed it.
 */
export function shouldShowMovedNotice(stored: string | null): boolean {
  return stored === null;
}

// ─── send lifecycle ───

/** One idempotency key per compose attempt — `crypto.randomUUID()` output
 *  (or a shape-compatible fallback) always satisfies
 *  `operationsInboxSendSchema`'s `requestId` regex. Guarded the same way
 *  `trip-lifecycle-actions.tsx`'s local `requestId()` is, for environments
 *  where `crypto.randomUUID` is unavailable. */
export function newRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

export interface ComposeIdState {
  requestId: string;
  /** True once a send under `requestId` has failed and the draft has not
   *  been edited (or regenerated) since. */
  failed: boolean;
}

export type ComposeIdEvent = "sent" | "failed" | "edited";

/**
 * Small pure state machine for the composer's idempotency key (review
 * finding, 2026-09-10 — the 409 wedge): `requestId` used to regenerate ONLY
 * on a successful send, so after a LOST response (the send actually
 * succeeded server-side, but the client saw a network error) the user could
 * edit the draft and retry — same requestId, now a DIFFERENT body — and the
 * server's idempotency table answers `idempotency_collision` forever, since
 * nothing ever minted a fresh id. Fix: the first EDIT after a failure mints a
 * new id (this is now a genuinely different attempt); an un-edited retry
 * (no "edited" event fires) keeps reusing the same id, so a pure retry of
 * the identical draft can still replay via the server's idempotency table
 * instead of double-sending.
 *
 * `mintId` is injectable for deterministic tests; defaults to `newRequestId`.
 */
export function nextRequestId(
  state: ComposeIdState,
  event: ComposeIdEvent,
  mintId: () => string = newRequestId
): ComposeIdState {
  if (event === "sent") return { requestId: mintId(), failed: false };
  if (event === "failed") return { ...state, failed: true };
  // event === "edited": only a post-failure edit mints a fresh id. An edit
  // with no prior failure is a normal keystroke — the id stays put.
  if (state.failed) return { requestId: mintId(), failed: false };
  return state;
}

interface SendFailureBody {
  error?: string;
  code?: string;
}

/**
 * Friendly copy for each of the seven server refusal reasons a message send
 * can produce (`src/lib/operations-inbox/failure-response.ts`, slice B — one
 * refusal->HTTP mapping shared by the web and native transports, C-73).
 * Keyed by REASON NAME (the `code` value).
 */
const SEND_FAILURE_REASON_COPY: Record<string, string> = {
  forbidden: "You do not have access to send messages in this conversation.",
  target_required: "Pick a driver, or open an existing conversation, before sending.",
  driver_not_found: "This driver could not be found. Refresh and try again.",
  load_not_found: "This load could not be found. Refresh and try again.",
  conversation_not_found: "This conversation could not be found. Refresh and try again.",
  assignment_conflict:
    "This conversation no longer matches the driver or load you selected. Refresh and try again.",
  idempotency_collision: "This message was already sent. Refresh the thread before sending again.",
};

/**
 * Maps each reason's EXACT wire `error` sentence (verbatim from
 * failure-response.ts, not paraphrased) back to its reason name — the
 * fallback path for a refusal body that predates that file's `code` field
 * (review finding, 2026-09-10: `code` is being added to every refusal body,
 * but wasn't always present, so a client that ONLY reads `code` silently
 * stops recognizing every refusal the moment a body arrives without one).
 * Keep these seven strings in lockstep with failure-response.ts or the
 * fallback quietly stops matching.
 */
const SEND_FAILURE_WIRE_TEXT_TO_REASON: Record<string, string> = {
  Forbidden: "forbidden",
  "Select an assigned driver or load.": "target_required",
  "The active driver could not be found.": "driver_not_found",
  "Load not found": "load_not_found",
  "Conversation not found": "conversation_not_found",
  "That driver is not assigned to this load.": "assignment_conflict",
  "This request ID was already used for another message.": "idempotency_collision",
};

/**
 * User-facing copy for a refused/failed send, by HTTP status (and, when
 * recognized, the refusal's reason — read from a structured `code` when
 * present, else matched against the exact wire `error` sentence). C-61: the
 * caller must render this INSIDE the composer/dialog that issued the send —
 * never only a toast.
 */
export function describeSendFailure(
  status: number | null,
  body: SendFailureBody | null | undefined
): string {
  const serverMessage = body?.error?.trim();
  const reason = body?.code ?? (serverMessage ? SEND_FAILURE_WIRE_TEXT_TO_REASON[serverMessage] : undefined);
  if (reason && SEND_FAILURE_REASON_COPY[reason]) return SEND_FAILURE_REASON_COPY[reason];
  if (status === 400) return serverMessage || "That message could not be sent. Check the text and try again.";
  if (status === 403) return "You do not have access to send messages in this conversation.";
  if (status === 404) return serverMessage || "This driver, load, or conversation could not be found.";
  if (status === 409) {
    return serverMessage || "This message could not be sent because of a conflict. Refresh and try again.";
  }
  if (status !== null && status >= 500) return "The server had a problem sending this message. Try again.";
  return serverMessage || "This message could not be sent. Check your connection and try again.";
}
