import * as React from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  Alert02Icon,
  FlaskConicalIcon,
  AlertCircleIcon,
  ApiIcon,
  ArrowDataTransferHorizontalIcon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowLeftDoubleIcon,
  ArrowReloadHorizontalIcon,
  ArrowRight01Icon,
  ArrowRightDoubleIcon,
  ArrowTurnBackwardIcon,
  ArrowTurnForwardIcon,
  ArrowUp01Icon,
  ArrowUpDownIcon,
  Attachment01Icon,
  BalanceScaleIcon,
  BanIcon,
  BarChartIcon,
  BubbleChatIcon,
  Building03Icon,
  Calendar03Icon,
  Call02Icon,
  Cancel01Icon,
  Car03Icon,
  ChartLineData01Icon,
  CheckmarkCircle02Icon,
  CircleIcon,
  ClipboardIcon,
  Clock01Icon,
  ColumnInsertIcon,
  ComputerIcon,
  Copy01Icon,
  DashboardSquare01Icon,
  Delete02Icon,
  Dollar01Icon,
  Download01Icon,
  DragDropVerticalIcon,
  Edit02Icon,
  File02Icon,
  FileExportIcon,
  FileSearchIcon,
  FileXIcon,
  FileZipIcon,
  FilterIcon,
  FlashIcon,
  Folder01Icon,
  FormIcon,
  FullScreenIcon,
  GarageIcon,
  GridTableIcon,
  HelpCircleIcon,
  HistoryIcon,
  IdentityCardIcon,
  InboxCheckIcon,
  InboxIcon,
  InformationCircleIcon,
  Invoice01Icon,
  Key01Icon,
  Link01Icon,
  Location01Icon,
  Loading03Icon,
  LockIcon,
  Logout01Icon,
  Mail01Icon,
  MailSend01Icon,
  Menu01Icon,
  MinusSignIcon,
  Moon02Icon,
  MoreHorizontalIcon,
  MoreVerticalIcon,
  Notification01Icon,
  PackageIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  Plug01Icon,
  PlusSignIcon,
  PrinterIcon,
  Queue01Icon,
  Robot01Icon,
  Route01Icon,
  ScissorIcon,
  Search01Icon,
  SecurityCheckIcon,
  Settings01Icon,
  Share01Icon,
  SparklesIcon,
  Sun03Icon,
  Target01Icon,
  TelephoneIcon,
  TextAlignCenterIcon,
  TextAlignLeftIcon,
  TextAlignRightIcon,
  TextBoldIcon,
  TextItalicIcon,
  TextStrikethroughIcon,
  TextUnderlineIcon,
  Tick02Icon,
  TimeScheduleIcon,
  TradeUpIcon,
  TruckIcon,
  Undo02Icon,
  Upload01Icon,
  UserGroupIcon,
  UserIcon,
  ViewIcon,
  WifiDisconnected01Icon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";

import { HAULSPAN_GEOMETRY } from "@/theme/geometry";

/**
 * Haulspan Command's desktop icon contract.
 *
 * Product code imports semantic names from this adapter instead of coupling
 * itself to a vendor. Hugeicons Stroke Rounded is MIT licensed, uses a crisp
 * 24px grid, and accepts one deliberately stronger stroke law so glyphs read
 * as confident controls rather than thin engineering wireframes.
 */
export type IconWeight =
  | "thin"
  | "light"
  | "regular"
  | "bold"
  | "fill"
  | "duotone";

export interface IconProps
  extends React.ComponentPropsWithoutRef<"svg">,
    React.RefAttributes<SVGSVGElement> {
  alt?: string;
  size?: string | number;
  weight?: IconWeight;
  mirrored?: boolean;
  spin?: boolean;
}

export type Icon = React.ForwardRefExoticComponent<IconProps>;

const FILLED_CIRCLE: IconSvgElement = [
  [
    "circle",
    {
      cx: "12",
      cy: "12",
      r: "9",
      fill: "currentColor",
      key: "0",
    },
  ],
];

/** Product-authored rail glyphs: a visible chassis plus a directional motion,
 * rather than a generic tiny chevron with no sidebar meaning. */
