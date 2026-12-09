import { describe, expect, it } from "vitest";
import {
  operationsInboxInvalidationTable,
  operationsInboxKey,
  operationsInboxListKey,
  operationsInboxThreadKey,
  operationsInboxUnreadKey,
} from "./use-operations-inbox";

describe("operationsInboxInvalidationTable (C-4)", () => {
  it("a successful send invalidates the list, the sent thread, and the unread badge", () => {
    expect(operationsInboxInvalidationTable.sendMessage).toEqual(["list", "thread", "unread"]);
  });

  it("marking a thread read invalidates the list, the thread itself, and the unread badge", () => {
    // "thread" added 2026-09-10 (review finding): without it, the thread's
    // own cached unreadCount does not refresh to 0 until its own poll
    // catches up, widening the window for the read-through dedupe key to
    // collide with a later burst.
    expect(operationsInboxInvalidationTable.markRead).toEqual(["list", "thread", "unread"]);
  });
});

describe("operations-inbox query keys", () => {
  it("nests list/thread/unread under the shared root", () => {
    expect(operationsInboxListKey()).toEqual([...operationsInboxKey, "list"]);
    expect(operationsInboxThreadKey("c1")).toEqual([...operationsInboxKey, "thread", "c1"]);
    expect(operationsInboxUnreadKey).toEqual([...operationsInboxKey, "unread"]);
  });

  it("keys two different conversations' threads differently", () => {
    expect(operationsInboxThreadKey("c1")).not.toEqual(operationsInboxThreadKey("c2"));
  });
});
