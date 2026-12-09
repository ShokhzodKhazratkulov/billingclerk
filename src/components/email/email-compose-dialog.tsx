"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowsOutSimple,
  Minus,
  Paperclip,
  PaperPlaneTilt,
  Sparkle,
  Trash,
  X,
} from "@/components/kit/icons";
import { Input as AntdInput, Switch as AntdSwitch } from "antd";
import { toast } from "@/components/kit/toast";
import {
  EmailRichEditor,
  emailTextToHtml,
} from "@/components/email/email-rich-editor";
import {
  EmailPolishSuggestions,
  selectGmailPolishSuggestion,
} from "@/components/email/email-polish-suggestions";
import { gmailSendRequiresConfirmation } from "@/components/email/email-compose-preferences";
import { useEmailComposeValidation } from "@/components/email/use-email-compose-validation";
import {
  attachmentTotalBytes,
  gmailAddressList,
  newGmailRequestId,
} from "@/components/email/email-compose-utils";
import { KitButton } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { useGmailAi, useSendGmail } from "@/lib/hooks/use-gmail";
import {
  GMAIL_INPUT_LIMITS,
  type GmailPolishSuggestion,
  type GmailPolishSuggestions,
  type GmailSendMode,
  type GmailSendConfirmationMode,
} from "@/lib/gmail/types";

export interface GmailComposeDraft {
  mode?: GmailSendMode;
  to?: string;
  cc?: string;
  subject?: string;
  body?: string;
  bodyHtml?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
}

