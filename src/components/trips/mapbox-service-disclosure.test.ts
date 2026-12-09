import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MapboxServiceDisclosure } from "./mapbox-service-disclosure";

describe("Mapbox off-map disclosure", () => {
  it("renders linked Directions credit and the driving-safety boundary", () => {
    const html = renderToStaticMarkup(
      React.createElement(MapboxServiceDisclosure, { service: "Directions" })
    );
    expect(html).toContain("Directions powered by Mapbox");
    expect(html).toContain("https://www.mapbox.com/about/maps/");
    expect(html).toContain(
      "follow road signs, restrictions, current conditions, and traffic laws"
    );
  });

  it("renders the bounded attribution returned with Search results", () => {
    const html = renderToStaticMarkup(
      React.createElement(MapboxServiceDisclosure, {
        service: "Search",
        providerAttribution: "© 2026 Mapbox and its suppliers.",
      })
    );
    expect(html).toContain("Search powered by Mapbox");
    expect(html).toContain("© 2026 Mapbox and its suppliers.");
    expect(html).not.toContain("Planning aid only");
  });
});
