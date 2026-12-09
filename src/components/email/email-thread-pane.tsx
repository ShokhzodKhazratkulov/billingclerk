"use client";

import { useEffect } from "react";
import {
  ArrowBendUpLeft,
  ArrowBendUpRight,
  ArrowUUpLeft,
  DotsThreeVertical,
  DownloadSimple,
  EnvelopeOpen,
  Eye,
  Sparkle,
  WarningCircle,
} from "@/components/kit/icons";
import { Avatar, Checkbox, Dropdown, Skeleton, Tag, type MenuProps } from "antd";
import type { GmailComposeDraft } from "@/components/email/email-compose-dialog";
import { gmailReplyCcDecision } from "@/components/email/email-compose-preferences";
import { EmailAiPanel } from "@/components/email/email-ai-panel";
import { EmailRefreshWarning } from "@/components/email/email-refresh-warning";
import {
  buildForwardDraft,
  buildCcAwareReplyDraft,
  buildMessageActionDrafts,
  buildReplyAllDraft,
  buildReplyDraft,
} from "@/components/email/reply-draft";
import { EmptyState } from "@/components/empty-state";
import { KitButton } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import {
  useGmailThread,
  useMarkGmailThreadViewed,
} from "@/lib/hooks/use-gmail";
import {
  GMAIL_CATEGORY_NAMES,
  type GmailMessageDetail,
  type GmailReplyCcMode,
  type GmailThreadSummary,
} from "@/lib/gmail/types";
import { cn } from "@/lib/utils";

export function friendlyEmailDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function EmailThreadRow({
  thread,
  selected,
  checked = false,
  onCheckedChange,
  onSelect,
}: {
  thread: GmailThreadSummary;
  selected: boolean;
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onSelect: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <div
      className={cn(
        "flex border-b border-border transition-colors hover:bg-surface-header",
        selected && "bg-surface-selected shadow-[inset_3px_0_0_var(--primary)]"
      )}
    >
      {onCheckedChange ? (
        <div className="flex items-start px-3 pt-4">
          <Checkbox
            checked={checked}
            onChange={(event) => onCheckedChange(event.target.checked)}
            aria-label={`Select ${thread.subject}`}
          />
        </div>
      ) : null}
      <button
        type="button"
        onClick={(event) => onSelect(event.currentTarget)}
        className="min-w-0 flex-1 px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        aria-current={selected ? "true" : undefined}
      >
        <div className="mb-1 flex items-center gap-2">
          {thread.unread ? (
            <span
              className="size-2 shrink-0 rounded-full bg-primary"
              aria-label="Unread"
            />
          ) : null}
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm",
              thread.unread && "font-semibold"
            )}
          >
            {thread.from || "Unknown sender"}
          </span>
          <time className="shrink-0 text-xs text-muted-foreground">
            {friendlyEmailDate(thread.date)}
          </time>
        </div>
        <div
          className={cn(
            "truncate text-sm",
            thread.unread ? "font-medium" : "text-foreground/80"
          )}
        >
          {thread.subject}
          {thread.messageCount > 1 ? (
            <span className="ml-1 text-xs text-muted-foreground">
              {thread.messageCount}
            </span>
          ) : null}
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {thread.snippet}
        </p>
        {thread.category ? (
          <Tag
            variant="outlined"
            className="mt-2 h-5 max-w-full truncate px-1.5 text-2xs"
          >
            {thread.category === "ai-review" ? (
              <Sparkle aria-hidden="true" />
            ) : null}
            {GMAIL_CATEGORY_NAMES[thread.category]}
          </Tag>
        ) : null}
      </button>
    </div>
  );
}

function viewedBy(message: GmailMessageDetail): string[] {
  const names = new Set<string>();
  for (const receipt of message.readBy ?? []) {
    names.add(receipt.name?.trim() || receipt.email);
  }
  return [...names];
}

