"use client";

/**
 * Haulspan desktop Button mapping law, single source.
 *
 * ZERO SERVER IMPORTS (C-8): antd + the icon facade are browser-only; nothing here
 * touches db/with-org/qbo/pg.
 *
 * This is the single product-facing Button boundary. Product code imports it
 * instead of binding directly to Ant's prop vocabulary, while the TMA and
 * email-editor carve-outs keep their intentionally local native controls.
 *
 * BD-20 mapping law (exact, do not duplicate elsewhere):
 *   house default     -> antd type="primary"
 *   house destructive -> antd color="danger" variant="filled" (TINTED, not
 *                         `danger` solid — a plain `danger` prop renders a
 *                         solid red button, which is not the house's
 *                         text-on-tint destructive treatment)
 *   house outline     -> antd color="default" variant="filled" (legacy name,
 *                         deliberately no white bordered-button treatment)
 *   house secondary   -> antd color="default" variant="filled"
 *   house ghost       -> antd variant="text"
 *   house link        -> antd variant="link"
 *
 * Geometry is Ant-native and token-owned: compact 32px, standard 40px, large
 * 44px. The legacy size vocabulary remains source-compatible, but no product
 * action renders at the retired 24/28px house scale. Icon sizes are inherited
 * from the matching Ant Button component tokens and the shared CSS contract.
 *
 * `asChild` (~19 house call sites): antd has no Slot primitive. This
 * adapter's answer for the anchor-composition case is `href` pass-through —
 * antd's own Button already renders as `<a>` when given `href` (measured:
 * node_modules/antd/es/button/button.d.ts `ButtonProps.href`), so no extra
 * plumbing is needed here beyond typing it through. Non-anchor composition
 * sites are out of scope for P0b (budgeted per-family in later phases).
 *
 * `isLoading`: width-preserving overlay spinner, ported from the house
 * adapter — NOT antd's own `loading` prop, which injects a loading icon and
 * shifts layout (BD-20 explicitly rejects that).
 */
import * as React from "react";
import { Button as AntdButton, type ButtonProps as AntdButtonProps } from "antd";

import { cn } from "@/lib/utils";
import { CircleNotch } from "@/components/kit/icons";
import { HAULSPAN_GEOMETRY } from "@/theme/geometry";

export type KitButtonVariant =
  | "default"
  | "destructive"
  | "outline"
  | "secondary"
  | "ghost"
  | "link";

export type KitButtonSize =
  | "xs"
  | "sm"
  | "default"
  | "lg"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg";

type VariantMapping = Pick<AntdButtonProps, "type" | "color" | "variant">;

// BD-20 mapping law, verbatim (see file header).
const VARIANT_PROPS: Record<KitButtonVariant, VariantMapping> = {
  default: { type: "primary" },
  destructive: { color: "danger", variant: "filled" },
  outline: { color: "default", variant: "filled" },
  secondary: { color: "default", variant: "filled" },
  ghost: { variant: "text" },
  link: { variant: "link" },
};

// Legacy names collapse onto the three Ant-native geometry buckets.
const ANTD_BASE_SIZE: Record<KitButtonSize, "small" | "medium" | "large"> = {
  xs: "small",
  "icon-xs": "small",
  sm: "small",
  "icon-sm": "small",
  default: "medium",
  icon: "medium",
  lg: "large",
  "icon-lg": "large",
};

const ICON_ONLY_SIZES: ReadonlySet<KitButtonSize> = new Set([
  "icon",
  "icon-xs",
  "icon-sm",
  "icon-lg",
]);

export interface KitButtonProps
  extends Omit<AntdButtonProps, "type" | "color" | "variant" | "size" | "loading"> {
  variant?: KitButtonVariant;
  size?: KitButtonSize;
  /** DOM button type. antd spells this `htmlType` and spends its own `type`
   * prop on the variant channel (omitted above), but every house call site
   * writes plain `type="submit"` — accepting it here keeps those call sites
   * unchanged. `htmlType` still works and wins if both are given. */
  type?: "button" | "submit" | "reset";
  /** Width-preserving overlay spinner (see file header) — deliberately NOT
   * antd's own `loading` prop. */
  isLoading?: boolean;
}

export const KitButton = React.forwardRef<HTMLButtonElement | HTMLAnchorElement, KitButtonProps>(
  function KitButton(
    { variant = "default", size = "default", isLoading = false, disabled, style, className, children, type, htmlType, ...rest },
    ref
  ) {
    const mapping = VARIANT_PROPS[variant];
    const antdSize = ANTD_BASE_SIZE[size];
    const isIconOnly = ICON_ONLY_SIZES.has(size);

    return (
      <AntdButton
        ref={ref as React.Ref<HTMLButtonElement>}
        {...mapping}
        size={antdSize}
        htmlType={htmlType ?? type}
        disabled={disabled || isLoading}
        aria-busy={isLoading || undefined}
        data-slot="button"
        data-ui-size={size}
        data-ui-variant={variant}
        style={style}
        className={cn("bc-kit-button", isIconOnly && "p-0", className)}
        icon={
          isIconOnly
            ? isLoading
              ? <CircleNotch aria-hidden="true" />
              : children
            : undefined
        }
        {...rest}
      >
        {isIconOnly ? undefined : isLoading ? (
          <span style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
            <span
              style={{
                opacity: 0,
                display: "inline-flex",
                alignItems: "center",
                gap: HAULSPAN_GEOMETRY.spacing.iconText,
              }}
            >
              {children}
            </span>
            <span
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <CircleNotch aria-hidden="true" />
            </span>
          </span>
        ) : (
          children
        )}
      </AntdButton>
    );
  }
);

/** Migration alias: product families historically import `{ Button }`.
 * Keeping the name at the kit boundary makes each family conversion an
 * import-path change while the implementation remains the Ant adapter above. */
export const Button = KitButton;
export type ButtonProps = KitButtonProps;
