import * as React from "react";

const MAPBOX_ATTRIBUTION_HREF = "https://www.mapbox.com/about/maps/";

export function MapboxServiceDisclosure({
  service,
  providerAttribution,
  className = "",
}: {
  service: "Directions" | "Search";
  providerAttribution?: string | null;
  className?: string;
}) {
  return (
    <p className={`text-xs leading-5 text-muted-foreground ${className}`.trim()}>
      <a
        className="font-semibold underline decoration-current/40 underline-offset-2 hover:decoration-current"
        href={MAPBOX_ATTRIBUTION_HREF}
        target="_blank"
        rel="noreferrer"
      >
        {service} powered by Mapbox
      </a>
      {providerAttribution ? ` · ${providerAttribution}` : null}
      {service === "Directions"
        ? " · Planning aid only—follow road signs, restrictions, current conditions, and traffic laws."
        : null}
    </p>
  );
}
