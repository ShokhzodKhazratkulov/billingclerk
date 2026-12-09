"use client";

/**
 * Client-only Gmail workspace data layer. All secrets and Google calls stay
 * behind /api/gmail/*; this module imports client-safe DTOs only (C-8).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";
import type {
  GmailAccessMode,
  GmailAiActionResult,
  GmailConnectionSummary,
  GmailIntakeMode,
  GmailLabelSummary,
  GmailReplyCcMode,
  GmailSendMode,
  GmailSendConfirmationMode,
  GmailSyncResult,
  GmailThreadAssist,
  GmailThreadDetail,
  GmailThreadPage,
} from "@/lib/gmail/types";

export const gmailConnectionsKey = ["gmail-connections"] as const;
export const gmailLabelsKey = ["gmail-labels"] as const;
export const gmailThreadsKey = ["gmail-threads"] as const;
export const gmailAiKey = ["gmail-ai"] as const;
export const gmailSettingsKey = ["gmail-settings"] as const;
const MAILBOX_VIEW_REFRESH_MS = 60_000;
const MAILBOX_METADATA_REFRESH_MS = 5 * 60_000;

interface ConnectionResponse {
  configured: boolean;
  connections: GmailConnectionSummary[];
}

export interface GmailConnectionSettings {
  connectionId: string;
  emailAddress: string;
  accessMode: GmailAccessMode;
  roleGrants: string[];
  userGrants: string[];
  signatureHtml: string | null;
  signatureText: string | null;
  signatureEnabled: boolean;
  signatureOnNew: boolean;
  signatureOnReply: boolean;
  intakeMode: GmailIntakeMode;
  intakeLabelIds: string[];
  sendConfirmationMode: GmailSendConfirmationMode;
  replyCcMode: GmailReplyCcMode;
  settingsVersion: number;
  eligibleUsers?: GmailMemberOption[];
}

export interface GmailMemberOption {
  id: string;
  role?: string;
  status?: string;
  userId?: string;
  user?: { email?: string | null; name?: string | null } | null;
  email?: string | null;
  name?: string | null;
}

export interface GmailSettingsPatch {
  settingsVersion: number;
  accessMode: GmailAccessMode;
  roleGrants: string[];
  userGrants: string[];
  signatureHtml: string | null;
  signatureEnabled: boolean;
  signatureOnNew: boolean;
  signatureOnReply: boolean;
  intakeMode: GmailIntakeMode;
  intakeLabelIds: string[];
  sendConfirmationMode: GmailSendConfirmationMode;
  replyCcMode: GmailReplyCcMode;
}

export function useGmailConnections() {
  return useQuery<ConnectionResponse>({
    queryKey: gmailConnectionsKey,
    queryFn: () => requestJson<ConnectionResponse>("/api/gmail/connections"),
    staleTime: 30_000,
    refetchInterval: MAILBOX_METADATA_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export function useGmailLabels(connectionId: string | null) {
  return useQuery<GmailLabelSummary[]>({
    queryKey: [...gmailLabelsKey, connectionId],
    queryFn: () =>
      requestJson<GmailLabelSummary[]>(
        `/api/gmail/labels?connectionId=${encodeURIComponent(connectionId ?? "")}`
      ),
    enabled: Boolean(connectionId),
    staleTime: 30_000,
    refetchInterval: MAILBOX_METADATA_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export function useGmailThreads(args: {
  connectionId: string | null;
  labelId: string | null;
  query: string;
  pageToken?: string | null;
}) {
  return useQuery<GmailThreadPage>({
    queryKey: [
      ...gmailThreadsKey,
      args.connectionId,
      args.labelId,
      args.query,
      args.pageToken ?? null,
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        connectionId: args.connectionId ?? "",
      });
      if (args.labelId) params.set("labelId", args.labelId);
      if (args.query) params.set("q", args.query);
      if (args.pageToken) params.set("pageToken", args.pageToken);
      return requestJson<GmailThreadPage>(
        `/api/gmail/threads?${params.toString()}`
      );
    },
    enabled: Boolean(args.connectionId),
    staleTime: 15_000,
    refetchInterval: MAILBOX_VIEW_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export function useGmailThread(
  connectionId: string | null,
  threadId: string | null
) {
  return useQuery<GmailThreadDetail>({
    queryKey: [...gmailThreadsKey, "detail", connectionId, threadId],
    queryFn: () =>
      requestJson<GmailThreadDetail>(
        `/api/gmail/threads/${encodeURIComponent(threadId ?? "")}?connectionId=${encodeURIComponent(connectionId ?? "")}`
      ),
    enabled: Boolean(connectionId && threadId),
    staleTime: 15_000,
    refetchInterval: MAILBOX_VIEW_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export interface GmailSendInput {
  connectionId: string;
  requestId: string;
  mode: GmailSendMode;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  bodyHtml?: string;
  includeSignature: boolean;
  confirmed: boolean;
  attachments?: File[];
  threadId?: string;
  inReplyTo?: string;
  references?: string;
}

export type GmailSendResult =
  | { status: "sent"; id: string; threadId: string }
  | { status: "unknown" };

function sendPayload(input: GmailSendInput): Omit<GmailSendInput, "attachments"> {
  const { attachments, ...payload } = input;
  void attachments;
  return payload;
}

export function useSendGmail() {
  const queryClient = useQueryClient();
  return useMutation<GmailSendResult, Error, GmailSendInput>({
    mutationFn: (input) => {
      const payload = sendPayload(input);
      if (input.attachments?.length) {
        const form = new FormData();
        form.set("payload", JSON.stringify(payload));
        for (const file of input.attachments) form.append("file", file);
        return requestJson<GmailSendResult>("/api/gmail/send", {
          method: "POST",
          body: form,
        });
      }
      return requestJson<GmailSendResult>("/api/gmail/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gmailConnectionsKey });
      queryClient.invalidateQueries({ queryKey: gmailThreadsKey });
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey });
      queryClient.invalidateQueries({ queryKey: gmailAiKey });
    },
  });
}

export interface GmailSyncInput {
  connectionId: string;
  from?: string;
  to?: string;
  continuation?: string;
}

export function useSyncGmail() {
  const queryClient = useQueryClient();
  return useMutation<GmailSyncResult, Error, GmailSyncInput>({
    mutationFn: (input) =>
      requestJson<GmailSyncResult>("/api/gmail/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gmailConnectionsKey });
      queryClient.invalidateQueries({ queryKey: gmailThreadsKey });
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey });
      queryClient.invalidateQueries({ queryKey: gmailAiKey });
    },
  });
}

export function useDisconnectGmail() {
  const queryClient = useQueryClient();
  return useMutation<{ ok: true }, Error, string>({
    mutationFn: (connectionId) =>
      requestJson<{ ok: true }>(
        `/api/gmail/connections/${encodeURIComponent(connectionId)}`,
        { method: "DELETE" }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gmailConnectionsKey });
      queryClient.invalidateQueries({ queryKey: gmailThreadsKey });
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey });
      queryClient.invalidateQueries({ queryKey: gmailSettingsKey });
      queryClient.invalidateQueries({ queryKey: gmailAiKey });
    },
  });
}

/** Flip `unread` false on every thread-list page cached for this connection
 *  (all label/query/pageToken variants — same partial-key match the mutations
 *  already use for invalidation, so an optimistic write can't miss a cached
 *  view the eventual invalidate would have refreshed). Shared by both mark-read
 *  mutations below so their optimistic write + rollback stay byte-identical. */
