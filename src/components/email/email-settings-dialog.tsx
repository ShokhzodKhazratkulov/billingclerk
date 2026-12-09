"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Checkbox, Modal, Select, Skeleton, Switch, Tabs } from "antd";
import { toast } from "@/components/kit/toast";
import { EmailRefreshWarning } from "@/components/email/email-refresh-warning";
import {
  EmailComposePreferences,
  EmailIntakePreferences,
  gmailSettingsLabelConnectionId,
} from "@/components/email/email-mailbox-preferences";
import { EmailRichEditor } from "@/components/email/email-rich-editor";
import { KitButton } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import {
  useGmailSettings,
  useGmailLabels,
  useUpdateGmailSettings,
  type GmailConnectionSettings,
  type GmailMemberOption,
} from "@/lib/hooks/use-gmail";
import {
  GMAIL_ACCESS_MODES,
  type GmailAccessMode,
  type GmailConnectionSummary,
  type GmailIntakeMode,
  type GmailReplyCcMode,
  type GmailSendConfirmationMode,
} from "@/lib/gmail/types";

const GRANT_ROLES = [
  { value: "owner", label: "Owners" },
  { value: "admin", label: "Administrators" },
  { value: "dispatcher", label: "Dispatchers" },
  { value: "accountant", label: "Accountants" },
  { value: "readonly", label: "Read-only users" },
] as const;

const ACCESS_COPY: Record<GmailAccessMode, string> = {
  Everyone: "Every active office member of this company can view this inbox. Drivers cannot access email.",
  Roles: "Only members with the selected company roles can use this inbox.",
  Users: "Only the selected company members can use this inbox.",
  Private: "Only the person who connected this Gmail account can use it.",
};

function optionIdentity(option: GmailMemberOption): string | null {
  return option.userId ?? (option.email !== undefined ? option.id : null);
}

function optionLabel(option: GmailMemberOption): string {
  const name = option.name ?? option.user?.name;
  const email = option.email ?? option.user?.email;
  return name ? `${name}${email ? ` · ${email}` : ""}` : email ?? option.id;
}

function sameStringSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const rightValues = new Set(right);
  return left.every((value) => rightValues.has(value));
}