const RAIL_COLLAPSE_ICON: IconSvgElement = [
  [
    "rect",
    {
      x: "3",
      y: "4",
      width: "18",
      height: "16",
      rx: "3",
      stroke: "currentColor",
      key: "0",
    },
  ],
  ["path", { d: "M9 4V20", stroke: "currentColor", key: "1" }],
  [
    "path",
    {
      d: "M16 9L13 12L16 15",
      stroke: "currentColor",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      key: "2",
    },
  ],
];

const RAIL_EXPAND_ICON: IconSvgElement = [
  [
    "rect",
    {
      x: "3",
      y: "4",
      width: "18",
      height: "16",
      rx: "3",
      stroke: "currentColor",
      key: "0",
    },
  ],
  ["path", { d: "M9 4V20", stroke: "currentColor", key: "1" }],
  [
    "path",
    {
      d: "M13 9L16 12L13 15",
      stroke: "currentColor",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      key: "2",
    },
  ],
];

const STROKE_BY_WEIGHT: Record<IconWeight, number> = {
  thin: 1.5,
  light: 1.75,
  regular: 2.1,
  bold: 2.4,
  fill: 2.4,
  duotone: 2.1,
};

function defineIcon(
  displayName: string,
  glyph: IconSvgElement,
  filledGlyph?: IconSvgElement,
  defaultSpin = false
): Icon {
  const CommandIcon = React.forwardRef<SVGSVGElement, IconProps>(
    function CommandIcon(
      {
        size,
        weight = "regular",
        mirrored = false,
        spin,
        alt,
        "aria-label": ariaLabel,
        "aria-hidden": ariaHidden,
        color,
        className,
        style,
        strokeWidth,
        role,
        ...props
      },
      ref
    ) {
      const explicitLabel = ariaLabel ?? alt;
      const shouldSpin = spin ?? defaultSpin;
      const transform = mirrored
        ? [style?.transform, "scaleX(-1)"].filter(Boolean).join(" ")
        : style?.transform;

      return (
        <HugeiconsIcon
          {...props}
          ref={ref}
          icon={weight === "fill" && filledGlyph ? filledGlyph : glyph}
          size={size ?? HAULSPAN_GEOMETRY.icon.standard}
          strokeWidth={Number(strokeWidth ?? STROKE_BY_WEIGHT[weight])}
          color={color ?? "currentColor"}
          className={[
            "haulspan-icon",
            shouldSpin && "animate-spin motion-reduce:animate-none",
            className,
          ]
            .filter(Boolean)
            .join(" ")}
          data-haulspan-icon={displayName}
          aria-label={explicitLabel}
          aria-hidden={ariaHidden ?? (explicitLabel ? undefined : true)}
          role={role ?? (explicitLabel ? "img" : undefined)}
          style={{ ...style, transform }}
        />
      );
    }
  );
  CommandIcon.displayName = displayName;
  return CommandIcon;
}

