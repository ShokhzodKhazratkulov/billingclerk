"use client";

import {
  ArrowsClockwise,
  Columns,
  EnvelopeOpen,
  Funnel,
  MagnifyingGlass,
  Plus,
  X,
} from "@/components/kit/icons";
import {
  Checkbox,
  Input as AntdInput,
  Popover,
  Select as AntdSelect,
  Switch as AntdSwitch,
} from "antd";
import { KitButton } from "@/components/kit/button";
import { KitDatePicker } from "@/components/kit/date-picker";
import {
  GMAIL_LABEL_PREFIX,
  type GmailLabelSummary,
} from "@/lib/gmail/types";

function displayLabel(name: string): string {
  return name.startsWith(GMAIL_LABEL_PREFIX)
    ? name.slice(GMAIL_LABEL_PREFIX.length)
    : name;
}

export function EmailToolbar({
  labelId,
  labels,
  searchInput,
  exactMatch,
  from,
  to,
  splitView,
  selectedCount,
  canCompose,
  canSync,
  refreshing,
  markingRead,
  onLabelChange,
  onSearchInputChange,
  onExactMatchChange,
  onFromChange,
  onToChange,
  onSearch,
  onClearSearch,
  onRefresh,
  onOpenSync,
  onSplitViewChange,
  onMarkRead,
  onCompose,
}: {
  labelId: string;
  labels: GmailLabelSummary[];
  searchInput: string;
  exactMatch: boolean;
  from?: string;
  to?: string;
  splitView: boolean;
  selectedCount: number;
  canCompose: boolean;
  canSync: boolean;
  refreshing: boolean;
  markingRead: boolean;
  onLabelChange: (value: string) => void;
  onSearchInputChange: (value: string) => void;
  onExactMatchChange: (value: boolean) => void;
  onFromChange: (value: string | undefined) => void;
  onToChange: (value: string | undefined) => void;
  onSearch: () => void;
  onClearSearch: () => void;
  onRefresh: () => void;
  onOpenSync: () => void;
  onSplitViewChange: (value: boolean) => void;
  onMarkRead: () => void;
  onCompose: () => void;
}) {
  const hasFilters = exactMatch || Boolean(from || to);
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-2 border-b border-border-strong bg-card p-2">
      {canCompose ? (
        <KitButton
          size="icon"
          className="lg:hidden"
          onClick={onCompose}
          aria-label="New email"
          title="New email"
        >
          <Plus aria-hidden="true" />
        </KitButton>
      ) : null}
      <AntdSelect
        value={labelId}
        onChange={onLabelChange}
        className="w-36 lg:hidden"
        aria-label="Mail folder or label"
        options={labels.map((label) => ({
          value: label.id,
          label: displayLabel(label.name),
        }))}
      />

      {selectedCount > 0 ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="text-sm font-medium">
            {selectedCount} selected
          </span>
          <KitButton
            size="sm"
            variant="outline"
            disabled={markingRead}
            isLoading={markingRead}
            onClick={onMarkRead}
          >
            <EnvelopeOpen aria-hidden="true" />
            Mark as read
          </KitButton>
        </div>
      ) : (
        <form
          className="flex min-w-56 flex-1 items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            onSearch();
          }}
        >
          <div className="min-w-0 flex-1">
            <AntdInput
              type="search"
              name="gmail-search"
              value={searchInput}
              onChange={(event) => onSearchInputChange(event.target.value)}
              placeholder="Search mail"
              aria-label="Search mail"
              autoComplete="off"
              prefix={<MagnifyingGlass className="text-muted-foreground" aria-hidden="true" />}
              suffix={
                searchInput || hasFilters ? (
                  <KitButton
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground hover:bg-surface-header hover:text-foreground"
                    onClick={onClearSearch}
                    aria-label="Clear mail search"
                  >
                    <X aria-hidden="true" />
                  </KitButton>
                ) : undefined
              }
            />
          </div>
          <KitButton htmlType="submit" size="icon" variant="outline" aria-label="Search">
            <MagnifyingGlass aria-hidden="true" />
          </KitButton>
          <Popover
            trigger="click"
            placement="bottomRight"
            content={
              <div className="w-80 space-y-4">
                <Checkbox
                  checked={exactMatch}
                  onChange={(event) => onExactMatchChange(event.target.checked)}
                >
                  Exact phrase match
                </Checkbox>
                <div className="grid grid-cols-2 gap-2">
                  <div className="grid gap-1 text-xs font-medium">
                    <span>From</span>
                    <KitDatePicker
                      value={from}
                      onChange={onFromChange}
                      placeholder="Start date"
                      ariaLabel="Search from date"
                    />
                  </div>
                  <div className="grid gap-1 text-xs font-medium">
                    <span>To</span>
                    <KitDatePicker
                      value={to}
                      onChange={onToChange}
                      placeholder="End date"
                      ariaLabel="Search through date"
                    />
                  </div>
                </div>
                <KitButton className="w-full" onClick={onSearch}>
                  Apply filters
                </KitButton>
              </div>
            }
          >
            <KitButton
              size="icon"
              variant={hasFilters ? "secondary" : "ghost"}
              aria-label="Search filters"
            >
              <Funnel aria-hidden="true" />
            </KitButton>
          </Popover>
        </form>
      )}

      <KitButton
        size="icon"
        variant="ghost"
        aria-label="Refresh email"
        title="Refresh"
        disabled={refreshing}
        onClick={onRefresh}
      >
        <ArrowsClockwise
          className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined}
          aria-hidden="true"
        />
      </KitButton>
      {canSync ? (
        <KitButton size="sm" variant="outline" onClick={onOpenSync}>
          Sync
        </KitButton>
      ) : null}
      <label
        htmlFor="gmail-split-view"
        className="hidden items-center gap-2 text-xs text-muted-foreground xl:flex"
      >
        <Columns aria-hidden="true" />
        Split view
        <AntdSwitch
          id="gmail-split-view"
          checked={splitView}
          onChange={onSplitViewChange}
          aria-label="Enable split view"
        />
      </label>
    </div>
  );
}