function EmailSettingsForm({
  connection,
  initial,
  onDirtyChange,
  onRequestClose,
  onSaved,
}: {
  connection: GmailConnectionSummary;
  initial: GmailConnectionSettings;
  onDirtyChange: (dirty: boolean) => void;
  onRequestClose: () => void;
  onSaved: () => void;
}) {
  const update = useUpdateGmailSettings();
  const labels = useGmailLabels(gmailSettingsLabelConnectionId(connection));
  const [accessMode, setAccessMode] = useState(initial.accessMode);
  const [roleGrants, setRoleGrants] = useState(initial.roleGrants);
  const [userGrants, setUserGrants] = useState(initial.userGrants);
  const [signatureHtml, setSignatureHtml] = useState(
    initial.signatureHtml ?? ""
  );
  const [signatureEnabled, setSignatureEnabled] = useState(
    initial.signatureEnabled
  );
  const [signatureOnNew, setSignatureOnNew] = useState(
    initial.signatureOnNew
  );
  const [signatureOnReply, setSignatureOnReply] = useState(
    initial.signatureOnReply
  );
  const [intakeMode, setIntakeMode] = useState<GmailIntakeMode>(
    initial.intakeMode
  );
  const [intakeLabelIds, setIntakeLabelIds] = useState(
    initial.intakeLabelIds
  );
  const [sendConfirmationMode, setSendConfirmationMode] =
    useState<GmailSendConfirmationMode>(initial.sendConfirmationMode);
  const [replyCcMode, setReplyCcMode] = useState<GmailReplyCcMode>(
    initial.replyCcMode
  );
  const memberOptions = useMemo(() => {
    const source = initial.eligibleUsers ?? [];
    const byId = new Map<string, GmailMemberOption>();
    for (const member of source) {
      const id = optionIdentity(member);
      if (id && member.status !== "suspended") byId.set(id, member);
    }
    return [...byId.entries()];
  }, [initial.eligibleUsers]);
  const dirty =
    accessMode !== initial.accessMode ||
    !sameStringSet(roleGrants, initial.roleGrants) ||
    !sameStringSet(userGrants, initial.userGrants) ||
    signatureHtml.trim() !== (initial.signatureHtml ?? "").trim() ||
    signatureEnabled !== initial.signatureEnabled ||
    signatureOnNew !== initial.signatureOnNew ||
    signatureOnReply !== initial.signatureOnReply ||
    intakeMode !== initial.intakeMode ||
    !sameStringSet(intakeLabelIds, initial.intakeLabelIds) ||
    sendConfirmationMode !== initial.sendConfirmationMode ||
    replyCcMode !== initial.replyCcMode;

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const toggleRole = (role: string, checked: boolean) => {
    setRoleGrants((current) =>
      checked
        ? [...new Set([...current, role])]
        : current.filter((value) => value !== role)
    );
  };
  const toggleUser = (userId: string, checked: boolean) => {
    setUserGrants((current) =>
      checked
        ? [...new Set([...current, userId])]
        : current.filter((value) => value !== userId)
    );
  };
  const save = () => {
    if (accessMode === "Roles" && roleGrants.length === 0) {
      toast.error("Choose at least one role.");
      return;
    }
    if (accessMode === "Users" && userGrants.length === 0) {
      toast.error("Choose at least one user.");
      return;
    }
    update.mutate(
      {
        connectionId: connection.id,
        patch: {
          settingsVersion: initial.settingsVersion,
          accessMode,
          roleGrants: accessMode === "Roles" ? roleGrants : [],
          userGrants: accessMode === "Users" ? userGrants : [],
          signatureHtml: signatureHtml.trim() || null,
          signatureEnabled,
          signatureOnNew,
          signatureOnReply,
          intakeMode,
          intakeLabelIds,
          sendConfirmationMode,
          replyCcMode,
        },
      },
      {
        onSuccess: () => {
          toast.success("Inbox settings saved.");
          onSaved();
        },
        onError: (error) => toast.error(error.message),
      }
    );
  };

  return (
    <>
      <Tabs
        defaultActiveKey="permissions"
        items={[
          {
            key: "permissions",
            label: "Permissions",
            children: (
              <div className="space-y-4 pt-3">
                <div className="grid gap-1.5 text-sm font-medium">
                  <span>Who can view and use this inbox?</span>
                  <Select
                    value={accessMode}
                    onChange={(value) => setAccessMode(value as GmailAccessMode)}
                    aria-label="Inbox access mode"
                    options={GMAIL_ACCESS_MODES.map((mode) => ({
                      value: mode,
                      label: mode === "Private" ? "Only for me" : mode,
                    }))}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {ACCESS_COPY[accessMode]}
                </p>
                {accessMode === "Roles" ? (
                  <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">
                    {GRANT_ROLES.map((role) => (
                      <Checkbox
                        key={role.value}
                        className="flex items-center gap-2 text-sm"
                        checked={roleGrants.includes(role.value)}
                        onChange={(event) =>
                          toggleRole(role.value, event.target.checked)
                        }
                      >
                        {role.label}
                      </Checkbox>
                    ))}
                  </div>
                ) : null}
                {accessMode === "Users" ? (
                  <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border p-3">
                    {memberOptions.length > 0 ? (
                      memberOptions.map(([id, member]) => (
                        <Checkbox
                          key={id}
                          className="flex items-center gap-2 text-sm"
                          checked={userGrants.includes(id)}
                          onChange={(event) =>
                            toggleUser(id, event.target.checked)
                          }
                        >
                          <span className="min-w-0 truncate">
                            {optionLabel(member)}
                          </span>
                        </Checkbox>
                      ))
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        No active team members are available.
                      </p>
                    )}
                    {userGrants
                      .filter((id) => !memberOptions.some(([value]) => value === id))
                      .map((id) => (
                        <Checkbox
                          key={id}
                          className="flex items-center gap-2 text-sm"
                          checked
                          onChange={(event) =>
                            toggleUser(id, event.target.checked)
                          }
                        >
                          Existing member access
                        </Checkbox>
                      ))}
                  </div>
                ) : null}
              </div>
            ),
          },
          {
            key: "intake",
            label: "Intake",
            children: (
              <>
                <EmailIntakePreferences
                  mode={intakeMode}
                  selectedLabelIds={intakeLabelIds}
                  labels={labels.data ?? []}
                  customLabelsRestricted={!connection.canView}
                  onModeChange={setIntakeMode}
                  onSelectedLabelIdsChange={setIntakeLabelIds}
                />
                {labels.error ? (
                  <EmailRefreshWarning
                    message="Gmail labels could not be refreshed. Saved selections are preserved."
                    onRetry={() => labels.refetch()}
                    className="mt-3 rounded-lg border"
                  />
                ) : null}
              </>
            ),
          },
          {
            key: "compose",
            label: "Compose",
            children: (
              <EmailComposePreferences
                sendConfirmationMode={sendConfirmationMode}
                replyCcMode={replyCcMode}
                onSendConfirmationModeChange={setSendConfirmationMode}
                onReplyCcModeChange={setReplyCcMode}
              />
            ),
          },
          {
            key: "signature",
            label: "Signature",
            children: (
              <div className="space-y-4 pt-3">
                <div className="flex items-center justify-between gap-4 rounded-lg border p-3 text-sm font-medium">
                  <label htmlFor="gmail-signature-enabled">
                    Add this signature when the composer toggle is enabled
                  </label>
                  <Switch
                    id="gmail-signature-enabled"
                    checked={signatureEnabled}
                    onChange={setSignatureEnabled}
                  />
                </div>
                <div className="grid gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="gmail-signature-on-new">
                      New email and forward
                    </label>
                    <Switch
                      id="gmail-signature-on-new"
                      checked={signatureOnNew}
                      disabled={!signatureEnabled}
                      onChange={setSignatureOnNew}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="gmail-signature-on-reply">Replies</label>
                    <Switch
                      id="gmail-signature-on-reply"
                      checked={signatureOnReply}
                      disabled={!signatureEnabled}
                      onChange={setSignatureOnReply}
                    />
                  </div>
                </div>
                <EmailRichEditor
                  value={signatureHtml}
                  onChange={(value) => setSignatureHtml(value.html)}
                  placeholder="Company email signature"
                  minHeightClass="min-h-32"
                />
                <p className="text-xs text-muted-foreground">
                  Links and basic formatting are preserved. Unsafe markup is
                  removed by the server when you save.
                </p>
              </div>
            ),
          },
        ]}
      />
      <div className="-mx-6 -mb-6 mt-4 flex flex-col-reverse gap-2 rounded-b-lg border-t bg-muted/30 p-4 sm:flex-row sm:justify-end">
        <KitButton variant="outline" onClick={onRequestClose}>
          Cancel
        </KitButton>
        <KitButton disabled={update.isPending} isLoading={update.isPending} onClick={save}>
          Save settings
        </KitButton>
      </div>
    </>
  );
}

