"use client";

/**
 * Start a new driver thread. Only `driverId` is collected — an optional load
 * association is explicitly out of scope for this wave (PINNED CONTRACT).
 *
 * Reuses `useSendOperationsMessage`: starting a thread and replying inside
 * one hit the same `POST /api/operations/inbox` endpoint, distinguished only
 * by whether `conversationId` or `driverId` is present in the payload.
 */
import { useState } from "react";
import { Modal } from "antd";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Textarea } from "@/components/kit/textarea";
import { RequestJsonError } from "@/lib/hooks/request-json";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useSendOperationsMessage } from "@/lib/hooks/use-operations-inbox";
import {
  describeSendFailure,
  newRequestId,
  nextRequestId,
  type ComposeIdState,
} from "@/lib/operations-inbox/model";

const MAX_BODY_LENGTH = 2000;

export function NewMessageDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  /** Fired with the resulting conversation id so the caller can select it. */
  onCreated: (conversationId: string) => void;
}) {
  const drivers = useDrivers();
  const [driverId, setDriverId] = useState<string | null>(null);
  const [body, setBody] = useState("");
  // One requestId per dialog OPEN (destroyOnHidden below remounts this
  // component fresh every time it reopens). Follows the same nextRequestId
  // state machine as the reply composer: a plain retry with no edit reuses
  // the id (server idempotency can replay it), but the FIRST edit after a
  // failure mints a fresh one — otherwise a lost-response retry with edited
  // text wedges on idempotency_collision forever (review finding 2026-09-10).
  const [idState, setIdState] = useState<ComposeIdState>(() => ({
    requestId: newRequestId(),
    failed: false,
  }));
  const send = useSendOperationsMessage();

  // Offer EXACTLY what the server accepts: the driver lookup for a new
  // thread is `where: { id, orgId, status: "Active" }` (exact equality,
  // src/lib/mobile/operations-messaging.ts — shared by the web and native
  // send paths), not "anything but Inactive". Deliberately NOT
  // `isActiveDriver`: that helper's legacy-null-reads-as-active rule differs
  // from this server predicate.
  const activeDrivers = (drivers.data ?? []).filter((driver) => driver.status === "Active");
  const trimmed = body.trim();
  const overLimit = trimmed.length > MAX_BODY_LENGTH;
  const canSend = Boolean(driverId) && trimmed.length > 0 && !overLimit && !send.isPending;

  const handleBodyChange = (value: string) => {
    setBody(value);
    setIdState((current) => nextRequestId(current, "edited"));
  };

  const handleSubmit = () => {
    if (!canSend || !driverId) return;
    send.mutate(
      { requestId: idState.requestId, body: trimmed, driverId },
      {
        onSuccess: (result) => {
          onCreated(result.conversationId);
          onClose();
        },
        onError: () => {
          setIdState((current) => nextRequestId(current, "failed"));
        },
      }
    );
  };

  const refusal = send.error
    ? send.error instanceof RequestJsonError
      ? describeSendFailure(send.error.status, {
          error: send.error.message,
          code: send.error.code ?? undefined,
        })
      : describeSendFailure(null, { error: send.error.message })
    : null;

  return (
    <Modal
      open={open}
      title="New message"
      onCancel={onClose}
      onOk={handleSubmit}
      okText="Send"
      confirmLoading={send.isPending}
      okButtonProps={{ disabled: !canSend }}
      destroyOnHidden
    >
      {refusal && (
        <p
          role="alert"
          data-refusal-code={send.error instanceof RequestJsonError ? send.error.code ?? undefined : undefined}
          className="mb-4 rounded-lg bg-error-bg px-3 py-3 text-xs font-semibold leading-5 text-error"
        >
          {refusal}
        </p>
      )}
      <Field>
        <FieldLabel>Driver</FieldLabel>
        <Select value={driverId} onValueChange={setDriverId}>
          <FieldControl>
            <SelectTrigger className="w-full" aria-label="Driver">
              <SelectValue placeholder={drivers.isLoading ? "Loading drivers…" : "Choose a driver"} />
            </SelectTrigger>
          </FieldControl>
          <SelectContent>
            {activeDrivers.map((driver) => (
              <SelectItem key={driver.id} value={driver.id}>
                {driver.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field className="mt-4">
        <FieldLabel>Message</FieldLabel>
        <FieldControl>
          <Textarea
            value={body}
            onChange={(event) => handleBodyChange(event.target.value)}
            placeholder="Write a message to the driver…"
            rows={4}
            maxLength={MAX_BODY_LENGTH}
            aria-label="Message"
          />
        </FieldControl>
        <p className={`mt-1 text-right text-xs ${overLimit ? "text-error" : "text-muted-foreground"}`}>
          {trimmed.length}/{MAX_BODY_LENGTH}
        </p>
      </Field>
    </Modal>
  );
}
