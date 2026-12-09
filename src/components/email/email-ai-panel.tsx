"use client";

import { useState } from "react";
import {
  ChatCircleDots,
  FileMagnifyingGlass,
  PaperPlaneTilt,
  Sparkle,
  WarningCircle,
} from "@/components/kit/icons";
import { Input as AntdInput, Skeleton, Tag } from "antd";
import type { GmailComposeDraft } from "@/components/email/email-compose-dialog";
import { EmailRefreshWarning } from "@/components/email/email-refresh-warning";
import { buildCustomerUpdateReplyDraft } from "@/components/email/reply-draft";
import { KitButton } from "@/components/kit/button";
import { useGmailAi, useGmailThreadAssist } from "@/lib/hooks/use-gmail";
import type {
  GmailAiActionResult,
  GmailAiDialogue,
  GmailCustomerUpdateDraft,
  GmailDocumentAudit,
  GmailMessageDetail,
  GmailThreadAnalysis,
} from "@/lib/gmail/types";

function ResultList({
  title,
  values,
}: {
  title: string;
  values: string[];
}) {
  if (values.length === 0) return null;
  return (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h4>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        {values.map((value) => (
          <li key={value}>{value}</li>
        ))}
      </ul>
    </div>
  );
}

export function EmailAiPanel({
  connectionId,
  threadId,
  messages,
  replyDraft,
  canSend,
  onComposeReply,
}: {
  connectionId: string;
  threadId: string;
  messages: GmailMessageDetail[];
  replyDraft: GmailComposeDraft | null;
  canSend: boolean;
  onComposeReply: (draft: GmailComposeDraft) => void;
}) {
  const assist = useGmailThreadAssist(
    connectionId,
    threadId,
    messages.at(-1)?.id ?? null
  );
  const ai = useGmailAi();
  const [analysis, setAnalysis] = useState<GmailThreadAnalysis | null>(null);
  const [dialogue, setDialogue] = useState<GmailAiDialogue | null>(null);
  const [customerUpdate, setCustomerUpdate] =
    useState<GmailCustomerUpdateDraft | null>(null);
  const [audit, setAudit] = useState<{
    filename: string;
    result: GmailDocumentAudit;
  } | null>(null);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const attachments = messages.flatMap((message) =>
    message.attachments.map((attachment) => ({
      ...attachment,
      messageId: message.id,
    }))
  );

  const run = (
    input: Parameters<typeof ai.mutate>[0],
    onSuccess?: (response: GmailAiActionResult) => void
  ) => {
    setError("");
    setStatusMessage("");
    ai.mutate(input, {
      onSuccess: (response) => {
        const successStatus: Record<GmailAiActionResult["action"], string> = {
          "thread-assist": "Thread assistance ready",
          analyze: "Analysis ready",
          "customer-update": "Customer update ready",
          dialogue: "AI answer ready",
          "document-audit": "Document audit ready",
          polish: "Polished drafts ready",
        };
        setStatusMessage(successStatus[response.action]);
        onSuccess?.(response);
      },
      onError: (runError) => setError(runError.message),
    });
  };

  const runAnalysis = () =>
    run(
      { connectionId, action: "analyze", threadId },
      (response) => {
        if (response.action === "analyze") setAnalysis(response.result);
      }
    );

  const runCustomerUpdate = () =>
    run(
      { connectionId, action: "customer-update", threadId },
      (response) => {
        if (response.action === "customer-update") {
          setCustomerUpdate(response.result);
        }
      }
    );

  const ask = () => {
    const question = prompt.trim();
    if (!question) return;
    run(
      { connectionId, action: "dialogue", threadId, prompt: question },
      (response) => {
        if (response.action === "dialogue") setDialogue(response.result);
      }
    );
  };

  return (
    <section
      className="space-y-3 border-b bg-primary/3 p-4"
      aria-busy={ai.isPending || assist.isPending}
    >
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {ai.isPending ? "AI is working" : statusMessage}
      </p>
      <div className="flex items-center gap-2">
        <Sparkle className="text-primary" aria-hidden="true" />
        <h3 className="text-sm font-semibold">Email AI</h3>
        <Tag color="default" className="ml-auto">
          Context-aware
        </Tag>
      </div>

      {assist.isPending && !assist.data ? (
        <div className="space-y-2">
          <Skeleton.Node active style={{ height: 16, width: 112 }} />
          <Skeleton.Node active style={{ height: 48, width: "100%" }} />
        </div>
      ) : assist.isError && !assist.data ? (
        <div className="flex items-start gap-2 rounded-lg border bg-card p-3 text-xs text-muted-foreground">
          <WarningCircle className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="flex-1">AI summary is temporarily unavailable.</span>
          <KitButton size="xs" variant="ghost" onClick={() => assist.refetch()}>
            Retry
          </KitButton>
        </div>
      ) : assist.data ? (
        <>
          {assist.error ? (
            <EmailRefreshWarning
              message="The latest AI summary could not be loaded."
              onRetry={() => assist.refetch()}
              className="rounded-lg border"
            />
          ) : null}
          <div className="space-y-3 rounded-lg border bg-card p-3">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                AI summary
              </h4>
              <p className="mt-1 text-sm leading-6">{assist.data.summary}</p>
            </div>
            <ResultList title="Action items" values={assist.data.actionItems} />
            {canSend && replyDraft && assist.data.suggestions.length > 0 ? (
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Suggested replies
                </h4>
                <div className="grid gap-2">
                  {assist.data.suggestions.map((suggestion) => (
                    <button
                      key={suggestion.id}
                      type="button"
                      className="rounded-lg border border-border-strong bg-card p-2 text-left transition-colors hover:border-primary hover:bg-surface-header"
                      onClick={() =>
                        onComposeReply({
                          ...replyDraft,
                          mode: "Reply",
                          body: suggestion.body,
                        })
                      }
                    >
                      <span className="block text-xs font-medium">
                        {suggestion.label}
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                        {suggestion.body}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : canSend && replyDraft ? (
              <p className="text-xs text-muted-foreground">
                Reply suggestions are temporarily unavailable.
              </p>
            ) : null}
          </div>
        </>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <KitButton
          id="gmail-ai-analysis"
          size="sm"
          variant="outline"
          disabled={ai.isPending}
          onClick={runAnalysis}
        >
          <Sparkle aria-hidden="true" />
          Analyze
        </KitButton>
        {canSend ? (
          <KitButton
            size="sm"
            variant="outline"
            disabled={ai.isPending}
            onClick={runCustomerUpdate}
          >
            <PaperPlaneTilt aria-hidden="true" />
            Customer update
          </KitButton>
        ) : null}
      </div>

      {analysis ? (
        <div className="space-y-3 rounded-lg border bg-card p-3">
          <div className="flex items-center gap-2">
            <strong className="text-sm">Analysis</strong>
            <Tag variant="outlined">{analysis.priority} priority</Tag>
            <Tag variant="outlined">{analysis.sentiment}</Tag>
          </div>
          <p className="text-sm leading-6">{analysis.overview}</p>
          <ResultList title="Action items" values={analysis.actionItems} />
          <ResultList title="Risks" values={analysis.risks} />
        </div>
      ) : null}

      {customerUpdate ? (
        <div className="space-y-2 rounded-lg border bg-card p-3">
          <strong className="text-sm">{customerUpdate.subject}</strong>
          <p className="whitespace-pre-wrap text-sm">{customerUpdate.body}</p>
          <ResultList title="Needs input" values={customerUpdate.needsInput} />
          {canSend && replyDraft ? (
            <KitButton
              size="sm"
              onClick={() =>
                onComposeReply(
                  buildCustomerUpdateReplyDraft(replyDraft, customerUpdate)
                )
              }
            >
              Use as thread reply
            </KitButton>
          ) : null}
        </div>
      ) : null}

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          ask();
        }}
      >
        <div className="min-w-0 flex-1">
          <AntdInput
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Ask AI about this conversation"
            aria-label="Ask AI about this conversation"
            prefix={<ChatCircleDots className="text-muted-foreground" aria-hidden="true" />}
          />
        </div>
        <KitButton htmlType="submit" variant="outline" disabled={ai.isPending || !prompt.trim()}>
          Ask
        </KitButton>
      </form>
      {dialogue ? (
        <div className="space-y-2 rounded-lg border bg-card p-3">
          <p className="text-sm leading-6">{dialogue.answer}</p>
          <ResultList
            title="Suggested actions"
            values={dialogue.suggestedActions}
          />
        </div>
      ) : null}

      {attachments.length > 0 ? (
        <div className="space-y-2">
          <h4 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <FileMagnifyingGlass aria-hidden="true" />
            Document auditing
          </h4>
          <div className="flex flex-wrap gap-2">
            {attachments.map((attachment) => (
              <KitButton
                key={`${attachment.messageId}-${attachment.id}`}
                size="xs"
                variant="outline"
                disabled={ai.isPending}
                title={`Audit ${attachment.filename}`}
                onClick={() =>
                  run(
                    {
                      connectionId,
                      action: "document-audit",
                      messageId: attachment.messageId,
                      attachmentId: attachment.id,
                    },
                    (response) => {
                      if (response.action === "document-audit") {
                        setAudit({
                          filename: attachment.filename,
                          result: response.result,
                        });
                      }
                    }
                  )
                }
              >
                Audit {attachment.filename}
              </KitButton>
            ))}
          </div>
        </div>
      ) : null}

      {audit ? (
        <div className="space-y-3 rounded-lg border bg-card p-3">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-sm">{audit.filename}</strong>
            <Tag variant="outlined">{audit.result.documentType}</Tag>
            <Tag variant="outlined">
              {Math.round(audit.result.confidence * 100)}% confidence
            </Tag>
          </div>
          <p className="text-sm">{audit.result.summary}</p>
          <ResultList title="Findings" values={audit.result.findings} />
          <ResultList title="Missing items" values={audit.result.missingItems} />
          <ResultList title="Risks" values={audit.result.risks} />
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
