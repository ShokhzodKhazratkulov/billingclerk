import { describe, expect, it } from "vitest";
import { operationsInboxSendSchema } from "./contract";
import type { OperationsInboxConversation, OperationsInboxMessage } from "./contract";
import {
  conversationSortKey,
  dayGroupLabel,
  describeSendFailure,
  formatMessageTime,
  groupMessagesByDay,
  inboxMovedNoticeKey,
  newRequestId,
  nextRequestId,
  pickDefaultConversation,
  readThroughKey,
  relativeTimeFromNow,
  shouldMarkRead,
  shouldShowMovedNotice,
  type ComposeIdState,
} from "./model";

function conversation(
  overrides: Partial<OperationsInboxConversation> = {}
): OperationsInboxConversation {
  return {
    id: "c1",
    loadId: null,
    loadNumber: null,
    driverId: "d1",
    driverName: "Alex Rivera",
    subject: "Direct message",
    status: "Active",
    lastMessageAt: "2026-01-15T15:00:00.000Z",
    lastMessage: null,
    messageCount: 1,
    unreadCount: 0,
    ...overrides,
  };
}

function message(overrides: Partial<OperationsInboxMessage> = {}): OperationsInboxMessage {
  return {
    id: "m1",
    authorUserId: "u1",
    authorDriverId: null,
    authorRole: "dispatcher",
    authorName: "Dispatch",
    body: "hello",
    createdAt: "2026-01-15T15:00:00.000Z",
    mine: true,
    ...overrides,
  };
}

describe("shouldShowMovedNotice", () => {
  it("shows the notice when nothing has been stored (never dismissed)", () => {
    expect(shouldShowMovedNotice(null)).toBe(true);
  });

  it("hides the notice once ANY value has been persisted (dismissed)", () => {
    expect(shouldShowMovedNotice("1")).toBe(false);
  });

  it("is keyed and dated so an unrelated notice can never collide", () => {
    expect(inboxMovedNoticeKey).toBe("haulspan:inbox-moved-notice:2026-09-10");
  });
});

describe("pickDefaultConversation", () => {
  const unread = conversation({ id: "unread", unreadCount: 2 });
  const read = conversation({ id: "read", unreadCount: 0 });

  it("returns the requested conversation when it is in the list", () => {
    expect(pickDefaultConversation([read, unread], "read")).toBe(read);
  });

  it("returns null (never a silent substitute) when a requested id is not in the list", () => {
    // Review finding 2026-09-10: falling back here used to both show a
    // DIFFERENT thread than the one the URL named AND mark that wrong
    // thread read (the read-through effect fires on whatever this resolves
    // to). A stale/out-of-window `?c=` must render its own explicit state,
    // not a silent substitute — see operations-inbox-surface.tsx.
    expect(pickDefaultConversation([read, unread], "does-not-exist")).toBeNull();
  });

  it("falls back to the first unread conversation when no id was requested", () => {
    expect(pickDefaultConversation([read, unread], null)).toBe(unread);
  });

  it("falls back to the first conversation when nothing is unread", () => {
    const readTwo = conversation({ id: "read-2", unreadCount: 0 });
    expect(pickDefaultConversation([read, readTwo], null)).toBe(read);
  });

  it("returns null for an empty list", () => {
    expect(pickDefaultConversation([], null)).toBeNull();
    expect(pickDefaultConversation([], "anything")).toBeNull();
  });
});

