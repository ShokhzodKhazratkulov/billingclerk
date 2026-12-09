"use client";

import {
  CaretDoubleLeft,
  CaretDoubleRight,
  ChatCircleDots,
  Envelope,
  FileMagnifyingGlass,
  Folder,
  Info,
  PaperPlaneTilt,
  Plus,
  Robot,
  Sparkle,
  Tray,
  Trash,
} from "@/components/kit/icons";
import { Tooltip } from "antd";
import { KitButton } from "@/components/kit/button";
import {
  GMAIL_LABEL_PREFIX,
  type GmailLabelSummary,
} from "@/lib/gmail/types";
import { cn } from "@/lib/utils";

const FOLDERS = [
  { id: "INBOX", label: "Inbox", icon: Tray },
  { id: "SENT", label: "Sent", icon: PaperPlaneTilt },
  { id: "TRASH", label: "Trash", icon: Trash },
] as const;

const AI_CAPABILITIES = [
  { label: "Email integration", icon: Envelope },
  { label: "Intelligent suggestions", icon: Sparkle },
  { label: "Customer updates", icon: PaperPlaneTilt },
  { label: "AI dialogue", icon: ChatCircleDots },
  { label: "Document auditing", icon: FileMagnifyingGlass },
] as const;

function displayLabel(name: string): string {
  return name.startsWith(GMAIL_LABEL_PREFIX)
    ? name.slice(GMAIL_LABEL_PREFIX.length)
    : name;
}

export function EmailSidebar({
  collapsed,
  labelId,
  labels,
  canSend,
  onToggle,
  onCompose,
  onChooseLabel,
}: {
  collapsed: boolean;
  labelId: string;
  labels: GmailLabelSummary[];
  canSend: boolean;
  onToggle: () => void;
  onCompose: () => void;
  onChooseLabel: (labelId: string) => void;
}) {
  const userLabels = labels.filter(
    (label) =>
      label.type === "user" && label.name.startsWith(GMAIL_LABEL_PREFIX)
  );

  return (
    <>
      <aside
        className={cn(
          "hidden min-h-0 shrink-0 border-r border-border-strong bg-surface-sunken transition-[width] duration-200 motion-reduce:transition-none lg:flex lg:flex-col",
          collapsed ? "w-16" : "w-56"
        )}
      >
        <div className="flex items-center justify-end p-2">
          <KitButton
            size="icon-sm"
            variant="ghost"
            onClick={onToggle}
            aria-label={collapsed ? "Expand email sidebar" : "Collapse email sidebar"}
          >
            {collapsed ? (
              <CaretDoubleRight aria-hidden="true" />
            ) : (
              <CaretDoubleLeft aria-hidden="true" />
            )}
          </KitButton>
        </div>
        {canSend ? (
          <div className="px-2 pb-3">
            <KitButton
              className={cn("w-full", collapsed && "px-0")}
              onClick={onCompose}
              aria-label="New email"
              title="New email"
            >
              <Plus aria-hidden="true" />
              {!collapsed && "New email"}
            </KitButton>
          </div>
        ) : null}
        <nav aria-label="Mail folders" className="space-y-1 px-2">
          {FOLDERS.map((folder) => {
            const Icon = folder.icon;
            const count = labels.find(
              (item) => item.id === folder.id
            )?.messagesUnread;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => onChooseLabel(folder.id)}
                className={cn(
                  "flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-header",
                  collapsed && "justify-center px-0",
                  labelId === folder.id && "bg-surface-selected font-semibold shadow-[inset_3px_0_0_var(--primary)]"
                )}
                title={folder.label}
                aria-label={folder.label}
                aria-current={labelId === folder.id ? "page" : undefined}
              >
                <Icon aria-hidden="true" />
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate">
                      {folder.label}
                    </span>
                    {count ? (
                      <span className="text-xs tabular-nums">{count}</span>
                    ) : null}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        <div className="mt-5 min-h-0 flex-1 overflow-y-auto px-2">
          {!collapsed && (
            <div className="mb-2 flex items-center gap-2 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Robot aria-hidden="true" />
              <span className="flex-1">Labels</span>
              <Tooltip
                title="AI automatically creates and categorizes labels from incoming email content."
                styles={{ root: { maxWidth: 256 } }}
              >
                <KitButton
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="hover:bg-surface-header"
                  aria-label="About AI labels"
                >
                  <Info aria-hidden="true" />
                </KitButton>
              </Tooltip>
            </div>
          )}
          <div className="space-y-1">
            {userLabels.map((label) => (
              <button
                key={label.id}
                type="button"
                onClick={() => onChooseLabel(label.id)}
                className={cn(
                  "flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-header",
                  collapsed && "justify-center px-0",
                  labelId === label.id && "bg-surface-selected font-semibold shadow-[inset_3px_0_0_var(--primary)]"
                )}
                title={displayLabel(label.name)}
                aria-label={displayLabel(label.name)}
                aria-current={labelId === label.id ? "page" : undefined}
              >
                <Folder className="text-warning" aria-hidden="true" />
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate">
                      {displayLabel(label.name)}
                    </span>
                    {label.messagesUnread > 0 ? (
                      <span className="text-xs tabular-nums">
                        {label.messagesUnread}
                      </span>
                    ) : null}
                  </>
                )}
              </button>
            ))}
          </div>
        </div>

        {!collapsed && (
          <div className="m-2 rounded-lg border border-border-strong bg-card p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <Robot className="text-primary" aria-hidden="true" />
              Email AI
              <span className="ml-auto rounded-full bg-success-bg px-1.5 py-0.5 text-2xs text-success">
                Active
              </span>
            </div>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              {AI_CAPABILITIES.map(({ label, icon: Icon }) => (
                <li key={label} className="flex items-center gap-2">
                  <Icon aria-hidden="true" />
                  {label}
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </>
  );
}