function MessageCard({
  connectionId,
  accountEmail,
  message,
  canSend,
  onCompose,
}: {
  connectionId: string;
  accountEmail: string;
  message: GmailMessageDetail;
  canSend: boolean;
  onCompose: (draft: GmailComposeDraft) => void;
}) {
  const readers = viewedBy(message);
  const { replyAll, forward } = buildMessageActionDrafts(
    message,
    accountEmail
  );
  return (
    <article className="rounded-lg border bg-card">
      <header className="flex items-start gap-3 border-b p-4">
        <Avatar
          shape="circle"
          className="shrink-0 bg-muted text-xs font-semibold text-foreground"
        >
          {(message.from.match(/[A-Za-z]/)?.[0] ?? "?").toUpperCase()}
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <strong className="break-all text-sm">{message.from}</strong>
            <time className="shrink-0 text-xs text-muted-foreground">
              {message.date ? new Date(message.date).toLocaleString() : ""}
            </time>
          </div>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            To: {message.to}
          </p>
          {message.cc ? (
            <p className="break-all text-xs text-muted-foreground">
              Cc: {message.cc}
            </p>
          ) : null}
          {readers.length > 0 ? (
            <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
              <Eye aria-hidden="true" />
              Viewed in TMS by {readers.join(", ")}
            </p>
          ) : null}
        </div>
        <Dropdown
          menu={{
            items: [
              ...(canSend
                ? [
                    {
                      key: "reply-all",
                      disabled: !replyAll,
                      label: (
                        <span className="flex items-center gap-2">
                          <ArrowUUpLeft aria-hidden="true" />
                          Reply all
                        </span>
                      ),
                      onClick: () =>
                        replyAll && onCompose({ ...replyAll, mode: "ReplyAll" }),
                    },
                    {
                      key: "forward",
                      disabled: !forward,
                      label: (
                        <span className="flex items-center gap-2">
                          <ArrowBendUpRight aria-hidden="true" />
                          Forward
                        </span>
                      ),
                      onClick: () =>
                        forward && onCompose({ ...forward, mode: "Forward" }),
                    },
                  ]
                : []),
              {
                key: "analyze",
                label: (
                  <span className="flex items-center gap-2">
                    <Sparkle aria-hidden="true" />
                    Analyze
                  </span>
                ),
                onClick: () =>
                  document.getElementById("gmail-ai-analysis")?.click(),
              },
            ] satisfies MenuProps["items"],
          }}
          trigger={["click"]}
          placement="bottomRight"
        >
          <KitButton size="icon-sm" variant="ghost" aria-label="Message actions">
            <DotsThreeVertical aria-hidden="true" />
          </KitButton>
        </Dropdown>
      </header>
      {message.bodyHtml ? (
        <div
          className="break-words p-4 text-sm leading-6 [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-xl [&_h2]:text-lg [&_h3]:font-semibold [&_hr]:my-3 [&_li]:ml-5 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:whitespace-pre-wrap [&_table]:my-2 [&_table]:border-collapse [&_td]:border [&_td]:p-1.5 [&_th]:border [&_th]:p-1.5 [&_ul]:list-disc"
          // bodyHtml is sanitized at the Gmail server projection boundary.
          dangerouslySetInnerHTML={{ __html: message.bodyHtml }}
        />
      ) : (
        <div className="whitespace-pre-wrap break-words p-4 text-sm leading-6">
          {message.bodyText || "(No text content)"}
        </div>
      )}
      {message.attachments.length > 0 ? (
        <div className="flex flex-wrap gap-2 border-t p-4">
          {message.attachments.map((attachment) => (
            <a
              key={attachment.id}
              href={`/api/gmail/attachments/${encodeURIComponent(message.id)}/${encodeURIComponent(attachment.id)}?connectionId=${encodeURIComponent(connectionId)}`}
              download
              title={`Download ${attachment.filename}`}
            >
              <Tag icon={<DownloadSimple aria-hidden="true" />} className="cursor-pointer">
                <span className="max-w-64 truncate">{attachment.filename}</span>
              </Tag>
            </a>
          ))}
        </div>
      ) : null}
    </article>
  );
}

