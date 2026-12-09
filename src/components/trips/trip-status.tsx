"use client";

import { Badge, type BadgeVariant } from "@/components/kit/badge";
import type { TripStatus } from "@/lib/trips/vocabulary";

const STATUS_VARIANT: Record<TripStatus, BadgeVariant> = {
  Planning: "neutral",
  Ready: "info",
  Released: "warning",
  InProgress: "warning",
  AllDelivered: "success",
  Completed: "success",
  Cancelled: "error",
};

const STATUS_LABEL: Record<TripStatus, string> = {
  Planning: "Planning",
  Ready: "Ready to release",
  Released: "Released",
  InProgress: "In progress",
  AllDelivered: "All delivered",
  Completed: "Completed",
  Cancelled: "Cancelled",
};

export function TripStatusBadge({ status }: { status: TripStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>;
}
