"use client";

import {
  useCallback,
  useEffect,
  forwardRef,
  useImperativeHandle,
  useRef,
  useState,
  type ButtonHTMLAttributes,
} from "react";
import {
  TextB,
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
  TextItalic,
  TextStrikethrough,
  TextUnderline,
} from "@/components/kit/icons";
import { cn } from "@/lib/utils";

export interface RichEmailValue {
  html: string;
  text: string;
}

export function emailTextToHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r?\n/g, "<br>");
}

const COMMANDS = [
  { command: "bold", label: "Bold", icon: TextB },
  { command: "italic", label: "Italic", icon: TextItalic },
  { command: "underline", label: "Underline", icon: TextUnderline },
  {
    command: "strikeThrough",
    label: "Strikethrough",
    icon: TextStrikethrough,
  },
  { command: "justifyLeft", label: "Align left", icon: TextAlignLeft },
  { command: "justifyCenter", label: "Align center", icon: TextAlignCenter },
  { command: "justifyRight", label: "Align right", icon: TextAlignRight },
] as const;

function EditorToolbarButton(
  props: ButtonHTMLAttributes<HTMLButtonElement>
) {
  const { className, ...rest } = props;
  return (
    <button
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-surface-header hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:bg-surface-sunken disabled:text-muted-foreground [&_svg]:size-5",
        className
      )}
      {...rest}
    />
  );
}

export interface EmailRichEditorProps {
  value: string;
  onChange: (value: RichEmailValue) => void;
  placeholder?: string;
  minHeightClass?: string;
  disabled?: boolean;
  id?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

export const EmailRichEditor = forwardRef<HTMLDivElement, EmailRichEditorProps>(function EmailRichEditor({
  value,
  onChange,
  placeholder = "Write your message…",
  minHeightClass = "min-h-48",
  disabled = false,
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}, forwardedRef) {
  const editorRef = useRef<HTMLDivElement>(null);
  const [activeCommands, setActiveCommands] = useState<Set<string>>(
    () => new Set()
  );
  useImperativeHandle(forwardedRef, () => editorRef.current as HTMLDivElement);

  const updateCommandState = useCallback(() => {
    const next = new Set<string>();
    for (const { command } of COMMANDS) {
      try {
        if (document.queryCommandState(command)) next.add(command);
      } catch {
        // Unsupported query commands simply remain unpressed.
      }
    }
    setActiveCommands(next);
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (
      editor &&
      editor.innerHTML !== value &&
      document.activeElement !== editor
    ) {
      editor.innerHTML = value;
    }
  }, [value]);

  useEffect(() => {
    const handleSelectionChange = () => {
      const anchor = document.getSelection()?.anchorNode;
      if (anchor && editorRef.current?.contains(anchor)) updateCommandState();
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => document.removeEventListener("selectionchange", handleSelectionChange);
  }, [updateCommandState]);

  const emitValue = () => {
    const editor = editorRef.current;
    if (!editor) return;
    onChange({
      html: editor.innerHTML,
      text: editor.innerText.replace(/\u00a0/g, " "),
    });
  };

  const format = (command: string) => {
    editorRef.current?.focus();
    document.execCommand(command);
    emitValue();
    updateCommandState();
  };

  return (
    <div className="overflow-hidden rounded-lg border bg-background focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
      <div
        className="flex items-center gap-0.5 border-b bg-muted/40 p-1"
        role="toolbar"
        aria-label="Email formatting"
      >
        {COMMANDS.map(({ command, label, icon: Icon }) => (
          <EditorToolbarButton
            key={command}
            type="button"
            disabled={disabled}
            aria-label={label}
            aria-pressed={activeCommands.has(command)}
            title={label}
            className={cn(
              activeCommands.has(command) &&
                "bg-surface-selected text-foreground"
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => format(command)}
          >
            <Icon aria-hidden="true" />
          </EditorToolbarButton>
        ))}
      </div>
      <div className="relative">
        <div
          ref={editorRef}
          id={id}
          role="textbox"
          aria-label={placeholder}
          aria-multiline="true"
          aria-disabled={disabled || undefined}
          aria-invalid={ariaInvalid || undefined}
          aria-describedby={ariaDescribedBy}
          contentEditable={!disabled}
          suppressContentEditableWarning
          data-placeholder={placeholder}
          onInput={emitValue}
          className={cn(
            "max-h-[42vh] overflow-y-auto px-3 py-2 text-sm leading-6 outline-none",
            "empty:before:pointer-events-none empty:before:text-muted-foreground empty:before:content-[attr(data-placeholder)]",
            minHeightClass,
            disabled && "cursor-not-allowed bg-surface-sunken text-muted-foreground"
          )}
        />
      </div>
    </div>
  );
});
