"use client";

/**
 * Ant-native command/listbox boundary.
 *
 * Input and option actions use installed Ant primitives while this adapter owns
 * the command-specific composite behavior: filtering, active-descendant state,
 * Arrow/Home/End movement, Enter activation, and mouse selection. It replaces
 * the final cmdk dependency without changing the two product consumers.
 *
 * ZERO SERVER IMPORTS (C-8): browser-safe Ant + React only.
 */
import * as React from "react";
import {
  Button as AntButton,
  Input as AntInput,
  type ButtonProps as AntButtonProps,
  type InputProps as AntInputProps,
} from "antd";

import { MagnifyingGlass } from "@/components/kit/icons";
import { cn } from "@/lib/utils";

type CommandFilter = (
  value: string,
  search: string,
  keywords?: string[]
) => number;

type CommandContextValue = {
  activeValue: string | null;
  filter?: CommandFilter;
  label: string;
  listId: string;
  search: string;
  setActiveValue: (value: string | null) => void;
  setSearch: (value: string) => void;
  shouldFilter: boolean;
};

const CommandContext = React.createContext<CommandContextValue | null>(null);

function commandOptionId(listId: string, value: string): string {
  return `${listId}-option-${encodeURIComponent(value)}`;
}

function useCommandContext(component: string): CommandContextValue {
  const context = React.useContext(CommandContext);
  if (!context) throw new Error(`${component} must be rendered inside <Command>`);
  return context;
}

export interface CommandRootProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  filter?: CommandFilter;
  label?: string;
  shouldFilter?: boolean;
}

function visibleEnabledItems(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    root.querySelectorAll<HTMLButtonElement>(
      '[data-slot="command-item"]:not([hidden]):not(:disabled)'
    )
  );
}

function controlledInputValue(children: React.ReactNode): string | undefined {
  let value: string | undefined;
  React.Children.forEach(children, (child) => {
    if (value !== undefined || !React.isValidElement<{ children?: React.ReactNode; value?: string }>(child)) {
      return;
    }
    if (child.type === CommandInput && typeof child.props.value === "string") {
      value = child.props.value;
      return;
    }
    value = controlledInputValue(child.props.children);
  });
  return value;
}

function CommandRoot({
  children,
  className,
  filter,
  label = "Command results",
  onKeyDown,
  shouldFilter = true,
  tabIndex = -1,
  ...props
}: CommandRootProps) {
  const [internalSearch, setSearchState] = React.useState("");
  const [activeValue, setActiveValue] = React.useState<string | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const listId = React.useId();
  const search = controlledInputValue(children) ?? internalSearch;

  const setSearch = React.useCallback((value: string) => {
    setSearchState(value);
    setActiveValue(null);
  }, []);

  const moveActive = React.useCallback((direction: 1 | -1 | "first" | "last") => {
    const root = rootRef.current;
    if (!root) return;
    const items = visibleEnabledItems(root);
    if (items.length === 0) return;

    const currentIndex = items.findIndex(
      (item) => item.dataset.commandValue === activeValue
    );
    let nextIndex: number;
    if (direction === "first") nextIndex = 0;
    else if (direction === "last") nextIndex = items.length - 1;
    else if (currentIndex < 0) nextIndex = direction === 1 ? 0 : items.length - 1;
    else nextIndex = (currentIndex + direction + items.length) % items.length;

    const next = items[nextIndex];
    if (!next) return;
    setActiveValue(next.dataset.commandValue ?? null);
    next.scrollIntoView({ block: "nearest" });
  }, [activeValue]);

  const handleKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      moveActive(event.key === "Home" ? "first" : "last");
      return;
    }
    if (event.key === "Enter" && activeValue) {
      const active = visibleEnabledItems(event.currentTarget).find(
        (item) => item.dataset.commandValue === activeValue
      );
      if (active) {
        event.preventDefault();
        active.click();
      }
    }
  };

  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const items = visibleEnabledItems(root);
    setActiveValue((currentValue) => {
      const currentStillVisible = items.some(
        (item) => item.dataset.commandValue === currentValue
      );
      return currentStillVisible
        ? currentValue
        : (items[0]?.dataset.commandValue ?? null);
    });
  }, [children, search]);

  const context = React.useMemo<CommandContextValue>(
    () => ({
      activeValue,
      filter,
      label,
      listId,
      search,
      setActiveValue,
      setSearch,
      shouldFilter,
    }),
    [activeValue, filter, label, listId, search, setSearch, shouldFilter]
  );

  return (
    <CommandContext.Provider value={context}>
      <div
        {...props}
        ref={rootRef}
        data-slot="command"
        role="group"
        aria-label={label}
        tabIndex={tabIndex}
        onKeyDown={handleKeyDown}
        className={cn(
          "flex h-full w-full flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground",
          className
        )}
      >
        {children}
      </div>
    </CommandContext.Provider>
  );
}