function markThreadsRead(
  page: GmailThreadPage,
  ids: ReadonlySet<string>
): GmailThreadPage {
  return {
    ...page,
    threads: page.threads.map((thread) =>
      ids.has(thread.id) ? { ...thread, unread: false } : thread
    ),
  };
}

export function useMarkGmailThreadViewed() {
  const queryClient = useQueryClient();
  return useMutation<
    { recorded: number; markedRead: boolean },
    Error,
    { connectionId: string; threadId: string },
    { previous: Array<[readonly unknown[], GmailThreadPage | undefined]> }
  >({
    mutationFn: (input) =>
      requestJson("/api/gmail/threads/viewed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    // Optimistic: flip the thread's bold/unread state immediately so it
    // doesn't sit bold until the round-trip + refetch — same query-key filter
    // ([...gmailThreadsKey, connectionId], every label/query/page variant for
    // this connection) the settled invalidate below already targets, so no
    // literal key duplication (C-4).
    onMutate: async (input) => {
      const filter = { queryKey: [...gmailThreadsKey, input.connectionId] };
      await queryClient.cancelQueries(filter);
      const previous =
        queryClient.getQueriesData<GmailThreadPage>(filter);
      queryClient.setQueriesData<GmailThreadPage>(filter, (page) =>
        page ? markThreadsRead(page, new Set([input.threadId])) : page
      );
      return { previous };
    },
    onError: (_error, _input, context) => {
      // Restore every snapshotted page exactly as it was — a sibling thread's
      // independent optimistic write made after this snapshot is still
      // clobbered here (single-thread mutation, no per-row scoping needed).
      for (const [queryKey, data] of context?.previous ?? []) {
        queryClient.setQueryData(queryKey, data);
      }
    },
    onSettled: (_result, _error, input) => {
      queryClient.invalidateQueries({
        queryKey: [...gmailThreadsKey, input.connectionId],
      });
      queryClient.invalidateQueries({
        queryKey: [
          ...gmailThreadsKey,
          "detail",
          input.connectionId,
          input.threadId,
        ],
      });
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey });
    },
  });
}