export function EmailComposeDialog({
  connectionId,
  accountEmail,
  signatureEnabled,
  sendConfirmationMode = "Never",
  draft,
  onClose,
}: {
  connectionId: string;
  accountEmail: string;
  signatureEnabled: boolean;
  sendConfirmationMode?: GmailSendConfirmationMode;
  draft: GmailComposeDraft;
  onClose: () => void;
}) {
  const initialBody = draft.body ?? "";
  const initialHtml = draft.bodyHtml ?? emailTextToHtml(initialBody);
  const [to, setTo] = useState(draft.to ?? "");
  const [cc, setCc] = useState(draft.cc ?? "");
  const [showCc, setShowCc] = useState(Boolean(draft.cc));
  const [subject, setSubject] = useState(draft.subject ?? "");
  const [body, setBody] = useState(initialBody);
  const [bodyHtml, setBodyHtml] = useState(initialHtml);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [includeSignature, setIncludeSignature] = useState(signatureEnabled);
  const [minimized, setMinimized] = useState(false);
  const [confirmingSend, setConfirmingSend] = useState(false);
  const [polishSuggestions, setPolishSuggestions] =
    useState<GmailPolishSuggestions | null>(null);
  const [requestId] = useState(newGmailRequestId);
  const {
    bodyRef, clearFieldError, formError, formErrorId, invalidField,
    setFormError, showFieldError, subjectRef, toRef,
  } = useEmailComposeValidation();
  const fileRef = useRef<HTMLInputElement>(null);
  const minimizedRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const wasMinimizedRef = useRef(false);
  const closePending = useRef(false);
  const sendPending = useRef(false);
  const polishRequest = useRef(0);
  const send = useSendGmail();
  const ai = useGmailAi();
  const confirm = useConfirm();
  const dirty =
    to !== (draft.to ?? "") ||
    cc !== (draft.cc ?? "") ||
    subject !== (draft.subject ?? "") ||
    body !== initialBody ||
    bodyHtml !== initialHtml ||
    attachments.length > 0;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    const activeElement = document.activeElement;
    restoreFocusRef.current =
      activeElement instanceof HTMLElement ? activeElement : null;
    const frame = window.requestAnimationFrame(() => toRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      const restoreTarget = restoreFocusRef.current;
      if (restoreTarget?.isConnected) restoreTarget.focus();
    };
  }, [toRef]);

  useEffect(() => {
    const wasMinimized = wasMinimizedRef.current;
    wasMinimizedRef.current = minimized;
    if (!minimized && !wasMinimized) return;
    const frame = window.requestAnimationFrame(() => {
      if (minimized) minimizedRef.current?.focus();
      else toRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [minimized, toRef]);

  const requestClose = async () => {
    if (closePending.current) return;
    closePending.current = true;
    try {
      if (
        dirty &&
        !(await confirm({
          title: "Discard this email?",
          body: "Your unsent changes will be lost.",
          confirmLabel: "Discard",
        }))
      ) {
        return;
      }
      onClose();
    } finally {
      closePending.current = false;
    }
  };

  const handleEscape = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    void requestClose();
  };

  const addAttachments = (next: File[]) => {
    const unique = next.filter(
      (candidate) =>
        !attachments.some(
          (file) =>
            file.name === candidate.name &&
            file.size === candidate.size &&
            file.lastModified === candidate.lastModified
        )
    );
    const combined = [...attachments, ...unique];
    if (combined.length > GMAIL_INPUT_LIMITS.attachmentsPerMessage) {
      toast.error(
        `Attach up to ${GMAIL_INPUT_LIMITS.attachmentsPerMessage} files.`
      );
      return;
    }
    if (
      combined.some(
        (file) => file.size > GMAIL_INPUT_LIMITS.attachmentBytes
      )
    ) {
      toast.error("Each attachment must be 2 MB or smaller.");
      return;
    }
    if (attachmentTotalBytes(combined) > GMAIL_INPUT_LIMITS.attachmentTotalBytes) {
      toast.error("Attachments must total 3 MB or less.");
      return;
    }
    setAttachments(combined);
  };

  const polish = () => {
    if (!body.trim()) {
      showFieldError("body", "Write a message before polishing it.");
      return;
    }
    setFormError("");
    setPolishSuggestions(null);
    const requestVersion = ++polishRequest.current;
    ai.mutate(
      {
        connectionId,
        action: "polish",
        subject: subject.trim() || undefined,
        body,
        tone: "professional",
      },
      {
        onSuccess: (response) => {
          if (
            response.action !== "polish" ||
            requestVersion !== polishRequest.current
          ) {
            return;
          }
          setPolishSuggestions(response.result.suggestions);
          toast.success("Choose a polished draft.");
        },
        onError: (error) => {
          if (requestVersion !== polishRequest.current) return;
          setFormError(error.message);
          toast.error(error.message);
        },
      }
    );
  };

  const invalidatePolishSuggestions = () => {
    polishRequest.current += 1;
    setPolishSuggestions(null);
  };

  const applyPolishSuggestion = (suggestion: GmailPolishSuggestion) => {
    invalidatePolishSuggestions();
    const selected = selectGmailPolishSuggestion(subject, suggestion);
    setSubject(selected.subject);
    setBody(selected.body);
    setBodyHtml(emailTextToHtml(selected.body));
    setFormError("");
    toast.success("Polished draft applied.");
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sendPending.current) return;
    if (gmailAddressList(to).length === 0) {
      showFieldError("to", "Add at least one recipient.");
      return;
    }
    if (!subject.trim()) {
      showFieldError("subject", "Add a subject.");
      return;
    }
    if (!body.trim()) {
      showFieldError("body", "Write a message before sending.");
      return;
    }
    setFormError("");
    const mode = draft.mode ?? "New";
    const mustConfirm = gmailSendRequiresConfirmation(
      sendConfirmationMode,
      mode
    );
    let confirmed = false;
    if (mustConfirm) {
      setConfirmingSend(true);
      const approved = await confirm({
        title: mode === "New" ? "Send this email?" : "Send this reply?",
        body: `To ${to.trim()} · ${subject.trim()}`,
        confirmLabel: "Send email",
        cancelLabel: "Keep editing",
        destructive: false,
      });
      setConfirmingSend(false);
      if (!approved) return;
      confirmed = true;
    }
    sendPending.current = true;
    send.mutate(
      {
        connectionId,
        requestId,
        mode,
        to: gmailAddressList(to),
        cc: gmailAddressList(cc),
        subject: subject.trim(),
        body: body.trim(),
        bodyHtml,
        includeSignature,
        confirmed,
        attachments,
        threadId: draft.threadId,
        inReplyTo: draft.inReplyTo,
        references: draft.references,
      },
      {
        onSuccess: (result) => {
          if (result.status === "unknown") {
            toast.warning(
              "Gmail did not confirm the send. Check Sent before retrying."
            );
          } else {
            toast.success(draft.threadId ? "Reply sent." : "Email sent.");
          }
          onClose();
        },
        onError: (error) => {
          setFormError(error.message);
          toast.error(error.message);
        },
        onSettled: () => {
          sendPending.current = false;
        },
      }
    );
  };

  if (minimized) {
    return (
      <div
        role="dialog"
        aria-modal="false"
        aria-label="Minimized email draft"
        className="fixed right-3 bottom-3 z-80 flex w-[min(28rem,calc(100vw-1.5rem))] items-center gap-2 rounded-t-xl bg-foreground px-3 py-2 text-background shadow-2xl"
        onKeyDown={handleEscape}
      >
        <button
          ref={minimizedRef}
          type="button"
          className="min-w-0 flex-1 truncate text-left text-sm font-medium"
          onClick={() => setMinimized(false)}
        >
          {subject.trim() || "New email"} · {accountEmail}
        </button>
        <KitButton
          size="icon-sm"
          variant="ghost"
          className="text-background hover:bg-background/15 hover:text-background"
          aria-label="Expand draft"
          onClick={() => setMinimized(false)}
        >
          <ArrowsOutSimple aria-hidden="true" />
        </KitButton>
        <KitButton
          size="icon-sm"
          variant="ghost"
          className="text-background hover:bg-background/15 hover:text-background"
          aria-label="Close draft"
          onClick={() => void requestClose()}
        >
          <X aria-hidden="true" />
        </KitButton>
      </div>
    );
  }

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby="gmail-compose-title"
      onKeyDown={handleEscape}
      className="fixed right-3 bottom-3 z-80 flex max-h-[calc(100vh-1.5rem)] w-[min(42rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl"
    >
      <header className="flex items-center gap-2 bg-foreground px-3 py-2 text-background">
        <h2
          id="gmail-compose-title"
          className="min-w-0 flex-1 truncate text-sm font-semibold"
        >
          {draft.mode === "Forward"
            ? "Forward"
            : draft.threadId
              ? "Reply"
              : "New email"}
        </h2>
        <span className="max-w-48 truncate text-xs opacity-75">
          {accountEmail}
        </span>
        <KitButton
          size="icon-sm"
          variant="ghost"
          className="text-background hover:bg-background/15 hover:text-background"
          aria-label="Minimize draft"
          onClick={() => setMinimized(true)}
        >
          <Minus aria-hidden="true" />
        </KitButton>
        <KitButton
          size="icon-sm"
          variant="ghost"
          className="text-background hover:bg-background/15 hover:text-background"
          aria-label="Close draft"
          onClick={() => void requestClose()}
        >
          <X aria-hidden="true" />
        </KitButton>
      </header>

      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          <div className="flex items-center gap-2 border-b pb-2">
            <label htmlFor="gmail-compose-to" className="text-sm text-muted-foreground">
              To
            </label>
            <AntdInput
              id="gmail-compose-to"
              name="to"
              ref={toRef}
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
                clearFieldError("to");
              }}
              placeholder="name@example.com, dispatch@example.com"
              autoComplete="off"
              inputMode="email"
              spellCheck={false}
              variant="borderless"
              className="flex-1"
              aria-invalid={invalidField === "to" || undefined}
              aria-describedby={invalidField === "to" ? formErrorId : undefined}
            />
            {!showCc && (
              <KitButton variant="ghost" size="xs" onClick={() => setShowCc(true)}>
                Cc
              </KitButton>
            )}
          </div>
          {showCc && (
            <div className="flex items-center gap-2 border-b pb-2">
              <label htmlFor="gmail-compose-cc" className="text-sm text-muted-foreground">
                Cc
              </label>
              <AntdInput
                id="gmail-compose-cc"
                name="cc"
                value={cc}
                onChange={(event) => setCc(event.target.value)}
                placeholder="Optional"
                autoComplete="off"
                inputMode="email"
                spellCheck={false}
                variant="borderless"
                className="flex-1"
              />
            </div>
          )}
          <AntdInput
            id="gmail-compose-subject"
            name="subject"
            ref={subjectRef}
            value={subject}
            onChange={(event) => {
              invalidatePolishSuggestions();
              setSubject(event.target.value);
              clearFieldError("subject");
            }}
            placeholder="Subject"
            maxLength={GMAIL_INPUT_LIMITS.subject}
            aria-label="Subject"
            variant="borderless"
            className="border-b"
            aria-invalid={invalidField === "subject" || undefined}
            aria-describedby={invalidField === "subject" ? formErrorId : undefined}
          />
          <EmailRichEditor
            ref={bodyRef}
            id="gmail-compose-body"
            value={bodyHtml}
            disabled={send.isPending}
            onChange={(value) => {
              invalidatePolishSuggestions();
              setBodyHtml(value.html);
              setBody(value.text);
              clearFieldError("body");
            }}
            aria-invalid={invalidField === "body"}
            aria-describedby={invalidField === "body" ? formErrorId : undefined}
          />
          {polishSuggestions ? (
            <EmailPolishSuggestions
              suggestions={polishSuggestions}
              onSelect={applyPolishSuggestion}
              onDismiss={invalidatePolishSuggestions}
            />
          ) : null}
          {attachments.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Attachments">
              {attachments.map((file, index) => (
                <li
                  key={`${file.name}-${file.lastModified}`}
                  className="flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs"
                >
                  <Paperclip aria-hidden="true" />
                  <span className="max-w-48 truncate">{file.name}</span>
                  <KitButton
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="hover:bg-card"
                    aria-label={`Remove ${file.name}`}
                    onClick={() =>
                      setAttachments((current) =>
                        current.filter((_, itemIndex) => itemIndex !== index)
                      )
                    }
                  >
                    <X aria-hidden="true" />
                  </KitButton>
                </li>
              ))}
            </ul>
          )}
          {formError && (
            <p id={formErrorId} role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t bg-muted/30 p-3">
          <KitButton
            htmlType="submit"
            disabled={send.isPending || confirmingSend}
            isLoading={send.isPending || confirmingSend}
          >
            <PaperPlaneTilt aria-hidden="true" />
            Send
          </KitButton>
          <input
            ref={fileRef}
            type="file"
            multiple
            className="sr-only"
            onChange={(event) => {
              addAttachments(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <KitButton
            variant="ghost"
            size="icon"
            title="Attach files"
            aria-label="Attach files"
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip aria-hidden="true" />
          </KitButton>
          <KitButton
            variant="outline"
            onClick={polish}
            disabled={ai.isPending || send.isPending}
            isLoading={ai.isPending}
          >
            <Sparkle aria-hidden="true" />
            Polish with AI
          </KitButton>
          <label
            htmlFor="gmail-compose-signature"
            className="ml-auto flex items-center gap-2 text-xs text-muted-foreground"
          >
            <AntdSwitch
              id="gmail-compose-signature"
              checked={includeSignature}
              onChange={setIncludeSignature}
              disabled={send.isPending}
              aria-label="Include email signature"
            />
            Signature
          </label>
          <KitButton
            variant="ghost"
            size="icon"
            title="Discard"
            aria-label="Discard draft"
            onClick={() => void requestClose()}
          >
            <Trash aria-hidden="true" />
          </KitButton>
        </footer>
      </form>
    </section>
  );
}
