"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { CaretLeft, Envelope, GearSix, Robot, WarningCircle } from "@/components/kit/icons";
import { Skeleton, Tag } from "antd";
import { toast } from "@/components/kit/toast";
import { AppShell } from "@/components/kit/app-shell";
import { EmailAccountMenu } from "@/components/email/email-account-menu";
import type { GmailComposeDraft } from "@/components/email/email-compose-dialog";
import type { ComposeSession } from "@/components/email/email-compose-session";
import { gmailSignatureDefault } from "@/components/email/email-compose-preferences";
import { GmailClassificationHealth } from "@/components/email/gmail-classification-health";
import { GmailMailboxHealthNotice } from "@/components/email/gmail-mailbox-health-notice";
import { EmailRefreshWarning } from "@/components/email/email-refresh-warning";
import { EmailSidebar } from "@/components/email/email-sidebar";
import { EmailThreadList } from "@/components/email/email-thread-list";
import {
  EmailThreadDetail,
  friendlyEmailDate,
} from "@/components/email/email-thread-pane";
import { EmailToolbar } from "@/components/email/email-toolbar";
import { useEmailConversationFocus } from "@/components/email/use-email-conversation-focus";
import {
  useEmailUrlSync,
  type EmailAppliedSearch,
  type EmailUrlHydration,
} from "@/components/email/email-url-state";
import { EmptyState } from "@/components/empty-state";
import { KitButton } from "@/components/kit/button";
import { PageHeader } from "@/components/kit/page-header";
import {
  useBulkMarkGmailRead,
  useGmailConnections,
  useGmailLabels,
  useGmailThreads,
  useRefreshGmail,
} from "@/lib/hooks/use-gmail";
import { useMe } from "@/lib/hooks/use-me";
import { buildGmailSearchQuery } from "@/lib/gmail/search-query";
import {
  GMAIL_CONNECTION_STATUSES,
  GMAIL_LABEL_PREFIX,
  GMAIL_MANAGE_ROLES,
  type GmailConnectionSummary,
} from "@/lib/gmail/types";
import { cn } from "@/lib/utils";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

const EmailComposeDialog = dynamic(() => import("@/components/email/email-compose-dialog").then((m) => m.EmailComposeDialog));
const EmailSyncDialog = dynamic(() => import("@/components/email/email-sync-dialog").then((m) => m.EmailSyncDialog));

const MOBILE_SYSTEM_LABELS = new Set(["INBOX", "SENT", "TRASH"]);

function oauthToast() {
  const url = new URL(window.location.href);
  const result = url.searchParams.get("gmail");
  if (!result) return;
  if (result === "connected") toast.success("Gmail account connected.");
  else if (result === "already_connected") {
    toast.error("That Gmail account is already connected to another company.");
  } else {
    toast.error("Gmail connection was not completed. Please try again.");
  }
  url.searchParams.delete("gmail");
  window.history.replaceState(
    window.history.state,
    "",
    `${url.pathname}${url.search}${url.hash}`
  );
}

function usableConnection(
  connections: GmailConnectionSummary[],
  preferredId: string | null
): GmailConnectionSummary | null {
  return (
    connections.find((item) => item.id === preferredId) ??
    connections.find(
      (item) =>
        item.canView && item.status === GMAIL_CONNECTION_STATUSES.ACTIVE
    ) ??
    connections.find((item) => item.canView) ??
    connections[0] ??
    null
  );
}