describe("readThroughKey", () => {
  it("changes when a new message arrives", () => {
    const before = [message({ id: "m1", createdAt: "2026-01-15T10:00:00.000Z" })];
    const after = [
      message({ id: "m1", createdAt: "2026-01-15T10:00:00.000Z" }),
      message({ id: "m2", createdAt: "2026-01-15T10:05:00.000Z" }),
    ];
    expect(readThroughKey("c1", before)).not.toBe(readThroughKey("c1", after));
  });

  it("is keyed on the newest message id, not a count that can repeat across different bursts", () => {
    // The exact bug: "1 unread -> mark read -> driver sends 1 more -> poll
    // still shows unreadCount: 1" produces the SAME count-based key twice.
    // Two genuinely different single-message states must not collide here.
    const first = [message({ id: "m1" })];
    const second = [message({ id: "m9" })];
    expect(readThroughKey("c1", first)).not.toBe(readThroughKey("c1", second));
  });

  it("finds the newest message by createdAt, not array position (never trust wire order)", () => {
    const outOfOrder = [
      message({ id: "later", createdAt: "2026-01-15T12:00:00.000Z" }),
      message({ id: "earlier", createdAt: "2026-01-15T09:00:00.000Z" }),
    ];
    expect(readThroughKey("c1", outOfOrder)).toBe("c1:later");
  });

  it("is stable and distinct per conversation for an empty thread", () => {
    expect(readThroughKey("c1", [])).toBe("c1:");
    expect(readThroughKey("c1", [])).not.toBe(readThroughKey("c2", []));
  });
});

describe("nextRequestId", () => {
  const mintSequence = (...ids: string[]) => {
    let i = 0;
    return () => ids[i++] ?? `overflow-${i}`;
  };

  it("a plain edit with no prior failure keeps the same id (normal typing)", () => {
    const state: ComposeIdState = { requestId: "id-1", failed: false };
    expect(nextRequestId(state, "edited", mintSequence("id-2"))).toEqual(state);
  });

  it("a failure keeps the same id (so an UN-edited retry can still replay)", () => {
    const state: ComposeIdState = { requestId: "id-1", failed: false };
    expect(nextRequestId(state, "failed", mintSequence("id-2"))).toEqual({
      requestId: "id-1",
      failed: true,
    });
  });

  it("the FIRST edit after a failure mints a fresh id (breaks the 409 wedge)", () => {
    const failedState: ComposeIdState = { requestId: "id-1", failed: true };
    expect(nextRequestId(failedState, "edited", mintSequence("id-2"))).toEqual({
      requestId: "id-2",
      failed: false,
    });
  });

  it("a success always mints a fresh id and clears the failed flag", () => {
    const failedState: ComposeIdState = { requestId: "id-1", failed: true };
    expect(nextRequestId(failedState, "sent", mintSequence("id-2"))).toEqual({
      requestId: "id-2",
      failed: false,
    });
  });

  it("defaults to the real newRequestId when no minter is injected", () => {
    const result = nextRequestId({ requestId: "id-1", failed: false }, "sent");
    expect(result.requestId).not.toBe("id-1");
    expect(result.requestId.length).toBeGreaterThan(0);
  });
});

describe("conversationSortKey", () => {
  it("sorts unread conversations before read ones regardless of recency", () => {
    const oldUnread = conversation({
      id: "old-unread",
      unreadCount: 1,
      lastMessageAt: "2020-01-01T00:00:00.000Z",
    });
    const newRead = conversation({
      id: "new-read",
      unreadCount: 0,
      lastMessageAt: "2026-01-15T00:00:00.000Z",
    });
    const sorted = [newRead, oldUnread].sort(
      (a, b) => conversationSortKey(a) - conversationSortKey(b)
    );
    expect(sorted.map((c) => c.id)).toEqual(["old-unread", "new-read"]);
  });

  it("orders same-unread-bucket conversations by most-recent activity first", () => {
    const older = conversation({ id: "older", lastMessageAt: "2026-01-01T00:00:00.000Z" });
    const newer = conversation({ id: "newer", lastMessageAt: "2026-01-15T00:00:00.000Z" });
    const sorted = [older, newer].sort((a, b) => conversationSortKey(a) - conversationSortKey(b));
    expect(sorted.map((c) => c.id)).toEqual(["newer", "older"]);
  });

  it("treats a null lastMessageAt as the oldest possible activity", () => {
    const never = conversation({ id: "never", lastMessageAt: null });
    const once = conversation({ id: "once", lastMessageAt: "2020-01-01T00:00:00.000Z" });
    const sorted = [never, once].sort((a, b) => conversationSortKey(a) - conversationSortKey(b));
    expect(sorted.map((c) => c.id)).toEqual(["once", "never"]);
  });
});

