import type { TmaVisualKitProps } from "./visual-kits";
import { House, Truck, Receipt, WarningCircle } from "@phosphor-icons/react";

export type TmaVisualKitPreset = Omit<TmaVisualKitProps, "action" | "className"> & {
  title: string;
  description: string;
};

export type TmaVisualKitId =
  | "openFromTelegram"
  | "noLoads"
  | "noSettlements"
  | "ownerSettlementPreview"
  | "loadLoadError"
  | "queryError"
  | "inspectionLinkInvalid"
  | "inspectionLinkExpired"
  | "inspectionLinkRevoked";

export const tmaVisualKitCatalog: Record<TmaVisualKitId, TmaVisualKitPreset> = {
  openFromTelegram: {
    kind: "icon",
    title: "Open this app from Telegram",
    description:
      "1) Open Telegram → your billing bot. 2) Tap Driver Mini App. 3) Return to My Loads to start.",
    icon: <House className="size-10" weight="duotone" />,
  },
  noLoads: {
    kind: "icon",
    title: "No loads assigned",
    description: "You’re all clear right now. New loads will appear instantly when dispatch assigns them.",
    icon: <Truck className="size-12" weight="duotone" />,
  },
  noSettlements: {
    kind: "icon",
    title: "No settlements yet",
    description: "No finalized settlement statements yet. Refresh when the week closes and payroll is posted.",
    icon: <Receipt className="size-12" weight="duotone" />,
  },
  ownerSettlementPreview: {
    kind: "icon",
    title: "Owner preview",
    description:
      "Owner accounts show no active driver settlement. Ask a driver to open the Mini App in Telegram to view their payroll statements.",
    icon: <Receipt className="size-12" weight="duotone" />,
  },
  loadLoadError: {
    kind: "icon",
    tone: "error",
    title: "Couldn’t load this load",
    description: "Try again to refresh this load, or return to your load list and reopen it.",
    icon: <WarningCircle className="size-12" weight="duotone" />,
  },
  inspectionLinkInvalid: {
    kind: "icon",
    tone: "error",
    title: "This link isn't valid",
    description: "The inspection token is no longer valid. Return to the load and start inspection again.",
    icon: <WarningCircle className="size-12" weight="duotone" />,
  },
  inspectionLinkExpired: {
    kind: "icon",
    tone: "error",
    title: "This link has expired",
    description: "The inspection link expired. Go back and generate a fresh inspection session on the load card.",
    icon: <WarningCircle className="size-12" weight="duotone" />,
  },
  inspectionLinkRevoked: {
    kind: "icon",
    tone: "error",
    title: "This link has been revoked",
    description: "The inspection was revoked from this load card. Start a new inspection to continue.",
    icon: <WarningCircle className="size-12" weight="duotone" />,
  },
  queryError: {
    kind: "icon",
    tone: "error",
    title: "Something went wrong",
    description: "Check your connection and retry. Telegram network issues can appear as temporary data load failures.",
    icon: <WarningCircle className="size-12" weight="duotone" />,
  },
};