export const ArrowClockwise = defineIcon("ArrowClockwise", ArrowReloadHorizontalIcon);
export const ArrowCounterClockwise = defineIcon("ArrowCounterClockwise", Undo02Icon);
export const ArrowDown = defineIcon("ArrowDown", ArrowDown01Icon);
export const ArrowLeft = defineIcon("ArrowLeft", ArrowLeft01Icon);
export const ArrowRight = defineIcon("ArrowRight", ArrowRight01Icon);
export const ArrowSquareOut = defineIcon("ArrowSquareOut", FileExportIcon);
export const ArrowBendUpLeft = defineIcon("ArrowBendUpLeft", ArrowTurnBackwardIcon);
export const ArrowBendUpRight = defineIcon("ArrowBendUpRight", ArrowTurnForwardIcon);
export const ArrowUUpLeft = ArrowBendUpLeft;
export const ArrowsClockwise = ArrowClockwise;
export const ArrowsDownUp = defineIcon("ArrowsDownUp", ArrowUpDownIcon);
export const ArrowsOutSimple = defineIcon("ArrowsOutSimple", FullScreenIcon);
export const ArrowUp = defineIcon("ArrowUp", ArrowUp01Icon);
export const ArrowsLeftRight = defineIcon("ArrowsLeftRight", ArrowDataTransferHorizontalIcon);
export const Bell = defineIcon("Bell", Notification01Icon);
export const Buildings = defineIcon("Buildings", Building03Icon);
export const Calendar = defineIcon("Calendar", Calendar03Icon);
export const CalendarBlank = Calendar;
export const Car = defineIcon("Car", Car03Icon);
export const CaretDown = defineIcon("CaretDown", ArrowDown01Icon);
export const CaretDoubleLeft = defineIcon("CaretDoubleLeft", ArrowLeftDoubleIcon);
export const CaretDoubleRight = defineIcon("CaretDoubleRight", ArrowRightDoubleIcon);
export const CaretLeft = defineIcon("CaretLeft", ArrowLeft01Icon);
export const CaretRight = defineIcon("CaretRight", ArrowRight01Icon);
export const CaretUp = defineIcon("CaretUp", ArrowUp01Icon);
export const ChartBar = defineIcon("ChartBar", BarChartIcon);
export const ChartLine = defineIcon("ChartLine", ChartLineData01Icon);
export const ChartLineUp = defineIcon("ChartLineUp", TradeUpIcon);
export const ChatCircleDots = defineIcon("ChatCircleDots", BubbleChatIcon);
export const Check = defineIcon("Check", Tick02Icon);
export const CheckCircle = defineIcon("CheckCircle", CheckmarkCircle02Icon);
export const Circle = defineIcon("Circle", CircleIcon, FILLED_CIRCLE);
export const CircleNotch = defineIcon("CircleNotch", Loading03Icon, undefined, true);
export const ClipboardText = defineIcon("ClipboardText", ClipboardIcon);
export const Clock = defineIcon("Clock", Clock01Icon);
export const ClockCountdown = defineIcon("ClockCountdown", TimeScheduleIcon);
export const ClockCounterClockwise = defineIcon("ClockCounterClockwise", HistoryIcon);
export const Columns = defineIcon("Columns", ColumnInsertIcon);
export const Copy = defineIcon("Copy", Copy01Icon);
export const CopySimple = Copy;
export const CurrencyDollar = defineIcon("CurrencyDollar", Dollar01Icon);
export const Desktop = defineIcon("Desktop", ComputerIcon);
export const DotsSixVertical = defineIcon("DotsSixVertical", DragDropVerticalIcon);
export const DotsThree = defineIcon("DotsThree", MoreHorizontalIcon);
export const DotsThreeVertical = defineIcon("DotsThreeVertical", MoreVerticalIcon);
export const DownloadSimple = defineIcon("DownloadSimple", Download01Icon);
export const Envelope = defineIcon("Envelope", Mail01Icon);
export const EnvelopeSimple = Envelope;
export const Eye = defineIcon("Eye", ViewIcon);
export const FileText = defineIcon("FileText", File02Icon);
export const FileMagnifyingGlass = defineIcon("FileMagnifyingGlass", FileSearchIcon);
export const FileX = defineIcon("FileX", FileXIcon);
export const FileZip = defineIcon("FileZip", FileZipIcon);
export const Funnel = defineIcon("Funnel", FilterIcon);
export const FunnelSimple = Funnel;
export const Folder = defineIcon("Folder", Folder01Icon);
export const Gear = defineIcon("Gear", Settings01Icon);
export const GearSix = Gear;
export const Garage = defineIcon("Garage", GarageIcon);
export const IdentificationCard = defineIcon("IdentificationCard", IdentityCardIcon);
export const Info = defineIcon("Info", InformationCircleIcon);
export const Key = defineIcon("Key", Key01Icon);
export const Lightning = defineIcon("Lightning", FlashIcon);
export const LinkSimple = defineIcon("LinkSimple", Link01Icon);
export const List = defineIcon("List", Menu01Icon);
export const Lock = defineIcon("Lock", LockIcon);
export const MagnifyingGlass = defineIcon("MagnifyingGlass", Search01Icon);
export const MapPin = defineIcon("MapPin", Location01Icon);
export const Minus = defineIcon("Minus", MinusSignIcon);
export const Moon = defineIcon("Moon", Moon02Icon);
export const NoteBlank = defineIcon("NoteBlank", File02Icon);
export const Package = defineIcon("Package", PackageIcon);
export const PaperPlaneTilt = defineIcon("PaperPlaneTilt", MailSend01Icon);
export const Paperclip = defineIcon("Paperclip", Attachment01Icon);
export const PauseCircle = defineIcon("PauseCircle", PauseCircleIcon);
export const PencilSimple = defineIcon("PencilSimple", Edit02Icon);
export const PencilSimpleLine = defineIcon("PencilSimpleLine", FormIcon);
export const Phone = defineIcon("Phone", TelephoneIcon);
export const PhoneCall = defineIcon("PhoneCall", Call02Icon);
export const Play = defineIcon("Play", PlayCircleIcon);
export const Plugs = defineIcon("Plugs", ApiIcon);
export const PlugsConnected = defineIcon("PlugsConnected", Plug01Icon);
export const Plus = defineIcon("Plus", PlusSignIcon);
export const Printer = defineIcon("Printer", PrinterIcon);
export const Prohibit = defineIcon("Prohibit", BanIcon);
export const Question = defineIcon("Question", HelpCircleIcon);
export const Queue = defineIcon("Queue", Queue01Icon);
export const Receipt = defineIcon("Receipt", Invoice01Icon);
export const Robot = defineIcon("Robot", Robot01Icon);
export const Route = defineIcon("Route", Route01Icon);
// A data-table/grid glyph. Do not map this semantic export to Hugeicons'
// `Table*` furniture family: Dispatch uses it for the records-table layout.
export const Rows = defineIcon("Rows", GridTableIcon);
export const Scales = defineIcon("Scales", BalanceScaleIcon);
export const Scissors = defineIcon("Scissors", ScissorIcon);
export const ShareNetwork = defineIcon("ShareNetwork", Share01Icon);
export const ShieldCheck = defineIcon("ShieldCheck", SecurityCheckIcon);
export const SignOut = defineIcon("SignOut", Logout01Icon);
export const Sparkle = defineIcon("Sparkle", SparklesIcon);
export const SquaresFour = defineIcon("SquaresFour", DashboardSquare01Icon);
export const Sun = defineIcon("Sun", Sun03Icon);
export const Target = defineIcon("Target", Target01Icon);
export const Timer = defineIcon("Timer", TimeScheduleIcon);
export const Trash = defineIcon("Trash", Delete02Icon);
export const Tray = defineIcon("Tray", InboxIcon);
export const TrendUp = defineIcon("TrendUp", TradeUpIcon);
export const Truck = defineIcon("Truck", TruckIcon);
export const UploadSimple = defineIcon("UploadSimple", Upload01Icon);
export const User = defineIcon("User", UserIcon);
export const Users = defineIcon("Users", UserGroupIcon);
export const UsersThree = Users;
export const Warning = defineIcon("Warning", Alert02Icon);
export const Flask = defineIcon("Flask", FlaskConicalIcon);
export const WarningCircle = defineIcon("WarningCircle", AlertCircleIcon);
export const Wrench = defineIcon("Wrench", Wrench01Icon);
export const WifiSlash = defineIcon("WifiSlash", WifiDisconnected01Icon);
export const X = defineIcon("X", Cancel01Icon);
export const EnvelopeOpen = defineIcon("EnvelopeOpen", InboxCheckIcon);
export const TextB = defineIcon("TextB", TextBoldIcon);
export const TextAlignCenter = defineIcon("TextAlignCenter", TextAlignCenterIcon);
export const TextAlignLeft = defineIcon("TextAlignLeft", TextAlignLeftIcon);
export const TextAlignRight = defineIcon("TextAlignRight", TextAlignRightIcon);
export const TextItalic = defineIcon("TextItalic", TextItalicIcon);
export const TextStrikethrough = defineIcon("TextStrikethrough", TextStrikethroughIcon);
export const TextUnderline = defineIcon("TextUnderline", TextUnderlineIcon);
export const RailCollapse = defineIcon("RailCollapse", RAIL_COLLAPSE_ICON);
export const RailExpand = defineIcon("RailExpand", RAIL_EXPAND_ICON);