export function EmailSettingsDialog({
  connection,
  open,
  onClose,
}: {
  connection: GmailConnectionSummary;
  open: boolean;
  onClose: () => void;
}) {
  const settings = useGmailSettings(connection.id, open);
  const [dirty, setDirty] = useState(false);
  const closePending = useRef(false);
  const confirm = useConfirm();
  const requestClose = async () => {
    if (closePending.current) return;
    closePending.current = true;
    try {
      if (
        dirty &&
        !(await confirm({
          title: "Discard inbox setting changes?",
          body: "Your unsaved inbox preference changes will be lost.",
          confirmLabel: "Discard changes",
        }))
      ) {
        return;
      }
      onClose();
    } finally {
      closePending.current = false;
    }
  };
  return (
    <Modal
      open={open}
      onCancel={() => void requestClose()}
      title={
        <>
          Email settings
          <div className="text-xs font-normal text-muted-foreground">
            {connection.emailAddress}
          </div>
        </>
      }
      footer={null}
      width={672}
      styles={{ body: { maxHeight: "90vh", overflowY: "auto" } }}
    >
      {settings.isPending && !settings.data ? (
        <div className="space-y-3">
          <Skeleton.Node active style={{ height: 40, width: "100%" }} />
          <Skeleton.Node active style={{ height: 176, width: "100%" }} />
        </div>
      ) : !settings.data ? (
        <div role="alert" className="space-y-3 text-sm text-destructive">
          <p>{settings.error?.message ?? "Could not load inbox settings."}</p>
          <KitButton variant="outline" onClick={() => void settings.refetch()}>
            Retry
          </KitButton>
        </div>
      ) : (
        <>
          {settings.error ? (
            <EmailRefreshWarning
              message="The latest inbox settings could not be loaded."
              onRetry={() => settings.refetch()}
              className="rounded-lg border"
            />
          ) : null}
          <EmailSettingsForm
            key={settings.data.settingsVersion}
            connection={connection}
            initial={settings.data}
            onDirtyChange={setDirty}
            onRequestClose={() => void requestClose()}
            onSaved={() => {
              setDirty(false);
              onClose();
            }}
          />
        </>
      )}
    </Modal>
  );
}
