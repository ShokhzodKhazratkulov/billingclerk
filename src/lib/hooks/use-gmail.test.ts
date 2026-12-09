import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestJson: vi.fn(),
  invalidateQueries: vi.fn(),
  setQueriesData: vi.fn(),
  setQueryData: vi.fn(),
  getQueriesData: vi.fn(() => [] as Array<[readonly unknown[], unknown]>),
  cancelQueries: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn((options: unknown) => options),
  useMutation: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({
    invalidateQueries: mocks.invalidateQueries,
    setQueriesData: mocks.setQueriesData,
    setQueryData: mocks.setQueryData,
    getQueriesData: mocks.getQueriesData,
    cancelQueries: mocks.cancelQueries,
  })),
}));
vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import {
  gmailAiKey,
  gmailConnectionsKey,
  gmailLabelsKey,
  gmailSettingsKey,
  gmailThreadsKey,
  useBulkMarkGmailRead,
  useDisconnectGmail,
  useGmailAi,
  useGmailConnections,
  useGmailLabels,
  useGmailSettings,
  useGmailThread,
  useGmailThreadAssist,
  useGmailThreads,
  useMarkGmailThreadViewed,
  useRefreshGmail,
  useSendGmail,
  useSyncGmail,
  useUpdateGmailSettings,
  type GmailSendInput,
  type GmailSettingsPatch,
  type GmailSyncInput,
} from "@/lib/hooks/use-gmail";

interface QueryOptions<T> {
  queryKey: readonly unknown[];
  queryFn: () => Promise<T>;
  enabled: boolean;
  placeholderData?: unknown;
  refetchInterval?: number;
  refetchIntervalInBackground?: boolean;
}

interface MutationOptions<TInput, TResult = unknown> {
  mutationFn: (input: TInput) => Promise<unknown>;
  onSuccess: (result: TResult, input: TInput) => void;
}

interface OptimisticMutationOptions<TInput, TResult = unknown, TContext = unknown> {
  mutationFn: (input: TInput) => Promise<unknown>;
  onMutate: (input: TInput) => Promise<TContext>;
  onError: (error: Error, input: TInput, context: TContext | undefined) => void;
  onSettled: (
    result: TResult | undefined,
    error: Error | null,
    input: TInput
  ) => void;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requestJson.mockResolvedValue({});
});

