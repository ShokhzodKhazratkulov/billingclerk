"use client";

import { Checkbox, Select } from "antd";
import {
  GMAIL_PROMOTIONS_LABEL_ID,
  GMAIL_SOCIAL_LABEL_ID,
} from "@/lib/gmail/intake-policy-shared";
import {
  GMAIL_LABEL_PREFIX,
  type GmailConnectionSummary,
  type GmailIntakeMode,
  type GmailLabelSummary,
  type GmailReplyCcMode,
  type GmailSendConfirmationMode,
} from "@/lib/gmail/types";

const CATEGORY_LABEL_NAMES: Readonly<Record<string, string>> = {
  [GMAIL_PROMOTIONS_LABEL_ID]: "Promotions",
  [GMAIL_SOCIAL_LABEL_ID]: "Social",
  CATEGORY_UPDATES: "Updates",
  CATEGORY_FORUMS: "Forums",
};

export function gmailSettingsLabelConnectionId(
  connection: Pick<GmailConnectionSummary, "id" | "canView" | "canManage">
): string | null {
  return connection.canView ? connection.id : null;
}

export function gmailIntakeLabelOptions(
  labels: readonly GmailLabelSummary[],
  selected: readonly string[]
): { id: string; name: string }[] {
  const byId = new Map(Object.entries(CATEGORY_LABEL_NAMES));
  for (const label of labels) {
    const systemName = CATEGORY_LABEL_NAMES[label.id];
    const userLabel =
      label.type === "user" && !label.name.startsWith(GMAIL_LABEL_PREFIX);
    if (systemName || userLabel) {
      byId.set(label.id, systemName ?? label.name);
    }
  }
  let unavailableIndex = 0;
  for (const id of selected) {
    if (!byId.has(id)) {
      unavailableIndex += 1;
      byId.set(id, `Saved private label ${unavailableIndex}`);
    }
  }
  return [...byId.entries()]
    .map(([id, name]) => ({ id, name }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

export function EmailIntakePreferences({
  mode,
  selectedLabelIds,
  labels,
  customLabelsRestricted = false,
  onModeChange,
  onSelectedLabelIdsChange,
}: {
  mode: GmailIntakeMode;
  selectedLabelIds: string[];
  labels: readonly GmailLabelSummary[];
  customLabelsRestricted?: boolean;
  onModeChange: (mode: GmailIntakeMode) => void;
  onSelectedLabelIdsChange: (labelIds: string[]) => void;
}) {
  const options = gmailIntakeLabelOptions(labels, selectedLabelIds);
  const toggle = (labelId: string, checked: boolean) => {
    onSelectedLabelIdsChange(
      checked
        ? [...new Set([...selectedLabelIds, labelId])]
        : selectedLabelIds.filter((id) => id !== labelId)
    );
  };
  return (
    <div className="space-y-4 pt-3">
      <div className="grid gap-1.5 text-sm font-medium">
        <label htmlFor="gmail-intake-mode">Incoming automation filter</label>
        <Select
          id="gmail-intake-mode"
          value={mode}
          onChange={(value) => onModeChange(value as GmailIntakeMode)}
          options={[
            { value: "AllExcept", label: "All mail except selected labels (blacklist)" },
            { value: "OnlySelected", label: "Only selected labels (whitelist)" },
          ]}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Controls which mail this inbox surfaces automatic labels and AI
        assistance for. It does not delete or hide Gmail mail, which remains
        browsable in Emails. Payment evidence intake reads money mail
        independently of these label rules, so a filtered-out email can still
        surface a payment card — use &quot;Mark sender as noise&quot; on that
        card in Decisions to stop it separately (review what&apos;s already
        suppressed on the Evidence page).
      </p>
      {customLabelsRestricted ? (
        <p role="status" className="rounded-md border p-2 text-xs text-muted-foreground">
          Custom Gmail label names stay private because you cannot view this
          inbox. Built-in categories and existing saved rules remain editable.
        </p>
      ) : null}
      {mode === "OnlySelected" && selectedLabelIds.length === 0 ? (
        <p role="status" className="rounded-md border border-warning/40 bg-warning-bg p-2 text-xs text-warning">
          No labels are selected, so incoming automation is paused.
        </p>
      ) : null}
      <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border p-2">
        {options.length > 0 ? (
          options.map((label) => (
            <Checkbox
              key={label.id}
              checked={selectedLabelIds.includes(label.id)}
              onChange={(event) => toggle(label.id, event.target.checked)}
              className="flex w-full items-center rounded-md px-2 py-2 text-sm hover:bg-surface-header"
            >
              <span className="min-w-0 flex-1 truncate">{label.name}</span>
            </Checkbox>
          ))
        ) : (
          <p className="p-2 text-sm text-muted-foreground">
            Gmail did not return any category or user labels.
          </p>
        )}
      </div>
    </div>
  );
}

export function EmailComposePreferences({
  sendConfirmationMode,
  replyCcMode,
  onSendConfirmationModeChange,
  onReplyCcModeChange,
}: {
  sendConfirmationMode: GmailSendConfirmationMode;
  replyCcMode: GmailReplyCcMode;
  onSendConfirmationModeChange: (mode: GmailSendConfirmationMode) => void;
  onReplyCcModeChange: (mode: GmailReplyCcMode) => void;
}) {
  return (
    <div className="space-y-5 pt-3">
      <div className="grid gap-1.5 text-sm font-medium">
        <label htmlFor="gmail-send-confirmation">Confirm before sending</label>
        <Select
          id="gmail-send-confirmation"
          value={sendConfirmationMode}
          onChange={(value) =>
            onSendConfirmationModeChange(value as GmailSendConfirmationMode)
          }
          options={[
            { value: "Never", label: "Never" },
            { value: "Replies", label: "Replies only" },
            { value: "Always", label: "Every email" },
          ]}
        />
        <p className="text-xs font-normal text-muted-foreground">
          The Gmail send request starts only after confirmation.
        </p>
      </div>
      <div className="grid gap-1.5 text-sm font-medium">
        <label htmlFor="gmail-reply-cc-mode">CC behavior on Reply</label>
        <Select
          id="gmail-reply-cc-mode"
          value={replyCcMode}
          onChange={(value) => onReplyCcModeChange(value as GmailReplyCcMode)}
          options={[
            { value: "Never", label: "Reply without CC" },
            { value: "Ask", label: "Ask before including CC" },
            { value: "Always", label: "Include CC automatically" },
          ]}
        />
        <p className="text-xs font-normal text-muted-foreground">
          Reply All remains available as an explicit action in every mode.
        </p>
      </div>
    </div>
  );
}
