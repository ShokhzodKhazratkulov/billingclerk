"use client";

/**
 * The reply box at the foot of an open thread.
 *
 * C-61: a refused send is rendered HERE, inline, next to the control the
 * user pressed — never only a toast (docs/DEFECT_LOG.md C-61's own fix
 * idiom, `TripRefusalNotice` in trip-lifecycle-actions.tsx).
 *
 * A failed send keeps the draft untouched. `requestId` follows the pure
 * `nextRequestId` state machine (model.ts): a retry with NO edit reuses the
 * same id (the server's idempotency table can answer `replayed: true`
 * instead of double-sending), but the FIRST edit after a failure mints a
 * fresh id — otherwise a lost-response retry with edited text would hit
 * `idempotency_collision` forever (review finding, 2026-09-10).
 */
import { useEffect, useRef, useState } from "react";
import { PaperPlaneTilt } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { RequestJsonError } from "@/lib/hooks/request-json";
import { useSendOperationsMessage } from "@/lib/hooks/use-operations-inbox";
import {
  describeSendFailure,
  newRequestId,
  nextRequestId,
  type ComposeIdState,
} from "@/lib/operations-inbox/model";

const MAX_BODY_LENGTH = 2000;

function refusalFrom(error: Error | null): { message: string; code: string | null } | null {
  if (!error) return null;
  if (error instanceof RequestJsonError) {
    return {
      message: describeSendFailure(error.status, { error: error.message, code: error.code ?? undefined }),
      code: error.code,
    };
  }
  return { message: describeSendFailure(null, { error: error.message }), code: null };
}

export function ReplyComposer({ conversationId }: { conversationId: string }) {
  const [draft, setDraft] = useState("");
  const [idState, setIdState] = useState<ComposeIdState>(() => ({
    requestId: newRequestId(),
    failed: false,
  }));
  const send = useSendOperationsMessage();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Set in onSuccess, consumed by the effect below — NOT focused directly
  // inside onSuccess, because `disabled={send.isPending}` is still `true` in
  // the DOM at that exact moment (React has not yet re-rendered/committed
  // the "no longer pending" state), and a browser refuses to focus a
  // disabled element. The effect runs AFTER the commit that re-enables it.
  const focusAfterSend = useRef(false);

  const trimmed = draft.trim();
  const overLimit = trimmed.length > MAX_BODY_LENGTH;
  const canSend = trimmed.length > 0 && !overLimit && !send.isPending;

  const handleDraftChange = (value: string) => {
    setDraft(value);
    setIdState((current) => nextRequestId(current, "edited"));
  };

  const handleSend = () => {
    if (!canSend) return;
    send.mutate(
      { requestId: idState.requestId, body: trimmed, conversationId },
      {
        onSuccess: () => {
          setDraft("");
          setIdState((current) => nextRequestId(current, "sent"));
          focusAfterSend.current = true;
        },
        onError: () => {
          // Draft stays put; the requestId is only regenerated on the NEXT
          // edit (nextRequestId's "edited" transition) so an un-edited
          // retry of THIS attempt still replays via the same id.
          setIdState((current) => nextRequestId(current, "failed"));
        },
      }
    );
  };

  useEffect(() => {
    if (!send.isPending && focusAfterSend.current) {
      focusAfterSend.current = false;
      textareaRef.current?.focus();
    }
  }, [send.isPending]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      handleSend();
    }
  };

  const refusal = refusalFrom(send.error);

  return (
    <div className="border-t bg-card p-3">
      {refusal && (
        <p
          role="alert"
          data-refusal-code={refusal.code ?? undefined}
          className="mb-2 rounded-lg bg-error-bg px-3 py-2 text-xs font-semibold leading-5 text-error"
        >
          {refusal.message}
        </p>
      )}
      <div className="flex items-end gap-2">
        <Textarea
          ref={textareaRef}
          value={draft}
          onChange={(event) => handleDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Write a message to the driver…"
          disabled={send.isPending}
          maxLength={MAX_BODY_LENGTH}
          rows={2}
          aria-label="Message"
          aria-invalid={overLimit || Boolean(refusal)}
          className="flex-1"
        />
        <Button
          size="icon"
          variant="default"
          aria-label="Send message"
          onClick={handleSend}
          disabled={!canSend}
          isLoading={send.isPending}
        >
          <PaperPlaneTilt aria-hidden="true" />
        </Button>
      </div>
      <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
        <span>Ctrl/Cmd+Enter to send</span>
        <span className={overLimit ? "text-error" : undefined}>
          {trimmed.length}/{MAX_BODY_LENGTH}
        </span>
      </div>
    </div>
  );
}