export function EmailThreadDetail({
  connectionId,
  accountEmail,
  threadId,
  canSend,
  replyCcMode,
  onCompose,
}: {
  connectionId: string;
  accountEmail: string;
  threadId: string | null;
  canSend: boolean;
  replyCcMode: GmailReplyCcMode;
  onCompose: (draft: GmailComposeDraft) => void;
}) {
  const detail = useGmailThread(connectionId, threadId);
  const markViewed = useMarkGmailThreadViewed();
  const confirm = useConfirm();
  const markViewedMutate = markViewed.mutate;

  const loadedThreadId = detail.data?.id;
  useEffect(() => {
    if (!threadId || !loadedThreadId) return;
    markViewedMutate({ connectionId, threadId });
  }, [connectionId, loadedThreadId, markViewedMutate, threadId]);

  if (!threadId) {
    return (
      <EmptyState
        icon={EnvelopeOpen}
        title="No conversation selected"
        description="Select an email to read the full conversation."
        className="h-full min-h-80 place-content-center"
      />
    );
  }
  if (detail.isPending && !detail.data) {
    return (
      <div className="space-y-4 p-5">
        <Skeleton.Node active style={{ height: 28, width: "66%" }} />
        <Skeleton.Node active style={{ height: 96, width: "100%" }} />
        <Skeleton.Node active style={{ height: 176, width: "100%" }} />
      </div>
    );
  }
  if (!detail.data) {
    return (
      <EmptyState
        icon={WarningCircle}
        title="Could not open this conversation"
        description={detail.error?.message ?? "Try again in a moment."}
        action={
          <KitButton variant="outline" onClick={() => void detail.refetch()}>
            Retry
          </KitButton>
        }
        className="h-full min-h-80 place-content-center"
      />
    );
  }

  const lastMessage = detail.data.messages.at(-1);
  const reply = buildReplyDraft(detail.data.messages, accountEmail);
  const replyAll = buildReplyAllDraft(detail.data.messages, accountEmail);
  const forward = buildForwardDraft(detail.data.messages);
  const totalMessages =
    detail.data.messages.length + detail.data.omittedMessageCount;
  const composeReply = async (content?: GmailComposeDraft) => {
    if (!reply) return;
    const replyAllHasCc = Boolean(replyAll?.cc);
    const ccDecision = gmailReplyCcDecision(replyCcMode, replyAllHasCc);
    if (ccDecision === "reply-all" && replyAll) {
      onCompose(
        buildCcAwareReplyDraft({
          reply,
          replyAll,
          includeCc: true,
          content,
        })
      );
      return;
    }
    if (ccDecision === "ask" && replyAll) {
      const includeCc = await confirm({
        title: "Include CC recipients?",
        body: `CC: ${replyAll.cc}`,
        confirmLabel: "Include CC",
        cancelLabel: "Reply without CC",
        destructive: false,
      });
      onCompose(
        buildCcAwareReplyDraft({
          reply,
          replyAll,
          includeCc,
          content,
        })
      );
      return;
    }
    onCompose(
      buildCcAwareReplyDraft({
        reply,
        replyAll,
        includeCc: false,
        content,
      })
    );
  };

  return (
    <div className="h-full overflow-y-auto">
      {detail.error ? (
        <EmailRefreshWarning
          message="The latest version of this conversation could not be loaded."
          onRetry={() => detail.refetch()}
        />
      ) : null}
      <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-border-strong bg-card/95 p-4 backdrop-blur">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold">
            {lastMessage?.subject || "(no subject)"}
          </h2>
          <p className="text-xs text-muted-foreground">
            {totalMessages} message{totalMessages === 1 ? "" : "s"}
          </p>
        </div>
        {canSend ? <div className="flex shrink-0 gap-1">
          <KitButton
            size="sm"
            variant="outline"
            disabled={!reply}
            aria-label="Reply"
            onClick={() => void composeReply()}
          >
            <ArrowBendUpLeft aria-hidden="true" />
            <span className="hidden xl:inline">Reply</span>
          </KitButton>
          <KitButton
            size="sm"
            variant="ghost"
            disabled={!replyAll}
            aria-label="Reply all"
            onClick={() =>
              replyAll && onCompose({ ...replyAll, mode: "ReplyAll" })
            }
            title="Reply all"
          >
            <ArrowUUpLeft aria-hidden="true" />
          </KitButton>
          <KitButton
            size="sm"
            variant="ghost"
            disabled={!forward}
            aria-label="Forward"
            onClick={() =>
              forward && onCompose({ ...forward, mode: "Forward" })
            }
            title="Forward"
          >
            <ArrowBendUpRight aria-hidden="true" />
          </KitButton>
        </div> : null}
      </div>
      {detail.data.truncated ? (
        <div
          role="status"
          className="flex items-center gap-2 border-b bg-warning-bg px-4 py-2 text-xs text-warning"
        >
          <WarningCircle aria-hidden="true" />
          This long conversation is showing the newest bounded content.
        </div>
      ) : null}
      <EmailAiPanel
        key={threadId}
        connectionId={connectionId}
        threadId={threadId}
        messages={detail.data.messages}
        replyDraft={canSend ? reply : null}
        canSend={canSend}
        onComposeReply={(draft) => void composeReply(draft)}
      />
      <div className="space-y-3 p-4">
        {detail.data.messages.map((message) => (
          <MessageCard
            key={message.id}
            connectionId={connectionId}
            accountEmail={accountEmail}
            message={message}
            canSend={canSend}
            onCompose={onCompose}
          />
        ))}
        {canSend ? <div className="flex flex-wrap gap-2 pt-1">
          <KitButton
            variant="outline"
            disabled={!reply}
            onClick={() => void composeReply()}
          >
            <ArrowBendUpLeft aria-hidden="true" />
            Reply
          </KitButton>
          <KitButton
            variant="outline"
            disabled={!replyAll}
            onClick={() =>
              replyAll && onCompose({ ...replyAll, mode: "ReplyAll" })
            }
          >
            <ArrowUUpLeft aria-hidden="true" />
            Reply all
          </KitButton>
          <KitButton
            variant="outline"
            disabled={!forward}
            onClick={() =>
              forward && onCompose({ ...forward, mode: "Forward" })
            }
          >
            <ArrowBendUpRight aria-hidden="true" />
            Forward
          </KitButton>
        </div> : null}
      </div>
    </div>
  );
}
