"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Dropdown, type MenuProps } from "antd";
import {
  Check,
  Envelope,
  GearSix,
  Plus,
  SignOut,
} from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { KitButton } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";
import { useDisconnectGmail } from "@/lib/hooks/use-gmail";
import {
  GMAIL_CONNECTION_STATUSES,
  type GmailConnectionSummary,
} from "@/lib/gmail/types";
import { HAULSPAN_IDENTITY } from "@/brand/identity";

const EmailSettingsDialog = dynamic(() =>
  import("@/components/email/email-settings-dialog").then(
    (module) => module.EmailSettingsDialog
  )
);

export function EmailAccountMenu({
  connections,
  connection,
  onSelect,
  onDisconnected,
}: {
  connections: GmailConnectionSummary[];
  connection: GmailConnectionSummary;
  onSelect: (id: string) => void;
  onDisconnected: () => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const disconnect = useDisconnectGmail();
  const confirm = useConfirm();

  const removeConnection = async () => {
    const approved = await confirm({
      title: "Disconnect Gmail?",
      body: `${HAULSPAN_IDENTITY.webProductName} will lose access to ${connection.emailAddress}. Existing email and Gmail labels stay in that mailbox.`,
      confirmLabel: "Disconnect",
    });
    if (!approved) return;
    disconnect.mutate(connection.id, {
      onSuccess: () => {
        onDisconnected();
        toast.success("Gmail disconnected.");
      },
      onError: (error) => toast.error(error.message),
    });
  };

  const items: MenuProps["items"] = [
    {
      key: "connections",
      type: "group",
      label: "Gmail accounts",
      children: connections.map((item) => ({
        key: item.id,
        label: (
          <span className="flex items-start gap-2">
            <Envelope className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.emailAddress}</span>
              <span className="block text-xs text-muted-foreground">
                {item.status === GMAIL_CONNECTION_STATUSES.ACTIVE
                  ? item.accessMode === "Private"
                    ? "Private inbox"
                    : `${item.accessMode} access`
                  : "Reconnect required"}
              </span>
            </span>
            {item.id === connection.id ? (
              <Check className="mt-0.5 shrink-0" aria-label="Selected" />
            ) : null}
          </span>
        ),
        onClick: () => onSelect(item.id),
      })),
    },
    ...(connection.canManage
      ? [
          { type: "divider" as const, key: "manage-divider" },
          {
            key: "add-account",
            label: (
              // eslint-disable-next-line @next/next/no-html-link-for-pages -- OAuth must leave the SPA for the provider redirect.
              <a href="/api/gmail/connect" className="flex items-center gap-2">
                <Plus aria-hidden="true" />
                Add another account
              </a>
            ),
          },
          {
            key: "manage-inbox",
            label: (
              <span className="flex items-center gap-2">
                <GearSix aria-hidden="true" />
                Manage inbox
              </span>
            ),
            onClick: () => setSettingsOpen(true),
          },
          {
            key: "disconnect",
            danger: true,
            disabled: disconnect.isPending,
            label: (
              <span className="flex items-center gap-2">
                <SignOut aria-hidden="true" />
                Disconnect account
              </span>
            ),
            onClick: () => void removeConnection(),
          },
        ]
      : []),
  ];

  return (
    <>
      <Dropdown
        menu={{ items }}
        trigger={["click"]}
        placement="bottomRight"
        overlayClassName="w-72"
      >
        <KitButton variant="outline" className="max-w-64 justify-start">
          <Envelope aria-hidden="true" />
          <span className="min-w-0 truncate">{connection.emailAddress}</span>
        </KitButton>
      </Dropdown>
      {settingsOpen ? (
        <EmailSettingsDialog
          connection={connection}
          open
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </>
  );
}