describe("shouldMarkRead", () => {
  it("is true only when there is something unread AND the tab is visible", () => {
    expect(shouldMarkRead(conversation({ unreadCount: 3 }), true)).toBe(true);
  });

  it("is false when the tab is hidden, even with unread messages", () => {
    expect(shouldMarkRead(conversation({ unreadCount: 3 }), false)).toBe(false);
  });

  it("is false when there is nothing unread", () => {
    expect(shouldMarkRead(conversation({ unreadCount: 0 }), true)).toBe(false);
  });

  it("is false for a missing conversation", () => {
    expect(shouldMarkRead(null, true)).toBe(false);
    expect(shouldMarkRead(undefined, true)).toBe(false);
  });
});

describe("groupMessagesByDay", () => {
  it("buckets by the CALENDAR day in the given time zone, not UTC", () => {
    // 2026-01-15T03:30Z is still 2026-01-14 evening in America/New_York (EST, UTC-5).
    const lateNightUtc = message({ id: "a", createdAt: "2026-01-15T03:30:00.000Z" });
    const nextMorningUtc = message({ id: "b", createdAt: "2026-01-15T15:00:00.000Z" });
    const groups = groupMessagesByDay([lateNightUtc, nextMorningUtc], "America/New_York");
    expect(groups.map((g) => g.day)).toEqual(["2026-01-14", "2026-01-15"]);
    expect(groups[0].messages.map((m) => m.id)).toEqual(["a"]);
    expect(groups[1].messages.map((m) => m.id)).toEqual(["b"]);
  });

  it("sorts ascending by createdAt regardless of input order, within and across days", () => {
    const third = message({ id: "3", createdAt: "2026-01-16T12:00:00.000Z" });
    const first = message({ id: "1", createdAt: "2026-01-15T09:00:00.000Z" });
    const second = message({ id: "2", createdAt: "2026-01-15T20:00:00.000Z" });
    const groups = groupMessagesByDay([third, first, second], "UTC");
    expect(groups.map((g) => g.day)).toEqual(["2026-01-15", "2026-01-16"]);
    expect(groups[0].messages.map((m) => m.id)).toEqual(["1", "2"]);
    expect(groups[1].messages.map((m) => m.id)).toEqual(["3"]);
  });

  it("returns an empty array for no messages", () => {
    expect(groupMessagesByDay([], "UTC")).toEqual([]);
  });
});

describe("dayGroupLabel", () => {
  const now = new Date("2026-01-15T18:00:00.000Z");

  it("labels the current day 'Today'", () => {
    expect(dayGroupLabel("2026-01-15", "UTC", now)).toBe("Today");
  });

  it("labels the previous day 'Yesterday'", () => {
    expect(dayGroupLabel("2026-01-14", "UTC", now)).toBe("Yesterday");
  });

  it("formats an older day as a full weekday date", () => {
    expect(dayGroupLabel("2026-01-10", "UTC", now)).toBe("Saturday, January 10");
  });

  it("falls back to the raw day string when it cannot be resolved in the zone", () => {
    expect(dayGroupLabel("not-a-day", "UTC", now)).toBe("not-a-day");
  });
});

describe("formatMessageTime", () => {
  it("formats an hour:minute in the given zone", () => {
    expect(formatMessageTime("2026-01-15T15:05:00.000Z", "UTC")).toBe("3:05 PM");
  });

  it("returns an empty string for an unparseable timestamp", () => {
    expect(formatMessageTime("not-a-date", "UTC")).toBe("");
  });
});

