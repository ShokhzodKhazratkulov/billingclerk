import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';
import {
  Camera,
  GeoJSONSource,
  Layer,
  Map as MapLibreMap,
  Marker,
  type CameraRef,
} from '@maplibre/maplibre-react-native';
import { SymbolView } from '@/components/symbol-view';
import { mobileRadius, mobileTypography, useMobilePalette } from '@/design';
import { useApp } from '@/providers/app-provider';
import { useLoadRouteGeometry } from '@/providers/use-load-route-geometry';
import { getKnownRoadCoordinates } from './known-routes';
import {
  resolveRouteMapStyle,
  routeCamera,
  routePins,
  type RouteCoordinates,
  type RoutePin,
} from './route-camera';

/**
 * Route preview for a load: pickup + delivery pins over Mapbox / OpenFreeMap
 * vector tiles, fit to bounds. Non-interactive by design — the load-detail
 * screen scrolls, and a gesture-eating map inside a ScrollView is a trap.
 *
 * Progressive enhancement contract (adversarial-review hardened):
 * - No valid coordinates → renders nothing at all (decided on FIRST render,
 *   so this path never causes a layout shift).
 * - With coordinates, the 180pt card is ALWAYS reserved and carries a themed
 *   placeholder floor. The map paints over it when the style + tiles arrive.
 *   Tile-level failure has NO native event (style-load failure is the only
 *   hook MapLibre exposes), so the placeholder — not a blank gray map — is
 *   what a driver sees on a dead tile host, and a late style failure swaps
 *   map→placeholder INSIDE the card instead of unmounting 180pt mid-read.
 * - The text stop rows below are the floor and never depend on any of this.
 *
 * Attribution (Phase 2 fix round, F3): the SDK's built-in attribution button
 * is disabled (`attribution={false}`) — it renders as a 67pt off-brand
 * circular control that also scales with Dynamic Type, on a card that is
 * otherwise entirely non-interactive. The OSM tile licence requires the
 * credit to be VISIBLE, not that it be an interactive info button, so the
 * static `OSM_CREDIT` caption below stands in for it and renders whenever
 * this card does — same reachability as the map itself, never conditional
 * on style-load success or failure.
 *
 * Wordmark (panel round-2, P4): the SDK also paints its own logo chip on the
 * map (`MapProps.logo` — this package has no `logoEnabled` prop). It is more
 * off-brand chrome on an otherwise non-interactive card and the OSM_CREDIT
 * caption already carries the required licence attribution, so it is
 * disabled alongside `attribution={false}`.
 */
const OSM_CREDIT = '© OpenStreetMap contributors';
const MAPBOX_CREDIT = '© Mapbox © OpenStreetMap contributors';
const MAPBOX_ATTRIBUTION_URL = 'https://www.mapbox.com/about/maps/';

function routeCameraPins(
  pins: RoutePin[],
  roadCoordinates: [number, number][]
): RoutePin[] {
  if (roadCoordinates.length < 2) return pins;
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [longitude, latitude] of roadCoordinates) {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  if (![west, east, south, north].every(Number.isFinite)) return pins;
  return [
    ...pins,
    { kind: 'pickup', lngLat: [west, south] },
    { kind: 'delivery', lngLat: [east, north] },
  ];
}