export function useBulkMarkGmailRead() {
  const queryClient = useQueryClient();
  return useMutation<
    { succeeded: number; failed: number },
    Error,
    { connectionId: string; threadIds: string[] },
    { previous: Array<[readonly unknown[], GmailThreadPage | undefined]> }
  >({
    mutationFn: (input) =>
      requestJson("/api/gmail/threads/bulk-read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    // Optimistic: flip every selected thread's unread flag immediately across
    // every cached page for this connection (same partial key the settled
    // invalidate below targets — C-4, no literal key duplication).
    onMutate: async (input) => {
      const filter = { queryKey: [...gmailThreadsKey, input.connectionId] };
      await queryClient.cancelQueries(filter);
      const previous =
        queryClient.getQueriesData<GmailThreadPage>(filter);
      const ids = new Set(input.threadIds);
      queryClient.setQueriesData<GmailThreadPage>(filter, (page) =>
        page ? markThreadsRead(page, ids) : page
      );
      return { previous };
    },
    onError: (_error, _input, context) => {
      for (const [queryKey, data] of context?.previous ?? []) {
        queryClient.setQueryData(queryKey, data);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: gmailConnectionsKey });
      queryClient.invalidateQueries({ queryKey: gmailThreadsKey });
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey });
    },
  });
}

export type GmailAiInput =
  | {
      connectionId: string;
      action: "thread-assist" | "analyze" | "customer-update";
      threadId: string;
    }
  | {
      connectionId: string;
      action: "dialogue";
      threadId: string;
      prompt: string;
    }
  | {
      connectionId: string;
      action: "document-audit";
      messageId: string;
      attachmentId: string;
    }
  | {
      connectionId: string;
      action: "polish";
      subject?: string;
      body: string;
      tone: "concise" | "professional" | "warm";
    };

function requestGmailAi(input: GmailAiInput): Promise<GmailAiActionResult> {
  return requestJson<GmailAiActionResult>("/api/gmail/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function useGmailThreadAssist(
  connectionId: string | null,
  threadId: string | null,
  threadRevision: string | null
) {
  return useQuery<GmailThreadAssist>({
    queryKey: [
      ...gmailAiKey,
      "thread-assist",
      connectionId,
      threadId,
      threadRevision,
    ],
    queryFn: async () => {
      const response = await requestGmailAi({
        connectionId: connectionId ?? "",
        action: "thread-assist",
        threadId: threadId ?? "",
      });
      if (response.action !== "thread-assist") {
        throw new Error("Email AI returned an unexpected response.");
      }
      return response.result;
    },
    enabled: Boolean(connectionId && threadId && threadRevision),
    staleTime: 30 * 60_000,
    retry: false,
  });
}

export function useGmailAi() {
  return useMutation<GmailAiActionResult, Error, GmailAiInput>({
    mutationFn: requestGmailAi,
  });
}

export function useGmailSettings(
  connectionId: string | null,
  enabled = true
) {
  return useQuery<GmailConnectionSettings>({
    queryKey: [...gmailSettingsKey, connectionId],
    queryFn: () =>
      requestJson<GmailConnectionSettings>(
        `/api/gmail/connections/${encodeURIComponent(connectionId ?? "")}/settings`
      ),
    enabled: Boolean(connectionId && enabled),
    staleTime: 30_000,
  });
}

export function useUpdateGmailSettings() {
  const queryClient = useQueryClient();
  return useMutation<
    GmailConnectionSettings,
    Error,
    { connectionId: string; patch: GmailSettingsPatch }
  >({
    mutationFn: ({ connectionId, patch }) =>
      requestJson<GmailConnectionSettings>(
        `/api/gmail/connections/${encodeURIComponent(connectionId)}/settings`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: gmailConnectionsKey });
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey });
      queryClient.invalidateQueries({ queryKey: gmailThreadsKey });
      queryClient.invalidateQueries({ queryKey: gmailSettingsKey });
      queryClient.invalidateQueries({ queryKey: gmailAiKey });
    },
  });
}

export function useRefreshGmail() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: gmailConnectionsKey }),
      queryClient.invalidateQueries({ queryKey: gmailThreadsKey }),
      queryClient.invalidateQueries({ queryKey: gmailLabelsKey }),
      queryClient.invalidateQueries({ queryKey: gmailAiKey }),
    ]);
}
