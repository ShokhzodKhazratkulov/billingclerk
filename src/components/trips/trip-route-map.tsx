"use client";

import * as React from "react";
import type {
  GeoJSONSource,
  Map as MapboxMap,
  Marker as MapboxMarker,
} from "mapbox-gl";
import type {
  RoutableTripRoutePoint,
  TripRouteLeg,
} from "@/lib/trips/route-plan";

const ROUTE_SOURCE_ID = "haulspan-trip-route";

interface RouteMarkerEntry {
  marker: MapboxMarker;
  element: HTMLButtonElement;
  point: RoutableTripRoutePoint;
}

function routeMarkerClassName(
  point: RoutableTripRoutePoint,
  selected: boolean
): string {
  return [
    "flex size-11 items-center justify-center rounded-full border-2 font-mono text-xs font-black shadow-lg transition-transform motion-reduce:transition-none",
    "focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-white/80",
    selected
      ? "scale-125 border-white bg-primary text-primary-foreground"
      : point.kind === "stop"
        ? "border-white bg-[#07111f] text-white hover:scale-110"
        : "border-[#07111f] bg-[#f59e0b] text-[#07111f] hover:scale-110",
  ].join(" ");
}

function featureCollection(
  legs: readonly TripRouteLeg[]
): Parameters<GeoJSONSource["setData"]>[0] {
  return {
    type: "FeatureCollection",
    features: legs.map((leg) => ({
      type: "Feature",
      properties: {
        index: leg.index,
        loadState: leg.loadState,
        onboardUnits: leg.onboardUnits,
      },
      geometry: { type: "LineString", coordinates: leg.geometry },
    })),
  };
}

function fitRoute(map: MapboxMap, points: readonly RoutableTripRoutePoint[]): void {
  if (points.length === 0) return;
  if (points.length === 1) {
    map.flyTo({
      center: [points[0].longitude, points[0].latitude],
      zoom: 10,
      essential: false,
    });
    return;
  }
  let west = points[0].longitude;
  let east = points[0].longitude;
  let south = points[0].latitude;
  let north = points[0].latitude;
  for (const point of points.slice(1)) {
    west = Math.min(west, point.longitude);
    east = Math.max(east, point.longitude);
    south = Math.min(south, point.latitude);
    north = Math.max(north, point.latitude);
  }
  map.fitBounds([[west, south], [east, north]], {
    padding: { top: 72, right: 72, bottom: 72, left: 72 },
    maxZoom: 11,
    duration: 650,
    essential: false,
  });
}