export function LoadRouteMap({
  coordinates,
  loadId,
  loadNumber,
}: {
  coordinates: RouteCoordinates;
  loadId?: string | null;
  loadNumber?: string | null;
}) {
  const palette = useMobilePalette();
  let mapboxToken: string | null = null;
  try {
    const app = useApp();
    mapboxToken = app.profile.mapboxPublicToken ?? null;
  } catch {
    mapboxToken = null;
  }

  const isDark = useColorScheme() === 'dark';
  const { styleUrl: mapStyle, isMapbox } = resolveRouteMapStyle(isDark, mapboxToken);
  const [styleFailed, setStyleFailed] = useState(false);
  const cameraRef = useRef<CameraRef>(null);
  const pins = routePins(coordinates);

  const fallbackKnown =
    getKnownRoadCoordinates(loadNumber, coordinates) ??
    getKnownRoadCoordinates(loadId, coordinates);

  const routeQuery = useLoadRouteGeometry({ loadId, loadNumber, coordinates });
  const roadCoordinates = routeQuery.data?.coordinates ?? fallbackKnown ?? [];
  const hasRoadRoute = roadCoordinates.length >= 2;

  const framedPins = hasRoadRoute ? routeCameraPins(pins, roadCoordinates) : pins;
  const camera = routeCamera(framedPins);
  const routeLineData =
    hasRoadRoute
      ? {
          type: 'FeatureCollection' as const,
          features: [
            {
              type: 'Feature' as const,
              geometry: {
                type: 'LineString' as const,
                coordinates: roadCoordinates,
              },
              properties: {},
            },
          ],
        }
      : pins.length >= 2
        ? {
            type: 'FeatureCollection' as const,
            features: [
              {
                type: 'Feature' as const,
                geometry: {
                  type: 'LineString' as const,
                  coordinates: pins.map((pin) => pin.lngLat),
                },
                properties: {},
              },
            ],
          }
        : null;

  // `initialViewState` is one-shot at the NATIVE layer (applied only on the
  // map's first layout; later prop values are silently discarded), while
  // Marker positions are live — so a coordinate that arrives or moves after
  // mount (partial geocode completing on a background refetch is routine for
  // this pipeline) would move the pin OUT of the framed viewport. Drive every
  // post-mount change through the imperative camera. The JSON key keeps the
  // effect self-contained and its dependency honest.
  const cameraKey = JSON.stringify(camera);
  useEffect(() => {
    const cam = cameraRef.current;
    if (!cam) return;
    const next = JSON.parse(cameraKey) as ReturnType<typeof routeCamera>;
    if (next.kind === 'bounds') {
      cam.fitBounds(next.bounds, { padding: next.padding, duration: 250 });
    } else if (next.kind === 'center') {
      cam.easeTo({ center: next.center, zoom: next.zoom, duration: 250 });
    }
  }, [cameraKey]);

  if (camera.kind === 'empty') return null;

  return (
    <View>
      <View
        accessibilityLabel="Route map preview"
        style={[
          styles.card,
          { backgroundColor: palette.surface, borderColor: palette.line },
        ]}>
        <View style={styles.placeholder}>
          <SymbolView name="map" size={22} tintColor={palette.faint} />
          <Text
            maxFontSizeMultiplier={1.4}
            style={[styles.placeholderText, { color: palette.faint }]}>
            Map unavailable right now
          </Text>
        </View>
        {!styleFailed ? (
          <MapLibreMap
            mapStyle={mapStyle}
            onDidFailLoadingMap={() => setStyleFailed(true)}
            style={styles.map}
            dragPan={false}
            touchZoom={false}
            doubleTapZoom={false}
            doubleTapHoldZoom={false}
            touchRotate={false}
            touchPitch={false}
            attribution={false}
            logo={false}>
            <Camera
              ref={cameraRef}
              initialViewState={
                camera.kind === 'bounds'
                  ? { bounds: camera.bounds, padding: camera.padding }
                  : { center: camera.center, zoom: camera.zoom }
              }
            />
            {routeLineData ? (
              <GeoJSONSource data={routeLineData} id="load-route-line-source">
                <Layer
                  id="load-route-line"
                  layout={{ 'line-cap': 'round', 'line-join': 'round' }}
                  paint={{
                    'line-color': palette.action,
                    'line-opacity': 0.9,
                    'line-width': hasRoadRoute ? 4.5 : 3,
                    ...(hasRoadRoute ? {} : { 'line-dasharray': [2, 2] }),
                  }}
                  type="line"
                />
              </GeoJSONSource>
            ) : null}
            {pins.map((pin) => (
              <Marker anchor="bottom" key={pin.kind} lngLat={pin.lngLat}>
                <View style={styles.pinStack}>
                  <View
                    style={[
                      styles.pinLabel,
                      {
                        backgroundColor: palette.surface,
                        borderColor: palette.line,
                      },
                    ]}>
                    <Text
                      maxFontSizeMultiplier={1.2}
                      style={[styles.pinLabelText, { color: palette.ink }]}>
                      {pin.kind === 'pickup' ? 'Pickup' : 'Delivery'}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.pinDot,
                      {
                        backgroundColor:
                          pin.kind === 'pickup' ? palette.info : palette.action,
                        borderColor: palette.surface,
                      },
                    ]}
                  />
                </View>
              </Marker>
            ))}
          </MapLibreMap>
        ) : null}
      </View>
      <View style={styles.creditRow}>
        <Text
          maxFontSizeMultiplier={1.4}
          style={[styles.credit, { color: palette.muted }]}>
          {isMapbox ? MAPBOX_CREDIT : OSM_CREDIT}
        </Text>
        {hasRoadRoute ? (
          <Pressable
            accessibilityLabel="Open Mapbox directions attribution"
            accessibilityRole="link"
            hitSlop={8}
            onPress={() => {
              void Linking.openURL(MAPBOX_ATTRIBUTION_URL).catch(() => undefined);
            }}>
            <Text
              maxFontSizeMultiplier={1.4}
              style={[styles.creditLink, { color: palette.action }]}>
              {'Directions © Mapbox'}
            </Text>
          </Pressable>
        ) : isMapbox ? (
          <Pressable
            accessibilityLabel="Open Mapbox attribution"
            accessibilityRole="link"
            hitSlop={8}
            onPress={() => {
              void Linking.openURL(MAPBOX_ATTRIBUTION_URL).catch(() => undefined);
            }}>
            <Text
              maxFontSizeMultiplier={1.4}
              style={[styles.creditLink, { color: palette.muted }]}>
              Mapbox
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: mobileRadius.card,
    borderWidth: StyleSheet.hairlineWidth,
    height: 180,
    overflow: 'hidden',
  },
  map: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  placeholder: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    gap: 6,
    justifyContent: 'center',
  },
  placeholderText: {
    fontSize: 12,
    fontWeight: '500',
  },
  pinStack: {
    alignItems: 'center',
    gap: 3,
  },
  pinLabel: {
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  pinLabelText: {
    fontSize: 11,
    fontWeight: '600',
  },
  pinDot: {
    borderRadius: mobileRadius.pill,
    borderWidth: 2,
    height: 14,
    width: 14,
  },
  creditRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  credit: { ...mobileTypography.micro },
  creditLink: { ...mobileTypography.micro, textDecorationLine: 'underline' },
});
