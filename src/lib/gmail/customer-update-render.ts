import { checkinMapsUrl } from "@/lib/checkin-shared";
import { toDayStringUTC } from "@/lib/date-utils";

export interface CustomerUpdateGpsFact {
  id: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  createdAt: Date;
}

export interface CustomerUpdateRenderInput {
  organizationName: string;
  loadId: string;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  pickupDate: Date | null;
  promisedDeliveryDate: Date | null;
  delayReason: string | null;
  includeLatestGps: boolean;
  latestGps: CustomerUpdateGpsFact | null;
}

export interface CustomerUpdateRendered {
  subject: string;
  body: string;
}

function displayStatus(status: string): string {
  return status === "InTransit" ? "In Transit" : status;
}

function utcInstant(value: Date): string {
  return `${value.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function boundedLine(value: string, fallback: string): string {
  const cleaned = value.replace(/[\r\n]+/g, " ").trim().slice(0, 500);
  return cleaned || fallback;
}

/**
 * Deterministic and factual by construction: no model call, ETA inference,
 * reverse geocoding, ELD claim, or "current location" wording.
 */
export function renderGmailCustomerUpdate(
  input: CustomerUpdateRenderInput
): CustomerUpdateRendered {
  const reference = boundedLine(
    input.loadNumber ?? input.loadId,
    input.loadId
  );
  const lines = [
    "Hello,",
    "",
    `Here is the latest update for load ${reference}.`,
    "",
    `Status: ${boundedLine(displayStatus(input.status), "Unknown")}`,
    `Route: ${boundedLine(input.origin, "Unknown origin")} → ${boundedLine(
      input.destination,
      "Unknown destination"
    )}`,
  ];
  if (input.pickupDate) {
    lines.push(`Pickup date: ${toDayStringUTC(input.pickupDate)}`);
  }
  if (input.promisedDeliveryDate) {
    lines.push(
      `Promised delivery date: ${toDayStringUTC(
        input.promisedDeliveryDate
      )}`
    );
  }
  if (input.delayReason) {
    lines.push(`Delay reported: ${boundedLine(input.delayReason, "Reported")}`);
  }
  if (input.includeLatestGps) {
    if (input.latestGps) {
      const mapUrl = checkinMapsUrl(input.latestGps);
      lines.push(
        "",
        `Latest driver GPS check-in: ${input.latestGps.lat.toFixed(
          5
        )}, ${input.latestGps.lng.toFixed(5)}`,
        `Reported: ${utcInstant(input.latestGps.createdAt)}`
      );
      if (input.latestGps.accuracy != null) {
        lines.push(
          `Reported accuracy: ${Math.round(input.latestGps.accuracy)} meters`
        );
      }
      if (mapUrl) lines.push(`Map: ${mapUrl}`);
    } else {
      lines.push("", "Latest driver GPS check-in: not available.");
    }
  }
  lines.push(
    "",
    "Thank you,",
    boundedLine(input.organizationName, "Carrier")
  );

  return {
    subject: `Load ${reference}: status update`.slice(0, 998),
    body: lines.join("\n").slice(0, 100_000),
  };
}