describe("Gmail React Query hooks", () => {
  it("loads connection summaries with the compose signature preference", async () => {
    const response = {
      configured: true,
      connections: [
        {
          id: "conn-a",
          emailAddress: "dispatch@test.example",
          signatureEnabled: false,
        },
      ],
    };
    mocks.requestJson.mockResolvedValueOnce(response);
    const connections =
      useGmailConnections() as unknown as QueryOptions<typeof response>;

    expect(connections.queryKey).toEqual(gmailConnectionsKey);
    await expect(connections.queryFn()).resolves.toEqual(response);
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/gmail/connections");
  });

  it("disables account-scoped reads until a connection exists and encodes detail IDs", async () => {
    const labels = useGmailLabels(null) as unknown as QueryOptions<unknown>;
    expect(labels.queryKey).toEqual([...gmailLabelsKey, null]);
    expect(labels.enabled).toBe(false);

    const detail = useGmailThread(
      "connection/with space",
      "thread/with space"
    ) as unknown as QueryOptions<unknown>;
    expect(detail.enabled).toBe(true);
    await detail.queryFn();
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/gmail/threads/thread%2Fwith%20space?connectionId=connection%2Fwith%20space"
    );
  });

  it("builds stable mailbox keys without carrying rows across filters", async () => {
    const query = useGmailThreads({
      connectionId: "conn-a",
      labelId: "BillingClerk/Billing",
      query: "from:broker@test.example",
      pageToken: "page+1",
    }) as unknown as QueryOptions<unknown>;

    expect(query.queryKey).toEqual([
      ...gmailThreadsKey,
      "conn-a",
      "BillingClerk/Billing",
      "from:broker@test.example",
      "page+1",
    ]);
    expect(query.placeholderData).toBeUndefined();
    expect(query.refetchInterval).toBe(60_000);
    expect(query.refetchIntervalInBackground).toBe(false);
    await query.queryFn();
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/gmail/threads?connectionId=conn-a&labelId=BillingClerk%2FBilling&q=from%3Abroker%40test.example&pageToken=page%2B1"
    );
  });

  it("sends a JSON compose payload and invalidates every dependent cache", async () => {
    const mutation = useSendGmail() as unknown as MutationOptions<GmailSendInput>;
    const input: GmailSendInput = {
      connectionId: "conn-a",
      requestId: "155ad9b4-3a84-4eb1-9164-6f28ef5a8f59",
      mode: "New",
      to: ["broker@test.example"],
      cc: [],
      subject: "Status",
      body: "Delivered",
      bodyHtml: "<strong>Delivered</strong>",
      includeSignature: true,
      confirmed: false,
    };
    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/gmail/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    mutation.onSuccess({}, input);
    expect(mocks.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: gmailConnectionsKey }],
      [{ queryKey: gmailThreadsKey }],
      [{ queryKey: gmailLabelsKey }],
      [{ queryKey: gmailAiKey }],
    ]);
  });

  it("uses browser-owned multipart boundaries and repeated file fields", async () => {
    const mutation = useSendGmail() as unknown as MutationOptions<GmailSendInput>;
    const fileA = new File(["one"], "pod.pdf", { type: "application/pdf" });
    const fileB = new File(["two"], "photo.jpg", { type: "image/jpeg" });
    await mutation.mutationFn({
      connectionId: "conn-a",
      requestId: "155ad9b4-3a84-4eb1-9164-6f28ef5a8f59",
      mode: "Reply",
      to: ["broker@test.example"],
      cc: [],
      subject: "Re: Status",
      body: "Attached",
      includeSignature: false,
      confirmed: true,
      attachments: [fileA, fileB],
    });

    const [, init] = mocks.requestJson.mock.calls.at(-1) as [
      string,
      RequestInit,
    ];
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.getAll("file")).toEqual([fileA, fileB]);
    expect(JSON.parse(String(form.get("payload")))).toMatchObject({
      connectionId: "conn-a",
      mode: "Reply",
      body: "Attached",
    });
    expect(String(form.get("payload"))).not.toContain("attachments");
  });

  it("syncs an optional date range and disconnect revalidates all mailbox state", async () => {
    const sync = useSyncGmail() as unknown as MutationOptions<GmailSyncInput>;
    const range = {
      connectionId: "conn-a",
      from: "2026-07-01",
      to: "2026-07-19",
      continuation: "opaque-page-11",
    };
    await sync.mutationFn(range);
    expect(mocks.requestJson).toHaveBeenLastCalledWith("/api/gmail/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(range),
    });
    sync.onSuccess({}, range);

    vi.clearAllMocks();
    const disconnect = useDisconnectGmail() as unknown as MutationOptions<string>;
    await disconnect.mutationFn("conn/space");
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/connections/conn%2Fspace",
      { method: "DELETE" }
    );
    disconnect.onSuccess({}, "conn/space");
    expect(mocks.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: gmailConnectionsKey }],
      [{ queryKey: gmailThreadsKey }],
      [{ queryKey: gmailLabelsKey }],
      [{ queryKey: gmailSettingsKey }],
      [{ queryKey: gmailAiKey }],
    ]);
  });

  it("optimistically flips a viewed thread's unread flag and rolls back on error", async () => {
    const cachedPage = {
      threads: [
        { id: "thread-a", subject: "A", from: "a@test.example", snippet: "", date: null, labelIds: [], messageCount: 1, unread: true, category: null },
        { id: "thread-b", subject: "B", from: "b@test.example", snippet: "", date: null, labelIds: [], messageCount: 1, unread: true, category: null },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
      failedThreadCount: 0,
    };
    const queryKey = [...gmailThreadsKey, "conn-a", "INBOX", "", null];
    mocks.getQueriesData.mockReturnValue([[queryKey, cachedPage]]);

    const viewed = useMarkGmailThreadViewed() as unknown as OptimisticMutationOptions<
      { connectionId: string; threadId: string },
      { recorded: number; markedRead: boolean },
      { previous: Array<[readonly unknown[], unknown]> }
    >;
    const input = { connectionId: "conn-a", threadId: "thread-a" };
    await viewed.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/threads/viewed",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(input),
      })
    );

    // onMutate: cancels in-flight refetches for THIS connection's thread-list
    // queries, snapshots them, then writes the optimistic flag flip through the
    // SAME partial key ([...gmailThreadsKey, connectionId]) the eventual
    // invalidate uses (C-4 — no literal key duplication).
    const filter = { queryKey: [...gmailThreadsKey, "conn-a"] };
    const context = await viewed.onMutate(input);
    expect(mocks.cancelQueries).toHaveBeenCalledWith(filter);
    expect(mocks.getQueriesData).toHaveBeenCalledWith(filter);
    expect(mocks.setQueriesData).toHaveBeenCalledWith(filter, expect.any(Function));
    const [, updater] = mocks.setQueriesData.mock.calls.at(-1) as [
      unknown,
      (page: typeof cachedPage) => typeof cachedPage,
    ];
    const optimisticPage = updater(cachedPage);
    expect(optimisticPage.threads.find((t) => t.id === "thread-a")?.unread).toBe(false);
    expect(optimisticPage.threads.find((t) => t.id === "thread-b")?.unread).toBe(true);
    expect(context).toEqual({ previous: [[queryKey, cachedPage]] });

    // onError: restores every snapshotted page verbatim.
    viewed.onError(new Error("boom"), input, context);
    expect(mocks.setQueryData).toHaveBeenCalledWith(queryKey, cachedPage);

    // onSettled: still invalidates every affected key (fires on both outcomes).
    viewed.onSettled({ recorded: 1, markedRead: true }, null, input);
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: [...gmailThreadsKey, "conn-a"],
    });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: [...gmailThreadsKey, "detail", "conn-a", "thread-a"],
    });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: gmailLabelsKey,
    });
  });

  it("optimistically flips every selected thread on bulk read and rolls back on error", async () => {
    const cachedPage = {
      threads: [
        { id: "thread-a", subject: "A", from: "a@test.example", snippet: "", date: null, labelIds: [], messageCount: 1, unread: true, category: null },
        { id: "thread-b", subject: "B", from: "b@test.example", snippet: "", date: null, labelIds: [], messageCount: 1, unread: true, category: null },
        { id: "thread-c", subject: "C", from: "c@test.example", snippet: "", date: null, labelIds: [], messageCount: 1, unread: true, category: null },
      ],
      nextPageToken: null,
      resultSizeEstimate: 3,
      failedThreadCount: 0,
    };
    const queryKey = [...gmailThreadsKey, "conn-a", "INBOX", "", null];
    mocks.getQueriesData.mockReturnValue([[queryKey, cachedPage]]);

    const bulk = useBulkMarkGmailRead() as unknown as OptimisticMutationOptions<
      { connectionId: string; threadIds: string[] },
      { succeeded: number; failed: number },
      { previous: Array<[readonly unknown[], unknown]> }
    >;
    const input = { connectionId: "conn-a", threadIds: ["thread-a", "thread-b"] };
    await bulk.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/threads/bulk-read",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(input),
      })
    );

    const filter = { queryKey: [...gmailThreadsKey, "conn-a"] };
    const context = await bulk.onMutate(input);
    expect(mocks.cancelQueries).toHaveBeenCalledWith(filter);
    const [, updater] = mocks.setQueriesData.mock.calls.at(-1) as [
      unknown,
      (page: typeof cachedPage) => typeof cachedPage,
    ];
    const optimisticPage = updater(cachedPage);
    expect(optimisticPage.threads.find((t) => t.id === "thread-a")?.unread).toBe(false);
    expect(optimisticPage.threads.find((t) => t.id === "thread-b")?.unread).toBe(false);
    expect(optimisticPage.threads.find((t) => t.id === "thread-c")?.unread).toBe(true);
    expect(context).toEqual({ previous: [[queryKey, cachedPage]] });

    bulk.onError(new Error("boom"), input, context);
    expect(mocks.setQueryData).toHaveBeenCalledWith(queryKey, cachedPage);

    bulk.onSettled(undefined, null, input);
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: gmailConnectionsKey,
    });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: gmailThreadsKey,
    });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: gmailLabelsKey,
    });
  });

  it("uses a cached automatic assist query and a typed AI mutation endpoint", async () => {
    mocks.requestJson.mockResolvedValueOnce({
      action: "thread-assist",
      result: { summary: "Summary", suggestions: [] },
    });
    const assist = useGmailThreadAssist(
      "conn-a",
      "thread-a",
      "message-revision-a"
    ) as unknown as QueryOptions<unknown>;
    expect(assist.queryKey).toEqual([
      ...gmailAiKey,
      "thread-assist",
      "conn-a",
      "thread-a",
      "message-revision-a",
    ]);
    await assist.queryFn();
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/ai",
      expect.objectContaining({
        body: JSON.stringify({
          connectionId: "conn-a",
          action: "thread-assist",
          threadId: "thread-a",
        }),
      })
    );

    const ai = useGmailAi() as unknown as MutationOptions<{
      connectionId: string;
      action: "dialogue";
      threadId: string;
      prompt: string;
    }>;
    await ai.mutationFn({
      connectionId: "conn-a",
      action: "dialogue",
      threadId: "thread-a",
      prompt: "What is due?",
    });
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/ai",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("refreshes AI output alongside mailbox data", async () => {
    const refresh = useRefreshGmail();
    await refresh();
    expect(mocks.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: gmailConnectionsKey }],
      [{ queryKey: gmailThreadsKey }],
      [{ queryKey: gmailLabelsKey }],
      [{ queryKey: gmailAiKey }],
    ]);
  });

  it("loads and version-patches inbox settings with full cache invalidation", async () => {
    const settings = useGmailSettings(
      "conn/space"
    ) as unknown as QueryOptions<unknown>;
    await settings.queryFn();
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/connections/conn%2Fspace/settings"
    );

    const update = useUpdateGmailSettings() as unknown as MutationOptions<{
      connectionId: string;
      patch: GmailSettingsPatch;
    }>;
    const patch: GmailSettingsPatch = {
      settingsVersion: 2,
      accessMode: "Roles",
      roleGrants: ["dispatcher"],
      userGrants: [],
      signatureHtml: "<p>Dispatch</p>",
      signatureEnabled: true,
      signatureOnNew: true,
      signatureOnReply: true,
      intakeMode: "AllExcept",
      intakeLabelIds: ["CATEGORY_PROMOTIONS"],
      sendConfirmationMode: "Replies",
      replyCcMode: "Ask",
    };
    const input = { connectionId: "conn-a", patch };
    await update.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenLastCalledWith(
      "/api/gmail/connections/conn-a/settings",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify(patch) })
    );
    update.onSuccess({}, input);
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: gmailSettingsKey,
    });
  });
});
