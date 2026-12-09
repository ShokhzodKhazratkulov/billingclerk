"use client";

import {
  CaretLeft,
  CaretRight,
  EnvelopeOpen,
  WarningCircle,
} from "@/components/kit/icons";
import { Checkbox, Skeleton } from "antd";
import { EmailRefreshWarning } from "@/components/email/email-refresh-warning";
import { EmailThreadRow } from "@/components/email/email-thread-pane";
import { EmptyState } from "@/components/empty-state";
import { KitButton } from "@/components/kit/button";
import type { GmailThreadPage } from "@/lib/gmail/types";

export function EmailThreadList({
  data,
  pending,
  error,
  searching,
  page,
  selectedThreadId,
  selectedIds,
  onSelectThread,
  onToggleSelected,
  onToggleAll,
  onRetry,
  onPrevious,
  onNext,
}: {
  data?: GmailThreadPage;
  pending: boolean;
  error?: Error | null;
  searching: boolean;
  page: number;
  selectedThreadId: string | null;
  selectedIds: Set<string>;
  onSelectThread: (threadId: string, trigger: HTMLButtonElement) => void;
  onToggleSelected: (threadId: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onRetry: () => void | Promise<unknown>;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const visible = data?.threads ?? [];
  const allSelected =
    visible.length > 0 && visible.every((thread) => selectedIds.has(thread.id));
  const someSelected = visible.some((thread) => selectedIds.has(thread.id));
  const start = visible.length ? (page - 1) * 25 + 1 : 0;
  const end = visible.length ? start + visible.length - 1 : 0;
  const estimate = Math.max(data?.resultSizeEstimate ?? 0, end);

  return (
    <section className="flex h-full min-h-0 flex-col border-r" aria-label="Email list">
      <div className="flex h-10 items-center gap-3 border-b px-3">
        <Checkbox
          checked={allSelected}
          indeterminate={!allSelected && someSelected}
          onChange={(event) => onToggleAll(event.target.checked)}
          aria-label="Select all visible conversations"
        />
        <span className="text-xs text-muted-foreground">
          {start}-{end} of {estimate}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [content-visibility:auto]">
        {error && data ? (
          <EmailRefreshWarning
            message="The latest conversations could not be loaded."
            onRetry={onRetry}
          />
        ) : null}
        {(data?.failedThreadCount ?? 0) > 0 ? (
          <EmailRefreshWarning
            message={`${data?.failedThreadCount} conversation${data?.failedThreadCount === 1 ? "" : "s"} could not be loaded. The rest of this page is still available.`}
            onRetry={onRetry}
          />
        ) : null}
        {pending ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton.Node key={index} active style={{ height: 80, width: "100%" }} />
            ))}
          </div>
        ) : error && !data ? (
          <EmptyState
            icon={WarningCircle}
            title="Could not load mail"
            description={error.message}
            action={
              <KitButton variant="outline" onClick={() => void onRetry()}>
                Retry
              </KitButton>
            }
          />
        ) : visible.length > 0 ? (
          visible.map((thread) => (
            <EmailThreadRow
              key={thread.id}
              thread={thread}
              selected={selectedThreadId === thread.id}
              checked={selectedIds.has(thread.id)}
              onCheckedChange={(checked) =>
                onToggleSelected(thread.id, checked)
              }
              onSelect={(trigger) => onSelectThread(thread.id, trigger)}
            />
          ))
        ) : (
          <EmptyState
            icon={EnvelopeOpen}
            title={searching ? "No matching conversations" : "This folder is empty"}
            description={searching ? "Try a different Gmail search." : undefined}
          />
        )}
      </div>
      <footer className="flex h-10 items-center justify-end gap-1 border-t px-2">
        <KitButton
          size="icon-sm"
          variant="ghost"
          disabled={page === 1}
          onClick={onPrevious}
          aria-label="Previous email page"
        >
          <CaretLeft aria-hidden="true" />
        </KitButton>
        <KitButton
          size="icon-sm"
          variant="ghost"
          disabled={!data?.nextPageToken}
          onClick={onNext}
          aria-label="Next email page"
        >
          <CaretRight aria-hidden="true" />
        </KitButton>
      </footer>
    </section>
  );
}
