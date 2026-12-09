/** Client-safe display rules for GPS and phone LoadCheckin rows. */
export interface LoadCheckinView {
  id: string;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  source: "gps" | "phone";
  note: string | null;
  createdAt: string;
  driverName: string;
}

/** A partial/null coordinate pair is never a valid Maps destination. */
export function checkinMapsUrl(checkin: Pick<LoadCheckinView, "lat" | "lng">): string | null {
  if (checkin.lat == null || checkin.lng == null) return null;
  return `https://maps.google.com/?q=${checkin.lat},${checkin.lng}`;
}

export function checkinDisplay(
  checkin: Pick<LoadCheckinView, "source" | "note" | "lat" | "lng">
): { isPhone: boolean; note: string | null; mapsUrl: string | null } {
  return {
    isPhone: checkin.source === "phone",
    note: checkin.note?.trim() || null,
    mapsUrl: checkinMapsUrl(checkin),
  };
}