export function TripRouteMap({
  publicToken,
  styleUrl,
  points,
  legs,
  selectedPointId,
  onSelectPoint,
  className = "",
}: {
  publicToken: string | null;
  styleUrl: string;
  points: readonly RoutableTripRoutePoint[];
  legs: readonly TripRouteLeg[];
  selectedPointId?: string | null;
  onSelectPoint?: (pointId: string) => void;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const moduleRef = React.useRef<typeof import("mapbox-gl") | null>(null);
  const markersRef = React.useRef<Map<string, RouteMarkerEntry>>(new Map());
  const selectedMarkerIdRef = React.useRef<string | null>(null);
  const onSelectPointRef = React.useRef(onSelectPoint);
  const [map, setMap] = React.useState<MapboxMap | null>(null);
  const [mapError, setMapError] = React.useState(false);

  React.useEffect(() => {
    onSelectPointRef.current = onSelectPoint;
  }, [onSelectPoint]);

  React.useEffect(() => {
    if (!publicToken || !containerRef.current) return;
    let disposed = false;
    let loaded = false;
    let instance: MapboxMap | null = null;
    setMapError(false);
    // The Mapbox stylesheet rides the SAME lazy boundary as the library. It used
    // to be a static import in src/app/trips/layout.tsx, which made ~40KB of
    // render-blocking CSS an entry stylesheet for the whole /trips segment —
    // paid on the board even when no map ever mounts. A failed stylesheet must
    // not be reported as a failed map, so its rejection is absorbed separately.
    void Promise.all([
      import("mapbox-gl"),
      import("mapbox-gl/dist/mapbox-gl.css").catch(() => null),
    ])
      .then(([mapboxModule]) => {
        if (disposed || !containerRef.current) return;
        moduleRef.current = mapboxModule;
        instance = new mapboxModule.Map({
          container: containerRef.current,
          style: styleUrl,
          accessToken: publicToken,
          center: [-96, 38],
          zoom: 3,
          attributionControl: true,
          cooperativeGestures: true,
          fadeDuration: 0,
        });
        instance.on("load", () => {
          loaded = true;
          if (!disposed) setMapError(false);
        });
        instance.on("error", () => {
          if (!loaded && !disposed) setMapError(true);
        });
        instance.addControl(
          new mapboxModule.NavigationControl({ showCompass: false }),
          "top-right"
        );
        instance.addControl(new mapboxModule.FullscreenControl(), "top-right");
        setMap(instance);
      })
      .catch(() => {
        if (!disposed) setMapError(true);
      });
    return () => {
      disposed = true;
      markersRef.current.forEach(({ marker }) => marker.remove());
      markersRef.current.clear();
      instance?.remove();
      moduleRef.current = null;
      setMap(null);
    };
  }, [publicToken, styleUrl]);

  React.useEffect(() => {
    if (!map) return;
    const renderRoute = () => {
      const data = featureCollection(legs);
      const existing = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
      } else {
        map.addSource(ROUTE_SOURCE_ID, { type: "geojson", data });
        map.addLayer({
          id: `${ROUTE_SOURCE_ID}-casing`,
          type: "line",
          source: ROUTE_SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#07111f", "line-width": 8, "line-opacity": 0.72 },
        });
        map.addLayer({
          id: `${ROUTE_SOURCE_ID}-loaded`,
          type: "line",
          source: ROUTE_SOURCE_ID,
          filter: ["==", ["get", "loadState"], "loaded"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#2f7df4", "line-width": 5 },
        });
        map.addLayer({
          id: `${ROUTE_SOURCE_ID}-empty`,
          type: "line",
          source: ROUTE_SOURCE_ID,
          filter: ["==", ["get", "loadState"], "empty"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#f59e0b",
            "line-width": 5,
            "line-dasharray": [1.2, 1.25],
          },
        });
        map.addLayer({
          id: `${ROUTE_SOURCE_ID}-unknown`,
          type: "line",
          source: ROUTE_SOURCE_ID,
          filter: ["==", ["get", "loadState"], "unknown"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#718096",
            "line-width": 5,
            "line-dasharray": [0.75, 1.5],
          },
        });
      }
      fitRoute(map, points);
    };
    if (map.isStyleLoaded()) renderRoute();
    else map.once("load", renderRoute);
    return () => {
      map.off("load", renderRoute);
    };
  }, [legs, map, points]);

  React.useEffect(() => {
    if (!map || !moduleRef.current) return;
    markersRef.current.forEach(({ marker }) => marker.remove());
    const mapboxModule = moduleRef.current;
    const nextMarkers = new Map<string, RouteMarkerEntry>();
    for (const point of points) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = routeMarkerClassName(point, false);
      button.textContent = point.kind === "stop" ? String(point.sequence) : "Y";
      button.setAttribute("aria-label", `${point.kind === "stop" ? `Stop ${point.sequence}` : "Yard"}: ${point.label}`);
      button.setAttribute("aria-pressed", "false");
      button.title = point.label;
      button.dataset.routePoint = point.id;
      button.addEventListener("click", () => onSelectPointRef.current?.(point.id));
      const markerRoot = document.createElement("div");
      markerRoot.append(button);
      const marker = new mapboxModule.Marker({ element: markerRoot, anchor: "center" })
        .setLngLat([point.longitude, point.latitude])
        .addTo(map);
      nextMarkers.set(point.id, { marker, element: button, point });
    }
    markersRef.current = nextMarkers;
    return () => {
      nextMarkers.forEach(({ marker }) => marker.remove());
      if (markersRef.current === nextMarkers) markersRef.current = new Map();
    };
  }, [map, points]);

  React.useEffect(() => {
    const previousId = selectedMarkerIdRef.current;
    if (previousId && previousId !== selectedPointId) {
      const previous = markersRef.current.get(previousId);
      if (previous) {
        previous.element.className = routeMarkerClassName(previous.point, false);
        previous.element.setAttribute("aria-pressed", "false");
      }
    }
    if (selectedPointId) {
      const selected = markersRef.current.get(selectedPointId);
      if (selected) {
        selected.element.className = routeMarkerClassName(selected.point, true);
        selected.element.setAttribute("aria-pressed", "true");
      }
    }
    selectedMarkerIdRef.current = selectedPointId ?? null;
  }, [map, points, selectedPointId]);

  React.useEffect(() => {
    if (!map || !selectedPointId) return;
    const point = points.find(({ id }) => id === selectedPointId);
    if (!point) return;
    map.flyTo({
      center: [point.longitude, point.latitude],
      zoom: Math.max(map.getZoom(), 8),
      duration: 450,
      essential: false,
    });
  }, [map, points, selectedPointId]);

  if (!publicToken) {
    return (
      <div className={`relative flex min-h-80 items-center justify-center overflow-hidden bg-[#07111f] px-8 text-center text-white ${className}`}>
        <div className="absolute inset-0 opacity-25 [background-image:linear-gradient(rgba(255,255,255,.16)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.16)_1px,transparent_1px)] [background-size:32px_32px]" />
        <div className="relative max-w-md">
          <p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#7fb2ff]">Route calculated</p>
          <p className="mt-3 text-lg font-bold">Interactive map is unavailable</p>
          <p className="mt-2 text-sm leading-6 text-white/70">
            Road miles, economics, and capacity remain available. Ask an administrator to restore the map canvas.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`relative min-h-80 overflow-hidden bg-[#07111f] ${className}`}>
      <div
        ref={containerRef}
        role="region"
        aria-label="Interactive Trip route map"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
        className="absolute inset-0 [&_.mapboxgl-ctrl-group_button]:!h-11 [&_.mapboxgl-ctrl-group_button]:!w-11"
      />
      {mapError ? (
        <div className="absolute inset-x-6 bottom-6 rounded-xl border border-white/15 bg-[#07111f]/95 p-4 text-white shadow-xl backdrop-blur">
          <p className="text-sm font-bold">Map canvas is temporarily unavailable</p>
          <p className="mt-1 text-xs leading-5 text-white/70">
            Road miles, economics, and capacity remain visible. Ask an administrator if the map does not return.
          </p>
        </div>
      ) : null}
    </div>
  );
}
