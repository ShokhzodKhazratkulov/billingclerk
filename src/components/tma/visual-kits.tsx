import * as React from "react";
import Image from "next/image";

type KitVisualKind = "icon" | "image";
type KitTone = "info" | "error";

export interface TmaVisualKitProps {
  title: string;
  description: string;
  compact?: boolean;
  kind?: KitVisualKind;
  tone?: KitTone;
  icon?: React.ReactNode;
  imageSrc?: string;
  imageAlt?: string;
  imageClassName?: string;
  action?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
  };
  className?: string;
}

export function TmaVisualKit({
  kind = "icon",
  tone = "info",
  title,
  description,
  compact = false,
  icon,
  imageSrc,
  imageAlt = "",
  imageClassName,
  action,
  className = "",
}: TmaVisualKitProps) {
  const isError = tone === "error";
  return (
    <section
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      className={`tma-visual-kit rounded-2xl border p-4 ${compact ? "space-y-2" : "space-y-3"} ${className}`}
      style={{ borderColor: "var(--tma-separator)" }}
    >
      <div className={compact ? "min-h-12" : "min-h-16"}>
        {kind === "image" && imageSrc ? (
          <div className="tma-visual-kit-media">
            <Image
              src={imageSrc}
              width={compact ? 256 : 420}
              height={compact ? 256 : 420}
              alt={imageAlt}
              className={imageClassName ?? (compact ? "mx-auto h-20 w-auto" : "mx-auto h-28 w-auto")}
              unoptimized
            />
          </div>
        ) : (
          icon && (
            <div
              className={`flex min-h-14 items-center justify-center ${
                isError
                  ? "text-[var(--tma-destructive-text,#be2331)]"
                  : "text-[var(--tma-hint,#707579)]"
              }`}
            >
              {icon}
            </div>
          )
        )}
      </div>

      <div className="space-y-1 text-center">
        <h2 className="tma-type-title text-[var(--tma-text,#0a0a0a)]">{title}</h2>
        <p className="tma-type-body-small text-[var(--tma-hint,#707579)]">{description}</p>
      </div>

      {action && (
        <div className="pt-1">
          <button
            type="button"
            disabled={action.disabled}
            onClick={action.onClick}
            className="tma-quick-action w-full"
          >
            {action.label}
          </button>
        </div>
      )}
    </section>
  );
}