export function EmailWorkspace() {
  const connectionsQuery = useGmailConnections();
  const { data: me } = useMe();
  const [preferredConnectionId, setPreferredConnectionId] =
    useState<string | null>(null);
  const [labelId, setLabelId] = useState("INBOX");
  const [searchInput, setSearchInput] = useState("");
  const [exactMatch, setExactMatch] = useState(false);
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState<string>();
  const [query, setQuery] = useState("");
  const [appliedSearch, setAppliedSearch] = useState<EmailAppliedSearch>({
    text: "",
    exactMatch: false,
  });
  const [pageTokens, setPageTokens] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<{
    connectionId: string;
    threadId: string;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [compose, setCompose] = useState<ComposeSession | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [splitView, setSplitView] = useState(true);
  const [syncOpen, setSyncOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const bulkRead = useBulkMarkGmailRead();
  const refreshGmail = useRefreshGmail();

  const connections = useMemo(
    () => connectionsQuery.data?.connections ?? [],
    [connectionsQuery.data?.connections]
  );
  const connection = usableConnection(connections, preferredConnectionId);
  const connectionId =
    connection?.canView &&
    connection.status === GMAIL_CONNECTION_STATUSES.ACTIVE
      ? connection.id
      : null;
  const labels = useGmailLabels(connectionId);
  const pageToken = pageTokens.at(-1) ?? null;
  const threads = useGmailThreads({
    connectionId,
    labelId,
    query,
    pageToken,
  });
  const selectedThreadId =
    selected?.connectionId === connectionId ? selected.threadId : null;
  const {
    conversationRegionRef,
    rememberThreadTrigger,
    requestThreadFocusRestore,
  } = useEmailConversationFocus(selectedThreadId);
  const canManageOrg =
    me != null && GMAIL_MANAGE_ROLES.some((role) => role === me.role);
  const mobileLabels = useMemo(
    () =>
      (labels.data ?? []).filter(
        (label) =>
          MOBILE_SYSTEM_LABELS.has(label.id) ||
          (label.type === "user" &&
            label.name.startsWith(GMAIL_LABEL_PREFIX))
      ),
    [labels.data]
  );

  useEffect(oauthToast, []);
  const hydrateUrl = useCallback((state: EmailUrlHydration) => {
    setPreferredConnectionId(state.accountId);
    setLabelId(state.labelId);
    setSearchInput(state.search.text);
    setExactMatch(state.search.exactMatch);
    setFrom(state.search.from);
    setTo(state.search.to);
    setAppliedSearch(state.search);
    setQuery(
      buildGmailSearchQuery({
        query: state.search.text,
        exactMatch: state.search.exactMatch,
        from: state.search.from,
        to: state.search.to,
      })
    );
    setPageTokens(state.pageTokens);
    setSelected(
      state.accountId && state.threadId
        ? { connectionId: state.accountId, threadId: state.threadId }
        : null
    );
    setSelectedIds(new Set());
    setSplitView(state.splitView);
  }, []);
  const { pushNextState, replaceNextState } = useEmailUrlSync({
    snapshot: {
      accountId: connection?.id ?? null,
      labelId,
      search: appliedSearch,
      pageTokens,
      threadId: selectedThreadId,
      splitView,
    },
    onHydrate: hydrateUrl,
    enabled: connectionsQuery.data !== undefined,
  });

  const resetMailbox = () => {
    setPageTokens([null]);
    setSelected(null);
    setSelectedIds(new Set());
  };
  const chooseLabel = (next: string) => {
    if (next === labelId && !selectedThreadId && pageTokens.length === 1) {
      setSelectedIds(new Set());
      return;
    }
    pushNextState();
    setLabelId(next);
    resetMailbox();
  };
  const chooseConnection = (id: string) => {
    pushNextState();
    setPreferredConnectionId(id);
    setLabelId("INBOX");
    setSearchInput("");
    setQuery("");
    setExactMatch(false);
    setFrom(undefined);
    setTo(undefined);
    setAppliedSearch({ text: "", exactMatch: false });
    resetMailbox();
  };
  const openCompose = (draft: GmailComposeDraft) => {
    if (!connectionId || !connection?.canSend) return;
    setCompose({
      id: Date.now(),
      connectionId,
      accountEmail: connection.emailAddress,
      signatureEnabled: gmailSignatureDefault(
        connection,
        draft.mode ?? "New"
      ),
      sendConfirmationMode: connection.sendConfirmationMode,
      draft,
    });
  };
  const applySearch = () => {
    pushNextState();
    setQuery(
      buildGmailSearchQuery({
        query: searchInput,
        exactMatch,
        from,
        to,
      })
    );
    setAppliedSearch({ text: searchInput, exactMatch, from, to });
    resetMailbox();
  };
  const clearSearch = () => {
    pushNextState();
    setSearchInput("");
    setExactMatch(false);
    setFrom(undefined);
    setTo(undefined);
    setQuery("");
    setAppliedSearch({ text: "", exactMatch: false });
    resetMailbox();
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshGmail();
    } finally {
      setRefreshing(false);
    }
  };
  const markSelectedRead = () => {
    if (!connectionId || selectedIds.size === 0) return;
    bulkRead.mutate(
      { connectionId, threadIds: [...selectedIds] },
      {
        onSuccess: (result) => {
          setSelectedIds(new Set());
          const summary = `${result.succeeded} conversation${result.succeeded === 1 ? "" : "s"} marked as read.`;
          if (result.failed > 0) {
            toast.warning(`${summary} ${result.failed} could not be updated.`);
          } else {
            toast.success(summary);
          }
        },
        onError: (error) => toast.error(error.message),
      }
    );
  };

  const mailbox = (() => {
    if (connectionsQuery.isPending && !connectionsQuery.data) {
      return <Skeleton.Node active style={{ height: "70vh", width: "100%" }} />;
    }
    if (!connectionsQuery.data) {
      return (
        <EmptyState
          icon={WarningCircle}
          title="Could not load Gmail"
          description={
            connectionsQuery.error?.message ?? "Try loading Gmail again."
          }
          action={
            <KitButton variant="outline" onClick={() => void connectionsQuery.refetch()}>
              Retry
            </KitButton>
          }
          variant="card"
        />
      );
    }
    if (!connectionsQuery.data.configured) {
      return (
        <EmptyState
          icon={GearSix}
          title="Gmail needs administrator setup"
          description="Complete the one-time Gmail OAuth and Pub/Sub setup in Vercel, then return here to connect an account."
          variant="card"
        />
      );
    }
    if (connections.length === 0) {
      return (
        <EmptyState
          icon={Envelope}
          title={`Bring Gmail into ${HAULSPAN_IDENTITY.webProductName}`}
          description={
            canManageOrg
              ? "Connect a company Gmail account to read, send, and let AI organize incoming freight email for your team."
              : "Ask an organization owner or admin to connect a company Gmail account."
          }
          action={
            canManageOrg ? (
              <KitButton href="/api/gmail/connect">
                <Envelope aria-hidden="true" />
                Connect Gmail
              </KitButton>
            ) : undefined
          }
          variant="card"
        />
      );
    }
    if (!connectionId || !connection) {
      return (
        <EmptyState
          icon={WarningCircle}
          title={connection?.canView === false ? "This inbox is private" : "This account needs to be reconnected"}
          description={
            connection?.canView === false
              ? "Ask the inbox owner to grant your role or user access."
              : "Google access has expired or was revoked. Reconnect it to resume email and AI labeling."
          }
          action={
            connection?.canManage ? (
              <KitButton href="/api/gmail/connect">Reconnect Gmail</KitButton>
            ) : undefined
          }
          variant="card"
        />
      );
    }

    const visibleThreads = threads.data?.threads ?? [];
    return (
      <div className="flex h-[clamp(42rem,76vh,64rem)] min-h-0 overflow-hidden rounded-xl border border-border-strong bg-card shadow-raised">
        <EmailSidebar
          collapsed={sidebarCollapsed}
          labelId={labelId}
          labels={labels.data ?? []}
          canSend={connection.canSend}
          onToggle={() => setSidebarCollapsed((value) => !value)}
          onCompose={() => openCompose({ mode: "New" })}
          onChooseLabel={chooseLabel}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <EmailToolbar
            labelId={labelId}
            labels={mobileLabels}
            searchInput={searchInput}
            exactMatch={exactMatch}
            from={from}
            to={to}
            splitView={splitView}
            selectedCount={selectedIds.size}
            canCompose={connection.canSend}
            canSync={connection.canManage}
            refreshing={refreshing}
            markingRead={bulkRead.isPending}
            onLabelChange={chooseLabel}
            onSearchInputChange={setSearchInput}
            onExactMatchChange={setExactMatch}
            onFromChange={setFrom}
            onToChange={setTo}
            onSearch={applySearch}
            onClearSearch={clearSearch}
            onRefresh={() => void refresh()}
            onOpenSync={() => setSyncOpen(true)}
            onSplitViewChange={(value) => {
              replaceNextState();
              setSplitView(value);
            }}
            onMarkRead={markSelectedRead}
            onCompose={() => openCompose({ mode: "New" })}
          />
          <div
            className={cn(
              "grid min-h-0 flex-1 overflow-hidden",
              splitView && "lg:grid-cols-[minmax(300px,390px)_minmax(0,1fr)]"
            )}
          >
            <div
              className={cn(
                "h-full min-h-0 overflow-hidden",
                selectedThreadId && "hidden lg:block",
                !splitView && selectedThreadId && "lg:hidden"
              )}
            >
              <EmailThreadList
                data={threads.data}
                pending={threads.isPending}
                error={threads.error}
                searching={Boolean(query)}
                page={pageTokens.length}
                selectedThreadId={selectedThreadId}
                selectedIds={selectedIds}
                onRetry={() => threads.refetch()}
                onSelectThread={(threadId, trigger) => {
                  if (threadId === selectedThreadId) return;
                  rememberThreadTrigger(trigger);
                  pushNextState();
                  setSelected({ connectionId, threadId });
                }}
                onToggleSelected={(threadId, checked) =>
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    if (checked) next.add(threadId);
                    else next.delete(threadId);
                    return next;
                  })
                }
                onToggleAll={(checked) =>
                  setSelectedIds(
                    checked
                      ? new Set(visibleThreads.map((thread) => thread.id))
                      : new Set()
                  )
                }
                onPrevious={() => {
                  pushNextState();
                  setPageTokens((tokens) => tokens.slice(0, -1));
                  setSelected(null);
                  setSelectedIds(new Set());
                }}
                onNext={() => {
                  const next = threads.data?.nextPageToken;
                  if (!next) return;
                  pushNextState();
                  setPageTokens((tokens) => [...tokens, next]);
                  setSelected(null);
                  setSelectedIds(new Set());
                }}
              />
            </div>
            <section
              ref={conversationRegionRef}
              className={cn(
                "h-full min-h-0 overflow-hidden",
                !selectedThreadId && "hidden lg:block",
                !splitView && !selectedThreadId && "lg:hidden"
              )}
              aria-label="Email conversation"
              tabIndex={selectedThreadId ? -1 : undefined}
            >
              {selectedThreadId ? (
                <div className="flex h-full min-h-0 flex-col">
                  <div
                    className={cn(
                      "border-b p-2 lg:hidden",
                      !splitView && "lg:block"
                    )}
                  >
                    <KitButton
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        requestThreadFocusRestore();
                        pushNextState();
                        setSelected(null);
                      }}
                    >
                      <CaretLeft aria-hidden="true" />
                      Back to inbox
                    </KitButton>
                  </div>
                  <div className="min-h-0 flex-1">
                    <EmailThreadDetail
                      connectionId={connectionId}
                      accountEmail={connection.emailAddress}
                      threadId={selectedThreadId}
                      canSend={connection.canSend}
                      replyCcMode={connection.replyCcMode}
                      onCompose={openCompose}
                    />
                  </div>
                </div>
              ) : (
                <EmailThreadDetail
                  connectionId={connectionId}
                  accountEmail={connection.emailAddress}
                  threadId={null}
                  canSend={connection.canSend}
                  replyCcMode={connection.replyCcMode}
                  onCompose={openCompose}
                />
              )}
            </section>
          </div>
        </div>
      </div>
    );
  })();

  return (
    <AppShell>
      <div className="haulspan-page-frame">
        <PageHeader
          title="Emails"
          description="Gmail with freight-aware AI, team access, and shared conversation context."
          className="items-start gap-3 max-sm:flex-col"
          actions={
            connection ? (
              <EmailAccountMenu
                connections={connections}
                connection={connection}
                onSelect={chooseConnection}
                onDisconnected={() => {
                  replaceNextState();
                  setPreferredConnectionId(null);
                  setCompose(null);
                  resetMailbox();
                }}
              />
            ) : undefined
          }
        />
        {connectionId && connection ? (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Tag color="default">{connection.emailAddress}</Tag>
              <span className="inline-flex items-center gap-1">
                <Robot aria-hidden="true" />
                AI creates content-driven labels and drafts replies with thread
                context.
              </span>
              {connection.lastSyncAt ? (
                <span>Last synced {friendlyEmailDate(connection.lastSyncAt)}</span>
              ) : null}
            </div>
            <GmailMailboxHealthNotice
              errorCode={connection.lastErrorCode}
            />
            <GmailClassificationHealth
              failedCount={connection.failedClassificationCount}
            />
          </>
        ) : null}
        {connectionsQuery.data && connectionsQuery.error ? (
          <EmailRefreshWarning
            message="Gmail accounts could not be refreshed."
            onRetry={() => connectionsQuery.refetch()}
            className="mb-3 rounded-lg border"
          />
        ) : null}
        {connectionId && labels.error ? (
          <EmailRefreshWarning
            message="Gmail labels could not be refreshed."
            onRetry={() => labels.refetch()}
            className="mb-3 rounded-lg border"
          />
        ) : null}
        {mailbox}
      </div>
      {compose ? (
        <EmailComposeDialog
          key={compose.id}
          connectionId={compose.connectionId}
          accountEmail={compose.accountEmail}
          signatureEnabled={compose.signatureEnabled}
          sendConfirmationMode={compose.sendConfirmationMode}
          draft={compose.draft}
          onClose={() => setCompose(null)}
        />
      ) : null}
      {syncOpen && connectionId && connection ? (
        <EmailSyncDialog
          connectionId={connectionId}
          accountEmail={connection.emailAddress}
          open
          onClose={() => setSyncOpen(false)}
        />
      ) : null}
    </AppShell>
  );
}
