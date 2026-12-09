"use client";

import * as React from "react";
import { Avatar as AntdAvatar } from "antd";

import { cn } from "@/lib/utils";
import {
  getDriverColor,
  getInitials,
  hashStringToIndex,
} from "@/lib/driver-colors";

type ImageLoadingStatus = "idle" | "loading" | "loaded" | "error";

export interface AvatarImageProps
  extends React.ComponentPropsWithoutRef<"img"> {
  onLoadingStatusChange?: (status: ImageLoadingStatus) => void;
}

const AvatarImage = React.forwardRef<HTMLImageElement, AvatarImageProps>(
  function AvatarImage(
    {
      className,
      onLoad,
      onError,
      onLoadingStatusChange,
      src,
      alt,
      ...props
    },
    forwardedRef
  ) {
    const imageRef = React.useRef<HTMLImageElement | null>(null);
    const statusChangeRef = React.useRef(onLoadingStatusChange);
    const handleRef = React.useCallback(
      (image: HTMLImageElement | null) => {
        imageRef.current = image;
        if (typeof forwardedRef === "function") {
          forwardedRef(image);
        } else if (forwardedRef) {
          forwardedRef.current = image;
        }
      },
      [forwardedRef]
    );

    React.useEffect(() => {
      statusChangeRef.current = onLoadingStatusChange;
    }, [onLoadingStatusChange]);

    React.useEffect(() => {
      const image = imageRef.current;
      const status: ImageLoadingStatus = !src
        ? "idle"
        : image?.complete
          ? image.naturalWidth > 0
            ? "loaded"
            : "error"
          : "loading";
      statusChangeRef.current?.(status);
    }, [src]);

    return (
      // eslint-disable-next-line @next/next/no-img-element -- adapter preserves arbitrary native img props and loading callbacks.
      <img
        ref={handleRef}
        src={src}
        alt={alt ?? ""}
        data-slot="avatar-image"
        className={cn("aspect-square size-full object-cover", className)}
        onLoad={(event) => {
          statusChangeRef.current?.("loaded");
          onLoad?.(event);
        }}
        onError={(event) => {
          statusChangeRef.current?.("error");
          onError?.(event);
        }}
        {...props}
      />
    );
  }
);

export interface AvatarFallbackProps
  extends React.ComponentPropsWithoutRef<"span"> {
  delayMs?: number;
}

const AvatarFallback = React.forwardRef<
  HTMLSpanElement,
  AvatarFallbackProps
>(function AvatarFallback(
  { className, delayMs = 0, ...props },
  ref
) {
  const [visible, setVisible] = React.useState(delayMs === 0);

  React.useEffect(() => {
    if (delayMs === 0) {
      setVisible(true);
      return;
    }

    setVisible(false);
    const timeout = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timeout);
  }, [delayMs]);

  if (!visible) return null;

  return (
    <span
      ref={ref}
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground",
        className
      )}
      {...props}
    />
  );
});

export type AvatarProps = React.ComponentPropsWithoutRef<"span">;

type AvatarElement = React.ReactElement<
  AvatarImageProps | AvatarFallbackProps
>;

/**
 * Ant Avatar adapter retaining the composable AvatarImage/AvatarFallback API.
 * The image stays visually and semantically hidden until its load event, so a
 * broken-image flash never replaces the deterministic fallback.
 */
const Avatar = React.forwardRef<HTMLSpanElement, AvatarProps>(function Avatar(
  { className, children, onClick, onError, ...props },
  ref
) {
  let image: AvatarElement | null = null;
  let fallback: AvatarElement | null = null;
  const otherChildren: React.ReactNode[] = [];

  React.Children.forEach(children, (child) => {
    if (React.isValidElement(child) && child.type === AvatarImage) {
      image = child as AvatarElement;
    } else if (React.isValidElement(child) && child.type === AvatarFallback) {
      fallback = child as AvatarElement;
    } else if (child != null) {
      otherChildren.push(child);
    }
  });

  const imageElement = image as React.ReactElement<AvatarImageProps> | null;
  const fallbackElement =
    (fallback as React.ReactElement<AvatarFallbackProps> | null) ??
    (otherChildren.length > 0 ? (
      <AvatarFallback>{otherChildren}</AvatarFallback>
    ) : null);
  const imageSource = imageElement?.props.src;
  const [loadState, setLoadState] = React.useState<{
    source: AvatarImageProps["src"];
    status: ImageLoadingStatus;
  }>({
    source: imageSource,
    status: imageElement ? "loading" : "idle",
  });
  const status =
    loadState.source === imageSource
      ? loadState.status
      : imageElement
        ? "loading"
        : "idle";
  const originalStatusChange = imageElement?.props.onLoadingStatusChange;

  const visual = (
    <span
      className="relative flex size-full items-center justify-center overflow-hidden rounded-[inherit]"
      onError={onError}
    >
      {imageElement
        ? React.cloneElement(imageElement, {
            "aria-hidden": status !== "loaded" || undefined,
            className: cn(
              "absolute inset-0 transition-opacity",
              status === "loaded" ? "opacity-100" : "opacity-0",
              imageElement.props.className
            ),
            onLoadingStatusChange: (nextStatus: ImageLoadingStatus) => {
              setLoadState({ source: imageSource, status: nextStatus });
              originalStatusChange?.(nextStatus);
            },
          })
        : null}
      {status !== "loaded" ? fallbackElement : null}
    </span>
  );

  return (
    <AntdAvatar
      ref={ref}
      icon={visual}
      onClick={
        onClick
          ? (event) => {
              if (event) {
                onClick(event as React.MouseEvent<HTMLSpanElement>);
              }
            }
          : undefined
      }
      data-slot="avatar"
      className={cn(
        "relative flex size-8 shrink-0 overflow-hidden rounded-full",
        className
      )}
      {...props}
    />
  );
});

const getAvatarColor = getDriverColor;

function AvatarWithInitials({
  name,
  seed,
  src,
  alt,
  className,
}: {
  name: string;
  seed?: string;
  src?: string | null;
  alt?: string;
  className?: string;
}) {
  const color = getAvatarColor(seed ?? name);
  return (
    <Avatar className={className}>
      {src ? <AvatarImage src={src} alt={alt ?? name} /> : null}
      <AvatarFallback className={cn(color.bg, color.fg)}>
        {getInitials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

export {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarWithInitials,
  getAvatarColor,
  getInitials,
  hashStringToIndex,
};
