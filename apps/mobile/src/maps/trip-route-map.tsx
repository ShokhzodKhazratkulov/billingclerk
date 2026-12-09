import { useEffect, useRef, useState } from 'react';
import {
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import {
  Camera,
  GeoJSONSource,
  Layer,
  Map as MapLibreMap,
  Marker,
  type CameraRef,
} from '@maplibre/maplibre-react-native';
import { SymbolView } from '@/components/symbol-view';
import type { MobileTripRouteGeometry } from '@billingclerk/shared/mobile/trip-route-contract';
import type { MobileTripWorkStop } from '@billingclerk/shared/mobile/trip-work-contract';
import { mobileRadius, mobileTypography, useMobilePalette } from '@/design';
import { useApp } from '@/providers/app-provider';
import {
  resolveRouteMapStyle,
  routeCamera,
} from './route-camera';
import {
  tripMapCameraPins,
  tripMapPins,
  tripRouteLineFeatures,
} from './trip-route-map-contract';

const OSM_CREDIT = '© OpenStreetMap contributors';
const MAPBOX_CREDIT = '© Mapbox © OpenStreetMap contributors';
const MAPBOX_ATTRIBUTION_URL = 'https://www.mapbox.com/about/maps/';

/** Road geometry is progressive; stop pins and the ordered rail are the offline floor. */
export function TripRouteMap({
  route,
  stops,
}: {
  route: MobileTripRouteGeometry | null;
  stops: readonly MobileTripWorkStop[];
}) {
  const palette = useMobilePalette();
  let mapboxToken: string | null = null;
  try {
    const app = useApp();
    mapboxToken = app?.profile?.mapboxPublicToken ?? null;
  } catch {
    mapboxToken = null;
  }
  const isDark = useColorScheme() === 'dark';
  const { styleUrl: mapStyle, isMapbox } = resolveRouteMapStyle(isDark, mapboxToken);
  const [styleFailed, setStyleFailed] = useState(false);
  const cameraRef = useRef<CameraRef>(null);
  const pins = tripMapPins(stops);
  const readyRoute = route?.status === 'ready' ? route : null;
  const routeLines = tripRouteLineFeatures(readyRoute);
  const showsMapboxGeometry = routeLines.features.length > 0;
  const camera = routeCamera(tripMapCameraPins(stops, readyRoute));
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
        accessibilityLabel="Trip route map preview"
        style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.line }]}>
        <View style={styles.placeholder}>
          <SymbolView name="map" size={22} tintColor={palette.faint} />
          <Text style={[styles.placeholderText, { color: palette.faint }]}>
            Map unavailable right now
          </Text>
        </View>
        {!styleFailed ? (
          <MapLibreMap
            attribution={false}
            doubleTapHoldZoom={false}
            doubleTapZoom={false}
            dragPan={false}
            logo={false}
            mapStyle={mapStyle}
            onDidFailLoadingMap={() => setStyleFailed(true)}
            style={styles.map}
            touchPitch={false}
            touchRotate={false}
            touchZoom={false}>
            <Camera
              initialViewState={
                camera.kind === 'bounds'
                  ? { bounds: camera.bounds, padding: camera.padding }
                  : { center: camera.center, zoom: camera.zoom }
              }
              ref={cameraRef}
            />
            {showsMapboxGeometry ? (
              <GeoJSONSource data={routeLines} id="trip-road-route">
                <Layer
                  id="trip-road-route-line"
                  layout={{ 'line-cap': 'round', 'line-join': 'round' }}
                  paint={{
                    'line-color': palette.action,
                    'line-opacity': 0.88,
                    'line-width': 4,
                  }}
                  type="line"
                />
              </GeoJSONSource>
            ) : null}
            {pins.map((pin) => (
              <Marker anchor="bottom" key={pin.id} lngLat={pin.lngLat}>
                <View
                  accessibilityLabel={`Stop ${pin.sequence}, ${pin.label}`}
                  style={[
                    styles.pin,
                    { backgroundColor: palette.action, borderColor: palette.surface },
                  ]}>
                  <Text style={[styles.pinText, { color: palette.onAction }]}>
                    {pin.sequence}
                  </Text>
                </View>
              </Marker>
            ))}
          </MapLibreMap>
        ) : null}
      </View>
      <View style={styles.creditRow}>
        <Text style={[styles.credit, { color: palette.muted }]}>
          {isMapbox ? MAPBOX_CREDIT : OSM_CREDIT}
        </Text>
        {showsMapboxGeometry ? (
          <Pressable
            accessibilityLabel="Open Mapbox directions attribution"
            accessibilityRole="link"
            hitSlop={8}
            onPress={() => {
              void Linking.openURL(MAPBOX_ATTRIBUTION_URL).catch(() => undefined);
            }}>
            <Text style={[styles.creditLink, { color: palette.action }]}>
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
            <Text style={[styles.creditLink, { color: palette.action }]}>
              {'Mapbox'}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {showsMapboxGeometry ? (
        <Text style={[styles.safety, { color: palette.muted }]}>
          {'Planning aid—follow road signs and traffic laws.'}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderCurve: 'continuous',
    borderRadius: mobileRadius.card,
    borderWidth: StyleSheet.hairlineWidth,
    height: 168,
    overflow: 'hidden',
  },
  map: { bottom: 0, left: 0, position: 'absolute', right: 0, top: 0 },
  placeholder: {
    alignItems: 'center',
    bottom: 0,
    gap: 6,
    justifyContent: 'center',
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  placeholderText: { ...mobileTypography.meta },
  pin: {
    alignItems: 'center',
    borderRadius: mobileRadius.pill,
    borderWidth: 2,
    height: 26,
    justifyContent: 'center',
    width: 26,
  },
  pinText: { ...mobileTypography.micro, fontVariant: ['tabular-nums'] },
  creditRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  credit: { ...mobileTypography.micro },
  creditLink: { ...mobileTypography.micro, textDecorationLine: 'underline' },
  safety: { ...mobileTypography.micro, marginTop: 2 },
});