describe("relativeTimeFromNow", () => {
  const now = new Date("2026-01-15T12:00:00.000Z");

  it("returns 'Just now' for under a minute", () => {
    expect(relativeTimeFromNow("2026-01-15T11:59:30.000Z", now)).toBe("Just now");
  });

  it("returns minutes for under an hour", () => {
    expect(relativeTimeFromNow("2026-01-15T11:45:00.000Z", now)).toBe("15m ago");
  });

  it("returns hours for under a day", () => {
    expect(relativeTimeFromNow("2026-01-15T09:00:00.000Z", now)).toBe("3h ago");
  });

  it("returns days for under a week", () => {
    expect(relativeTimeFromNow("2026-01-13T12:00:00.000Z", now)).toBe("2d ago");
  });

  it("returns a short date at a week or more", () => {
    expect(relativeTimeFromNow("2026-01-01T12:00:00.000Z", now)).toBe("Jan 1");
  });

  it("returns an empty string for null or unparseable input", () => {
    expect(relativeTimeFromNow(null, now)).toBe("");
    expect(relativeTimeFromNow("not-a-date", now)).toBe("");
  });
});

describe("newRequestId", () => {
  it("matches operationsInboxSendSchema's requestId shape", () => {
    const parsed = operationsInboxSendSchema.safeParse({
      requestId: newRequestId(),
      body: "hello",
      conversationId: "c1",
    });
    expect(parsed.success).toBe(true);
  });

  it("produces a distinct id on every call", () => {
    expect(newRequestId()).not.toBe(newRequestId());
  });
});

// The seven REAL wire bodies `operationsSendFailureResponse` produces
// (src/lib/operations-inbox/failure-response.ts, slice B integration tree,
// read 2026-09-10) — verbatim, never an invented code/sentence. Each row is
// [status, error, code, expected-copy-substring].
const REAL_WIRE_REFUSALS = [
  [403, "Forbidden", "forbidden", /do not have access/],
  [409, "Select an assigned driver or load.", "target_required", /pick a driver/i],
  [404, "The active driver could not be found.", "driver_not_found", /driver could not be found/],
  [404, "Load not found", "load_not_found", /load could not be found/],
  [404, "Conversation not found", "conversation_not_found", /conversation could not be found/],
  [
    409,
    "That driver is not assigned to this load.",
    "assignment_conflict",
    /no longer matches the driver or load/,
  ],
  [
    409,
    "This request ID was already used for another message.",
    "idempotency_collision",
    /already sent/,
  ],
] as const;

describe("describeSendFailure", () => {
  it.each(REAL_WIRE_REFUSALS)(
    "maps the real %i/%s wire body (code present) to friendly copy",
    (status, error, code, expected) => {
      expect(describeSendFailure(status, { error, code })).toMatch(expected);
    }
  );

  it.each(REAL_WIRE_REFUSALS)(
    "maps the real %i/%s wire body by its EXACT error sentence when code is absent (pre-slice-B-code bodies)",
    (status, error, _code, expected) => {
      expect(describeSendFailure(status, { error })).toMatch(expected);
    }
  );

  it("prefers the code over the raw server message when both are present", () => {
    expect(
      describeSendFailure(409, { code: "target_required", error: "raw" })
    ).toBe("Pick a driver, or open an existing conversation, before sending.");
  });

  it("surfaces the server's own sentence on a 400 (no reason code exists for validation errors)", () => {
    expect(describeSendFailure(400, { error: "Message is required." })).toBe("Message is required.");
  });

  it("falls back to generic copy per status when the server sent no message", () => {
    expect(describeSendFailure(400, undefined)).toMatch(/could not be sent/);
    expect(describeSendFailure(403, undefined)).toMatch(/do not have access/);
    expect(describeSendFailure(404, undefined)).toMatch(/could not be found/);
    expect(describeSendFailure(409, undefined)).toMatch(/conflict/);
    expect(describeSendFailure(500, undefined)).toMatch(/server had a problem/);
  });

  it("falls back to a generic offline-ish message for an unknown/null status", () => {
    expect(describeSendFailure(null, undefined)).toMatch(/check your connection/i);
    expect(describeSendFailure(418, undefined)).toMatch(/could not be sent/);
  });
});