export interface CommandInputProps
  extends Omit<AntInputProps, "onChange" | "value"> {
  value?: string;
  onValueChange?: (value: string) => void;
}

function CommandInput({
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  className,
  onValueChange,
  value,
  ...props
}: CommandInputProps) {
  const context = useCommandContext("CommandInput");
  const resolvedValue = value ?? context.search;

  return (
    <div
      data-slot="command-input-wrapper"
      className="flex min-h-12 items-center border-b border-border-strong px-3"
    >
      <AntInput
        {...props}
        data-slot="command-input"
        value={resolvedValue}
        variant="borderless"
        prefix={
          <MagnifyingGlass
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        }
        aria-controls={context.listId}
        aria-activedescendant={
          context.activeValue
            ? commandOptionId(context.listId, context.activeValue)
            : undefined
        }
        aria-expanded="true"
        aria-autocomplete="list"
        aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? context.label)}
        aria-labelledby={ariaLabelledBy}
        role="combobox"
        onChange={(event) => {
          context.setSearch(event.target.value);
          onValueChange?.(event.target.value);
        }}
        className={cn("min-h-10 text-sm", className)}
      />
    </div>
  );
}

function CommandList({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const context = useCommandContext("CommandList");
  return (
    <div
      {...props}
      id={context.listId}
      data-slot="command-list"
      role="listbox"
      aria-label={context.label}
      className={cn(
        "max-h-64 scroll-py-1 overflow-x-hidden overflow-y-auto p-1",
        className
      )}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="command-empty"
      role="status"
      className={cn("py-6 text-center text-sm text-muted-foreground", className)}
    />
  );
}

export interface CommandGroupProps extends React.HTMLAttributes<HTMLElement> {
  heading?: React.ReactNode;
}

function CommandGroup({
  children,
  className,
  heading,
  ...props
}: CommandGroupProps) {
  const headingId = React.useId();
  return (
    <section
      {...props}
      data-slot="command-group"
      role="group"
      aria-labelledby={heading ? headingId : undefined}
      className={cn("overflow-hidden p-1 text-popover-foreground", className)}
    >
      {heading ? (
        <div
          id={headingId}
          data-slot="command-group-heading"
          className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          {heading}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export interface CommandItemProps
  extends Omit<AntButtonProps, "block" | "onSelect" | "type" | "value"> {
  keywords?: string[];
  onSelect?: (value: string) => void;
  value: string;
}

function CommandItem({
  children,
  className,
  disabled,
  keywords,
  onClick,
  onMouseEnter,
  onSelect,
  value,
  ...props
}: CommandItemProps) {
  const context = useCommandContext("CommandItem");
  const selected = context.activeValue === value;
  const normalizedSearch = context.search.trim().toLocaleLowerCase();
  const visible =
    !context.shouldFilter ||
    normalizedSearch.length === 0 ||
    (context.filter
      ? context.filter(value, context.search, keywords) > 0
      : `${value} ${keywords?.join(" ") ?? ""}`
          .toLocaleLowerCase()
          .includes(normalizedSearch));

  return (
    <AntButton
      {...props}
      block
      type="text"
      id={commandOptionId(context.listId, value)}
      tabIndex={-1}
      hidden={!visible}
      disabled={disabled}
      role="option"
      aria-selected={selected}
      data-slot="command-item"
      data-command-value={value}
      data-selected={selected || undefined}
      onMouseEnter={(event) => {
        onMouseEnter?.(event);
        if (!event.defaultPrevented && !disabled) context.setActiveValue(value);
      }}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !disabled) onSelect?.(value);
      }}
      className={cn(
        "relative flex h-auto min-h-10 w-full cursor-pointer select-none items-center justify-start gap-3 rounded-md px-3 py-2 text-left text-sm",
        "data-[selected=true]:bg-surface-selected data-[selected=true]:text-foreground",
        "disabled:bg-surface-sunken disabled:text-muted-foreground",
        className
      )}
    >
      {children}
    </AntButton>
  );
}

const Command = Object.assign(CommandRoot, {
  Input: CommandInput,
  List: CommandList,
  Empty: CommandEmpty,
  Group: CommandGroup,
  Item: CommandItem,
});

export {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
};
