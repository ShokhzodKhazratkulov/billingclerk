import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  ScrollView,
  Text,
  View,
} from 'react-native';
import * as Device from 'expo-device';
import {
  CameraView,
  useCameraPermissions,
  type FlashMode,
} from 'expo-camera';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from '@/components/symbol-view';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  INSPECTION_PHOTO_CAP,
  PHOTO_ANGLES,
  PHOTO_ANGLE_LABELS,
  type PhotoAngle,
} from '@billingclerk/shared/inspection-shared';
import { frameBodyTypeFor } from '@billingclerk/shared/vehicle-frames-paths';
import {
  directInspectionSubject,
  tripInspectionSubject,
} from '@/domain/trip-inspection-subject';
import {
  FieldPressable,
  mobileMotion,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import { mobileRuntimeModes } from '@/lib/runtime-modes';
import { platformDeviceName } from '@/lib/platform-copy';
import { InspectionCameraGuide } from '@/design/inspection/inspection-camera-guide';
import {
  enqueuePhoto,
  liveConditionMarks,
  loadSession,
  type DurableInspectionSession,
  type InspectionPhase,
} from '@/inspection/repository';
import {
  coveredPhotoAngles,
  initialGuidedAngle,
  nextRequiredAngleAfter,
} from '@/inspection/guided-camera-contract';
import { downscaleForUpload } from '@/inspection/photo-downscale';
import { useCameraZoom } from '@/inspection/use-camera-zoom';
import { inspectionRoute } from '@/navigation/routes';
import { parseInspectionScope } from '@/navigation/inspection-route-context';
import { useApp } from '@/providers/app-provider';
import { GuidedCameraRail } from './guided-inspection-camera-rail';
import { CameraZoomControl } from './guided-inspection-camera-zoom-control';
import {
  GuidedCameraLoading,
  GuidedCameraUnavailable,
} from './guided-inspection-camera-fallbacks';
import {
  CAMERA_RAIL_ITEM_HEIGHT,
  guidedCameraStyles as styles,
} from './guided-inspection-camera-screen.styles';

const cameraPreviewEnabled = mobileRuntimeModes.cameraPreview;
const AnimatedCameraView = Animated.createAnimatedComponent(CameraView);
function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
export function GuidedInspectionCameraScreen() {
  const palette = useMobilePalette();
  const { getLoad, getTrip } = useApp();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{
    id?: string | string[];
    phase?: string | string[];
    vehicleId?: string | string[];
    angle?: string | string[];
    closeUpMarkId?: string | string[];
    tripId?: string | string[];
    stopId?: string | string[];
    movementId?: string | string[];
  }>();
  const loadId = firstParam(params.id) ?? '';
  const vehicleId = firstParam(params.vehicleId) ?? null;
  const phase: InspectionPhase =
    firstParam(params.phase) === 'Delivery' ? 'Delivery' : 'Pickup';
  const requestedAngle = firstParam(params.angle);
  const requestedCloseUpMarkId = firstParam(params.closeUpMarkId);
  const parsedScope = useMemo(
    () =>
      parseInspectionScope({
        tripId: firstParam(params.tripId),
        stopId: firstParam(params.stopId),
        movementId: firstParam(params.movementId),
      }),
    [params.movementId, params.stopId, params.tripId]
  );
  const trip =
    parsedScope.kind === 'trip' ? getTrip(parsedScope.tripScope.tripId) : null;
  const directLoad = parsedScope.kind === 'direct' && loadId ? getLoad(loadId) : null;
  const subject = useMemo(
    () =>
      parsedScope.kind === 'trip' && trip
        ? tripInspectionSubject(trip, {
            loadId,
            phase,
            vehicleId,
            tripScope: parsedScope.tripScope,
          })
        : directLoad
          ? directInspectionSubject(directLoad, phase, vehicleId)
          : null,
    [directLoad, loadId, parsedScope, phase, trip, vehicleId]
  );
  // The SAME call the diagram makes, with BOTH fields. `vehicleType ?? info`
  // diverged from it on an empty-string type — `??` treats "" as present — and
  // the two surfaces must draw the same silhouette for the same car, or the
  // driver cannot tell which one the BOL prints.
  const bodyType = frameBodyTypeFor(subject?.vehicleType, subject?.vehicleInfo);
  const camera = useRef<CameraView>(null);
  const rail = useRef<ScrollView>(null);
  const permissionRequested = useRef(false);
  const [permission, requestPermission, refreshPermission] =
    useCameraPermissions();
  const [session, setSession] = useState<DurableInspectionSession | null>(null);
  const [currentAngle, setCurrentAngle] = useState<PhotoAngle>('front');
  const [flash, setFlash] = useState<FlashMode>('off');
  const [ready, setReady] = useState(cameraPreviewEnabled);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedLabel, setSavedLabel] = useState<string | null>(null);
  // Set while the driver is shooting close-ups of a mark. The condition diagram
  // is what puts the app here — it passes the mark's id as a route param — and
  // the shutter is reused as-is; only the link it writes changes.
  const [closeUpFor, setCloseUpFor] = useState<{ id: string; label: string } | null>(
    null
  );
  const {
    zoomLevel,
    minZoomLevel,
    selectedLens,
    onAvailableLensesChanged,
    animatedCameraProps,
    pinchZoom,
    changeZoom,
    resetZoom,
  } = useCameraZoom();
  const routeError = !loadId
    ? 'This camera session is missing its load identity.'
    : parsedScope.kind === 'invalid'
      ? 'This Trip camera link is incomplete. Return to the stop and open the inspection again.'
      : !subject
        ? 'This vehicle is not in the current Trip or load snapshot.'
        : null;
  const displayedError = routeError ?? error;
  useEffect(() => {
    let active = true;
    if (!subject) return () => undefined;
    void loadSession(loadId, phase, vehicleId, subject.identity.tripScope)
      .then((stored) => {
        if (!active) return;
        const covered = coveredPhotoAngles(
          stored.evidence.map((item) => item.angle)
        );
        setSession(stored);
        setCurrentAngle(initialGuidedAngle(requestedAngle, covered));
        // Resolved against the session that was just READ, never trusted from
        // the param alone. A mark that has been superseded by an edit is not
        // here any more, and seeding close-up mode with its id would reach the
        // shutter and be refused by `enqueuePhoto` with the driver standing at
        // the car. Absent means ordinary checklist capture, which is safe.
        if (requestedCloseUpMarkId) {
          const mark = liveConditionMarks(stored).find(
            (item) => item.id === requestedCloseUpMarkId
          );
          if (mark) {
            setCloseUpFor({ id: mark.id, label: mark.area ?? 'this vehicle' });
          }
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(
          cause instanceof Error
            ? cause.message
            : 'Saved inspection evidence could not be loaded.'
        );
      });
    return () => {
      active = false;
    };
  }, [loadId, phase, requestedAngle, requestedCloseUpMarkId, subject, vehicleId]);
  useEffect(() => {
    const index = PHOTO_ANGLES.indexOf(currentAngle);
    rail.current?.scrollTo({
      animated: true,
      y: Math.max(0, index * CAMERA_RAIL_ITEM_HEIGHT - CAMERA_RAIL_ITEM_HEIGHT),
    });
  }, [currentAngle]);

  useEffect(() => {
    if (cameraPreviewEnabled) return;
    if (
      !Device.isDevice ||
      !permission ||
      permission.granted ||
      !permission.canAskAgain ||
      permissionRequested.current
    ) {
      return;
    }
    permissionRequested.current = true;
    void requestPermission().catch((cause: unknown) => {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Camera permission could not be requested.'
      );
    });
  }, [permission, requestPermission]);

  useEffect(() => {
    if (cameraPreviewEnabled) return () => undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshPermission();
    });
    return () => subscription.remove();
  }, [refreshPermission]);

  const close = () => {
    if (working) return;
    void triggerFieldHaptic('selection');
    router.back();
  };

  const captured = session
    ? coveredPhotoAngles(session.evidence.map((item) => item.angle))
    : [];

  const capture = async () => {
    if (!ready || working || !session || !subject) return;
    setWorking(true);
    setError(null);
    setSavedLabel(null);
    try {
      const picture = await camera.current?.takePictureAsync({
        quality: 0.86,
        skipProcessing: false,
      });
      if (!picture?.uri) throw new Error('The camera did not return a photo.');
      // Downscale ONCE, before either branch — the durable copy, digest and
      // bytes that `enqueuePhoto` records (and the sync loop later uploads)
      // must reflect what actually leaves the device, not the full-resolution
      // shutter frame. Vercel's platform 413s any request body over ~4.5MB
      // before the handler runs; see `photo-downscale.ts` for the full
      // history. Falls back to `picture.uri` on any manipulator failure, so a
      // downscale bug never costs the driver their shot.
      const uploadUri = await downscaleForUpload(picture.uri);
      if (closeUpFor) {
        // A close-up carries no angle slot — it documents a mark, not a
        // checklist position — so it never satisfies a required angle and never
        // advances the rail.
        const nextSession = await enqueuePhoto(
          session,
          uploadUri,
          null,
          closeUpFor.id
        );
        setSession(nextSession);
        setSavedLabel(`Close-up of ${closeUpFor.label} saved on this ${platformDeviceName}`);
        void triggerFieldHaptic('confirmation');
        // Leave close-up mode at the cap rather than letting the shutter keep
        // minting photos the server will refuse.
        if (nextSession.evidence.length >= INSPECTION_PHOTO_CAP) setCloseUpFor(null);
        return;
      }
      const nextSession = await enqueuePhoto(
        session,
        uploadUri,
        currentAngle
      );
      const nextCovered = coveredPhotoAngles(
        nextSession.evidence.map((item) => item.angle)
      );
      const nextAngle = nextRequiredAngleAfter(currentAngle, nextCovered);
      setSession(nextSession);
      setSavedLabel(`${PHOTO_ANGLE_LABELS[currentAngle]} saved on this ${platformDeviceName}`);
      void triggerFieldHaptic('confirmation');
      if (nextAngle) {
        setCurrentAngle(nextAngle);
      } else {
        // COVERAGE COMPLETE — hand off to review, do not park the driver here.
        //
        // `nextRequiredAngleAfter` returning null is the end of the guided
        // sequence, and the driver's next step is looking at what they shot and
        // signing for it. Both live on the inspection screen; nothing in this
        // camera can reach them. On a physical iPhone the workspace opened this
        // screen for every row tap, so a driver who finished all eight angles
        // had no route onward at all — the photos were saved, and the car could
        // not be finished. `replace`, not `push`: the camera has nothing left to
        // return to, and leaving it on the stack sends Back into a finished
        // sequence.
        //
        // Close-ups never reach this line — that path returns above — because a
        // close-up documents a mark, satisfies no required angle, and must
        // leave the driver in the camera to shoot the next one.
        router.replace(
          inspectionRoute(
            loadId,
            phase,
            vehicleId ?? undefined,
            subject.identity.tripScope ?? undefined
          ) as unknown as Href
        );
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The photo could not be saved safely.'
      );
      void triggerFieldHaptic('rejection');
    } finally {
      setWorking(false);
    }
  };

  const permissionBlocked =
    !cameraPreviewEnabled &&
    (!Device.isDevice || (permission !== null && !permission.granted));
  const loading =
    !displayedError &&
    (!session || (!cameraPreviewEnabled && permission === null));

  if (loading) {
    return <GuidedCameraLoading palette={palette} />;
  }

  if (
    permissionBlocked ||
    !session ||
    (displayedError && !permission?.granted)
  ) {
    return (
      <GuidedCameraUnavailable
        palette={palette}
        insets={insets}
        message={displayedError}
        canAskAgain={permission?.canAskAgain ?? false}
        onRequestPermission={() => void requestPermission()}
        onClose={close}
      />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: palette.mediaChrome }]}>
      <StatusBar hidden />
      {cameraPreviewEnabled ? (
        <View
          style={[
            styles.camera,
            { backgroundColor: palette.instrumentDeep },
          ]}
        />
      ) : (
        <AnimatedCameraView
          active
          animatedProps={animatedCameraProps}
          animateShutter
          facing="back"
          flash={flash}
          mode="picture"
          onAvailableLensesChanged={(event) =>
            onAvailableLensesChanged(event.lenses)
          }
          onCameraReady={() => setReady(true)}
          onMountError={(event) => {
            setReady(false);
            setError(event.message);
          }}
          ref={camera}
          selectedLens={selectedLens}
          responsiveOrientationWhenOrientationLocked
          style={styles.camera}
        />
      )}
      <View
        style={[
          styles.overlay,
          {
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}>
        {insets.left > 0 ? (
          <View
            pointerEvents="none"
            style={[
              styles.safeChromeLeft,
              {
                backgroundColor: palette.mediaChrome,
                width: insets.left,
              },
            ]}
          />
        ) : null}
        <GuidedCameraRail
          bodyType={bodyType}
          captured={captured}
          currentAngle={currentAngle}
          onSelect={(angle) => {
            setCurrentAngle(angle);
            setSavedLabel(null);
          }}
          railRef={rail}
        />

        <GestureDetector gesture={pinchZoom}>
          <View style={styles.viewport}>
            <View
              style={[
                styles.titlePill,
                { backgroundColor: palette.inputLine },
              ]}>
              <Text
                maxFontSizeMultiplier={1.6}
                style={[styles.title, { color: palette.onMedia }]}>
                {closeUpFor
                  ? `Close-up · ${closeUpFor.label}`
                  : PHOTO_ANGLE_LABELS[currentAngle]}
              </Text>
            </View>
            <View pointerEvents="none" style={styles.guide}>
              <InspectionCameraGuide
                angle={currentAngle}
                bodyType={bodyType}
                color={palette.onMedia}
              />
            </View>
            <CameraZoomControl
              changeZoom={changeZoom}
              minZoomLevel={minZoomLevel}
              resetZoom={resetZoom}
              zoomLevel={zoomLevel}
            />
          </View>
        </GestureDetector>

        <View
          style={[
            styles.controlBar,
            { backgroundColor: palette.mediaChrome },
          ]}>
          <View style={styles.controlTop}>
            {/* Condition capture is no longer reachable from inside the camera.
                It is a standalone portrait surface showing every view of the
                car at once, so this route is only ever PUSHED TO for a close-up
                — and the only control it needs is the one that leaves that
                mode. */}
            {closeUpFor ? (
              <FieldPressable
                accessibilityLabel="Finish close-ups"
                accessibilityRole="button"
                onPress={() => {
                  setCloseUpFor(null);
                  setSavedLabel(null);
                  void triggerFieldHaptic('selection');
                }}
                restColor={palette.instrumentAction}
                style={styles.roundButton}>
                <SymbolView
                  name="checkmark"
                  size={22}
                  tintColor={palette.onInstrumentAction}
                />
              </FieldPressable>
            ) : null}
            <FieldPressable
              accessibilityLabel={`Flash ${
                flash === 'on' ? 'on' : 'off'
              }`}
              accessibilityRole="switch"
              accessibilityState={{ checked: flash === 'on' }}
              onPress={() => {
                setFlash((current) => (current === 'on' ? 'off' : 'on'));
                void triggerFieldHaptic('selection');
              }}
              // Midnight camera chassis: the instrument tone, not the
              // light-canvas action colour.
              restColor={flash === 'on' ? palette.instrumentAction : palette.mediaScrim}
              style={styles.roundButton}>
              <SymbolView
                name={flash === 'on' ? 'bolt.fill' : 'bolt.slash.fill'}
                size={22}
                tintColor={flash === 'on' ? palette.onInstrumentAction : palette.onMedia}
              />
            </FieldPressable>
            <FieldPressable
              accessibilityLabel="Close guided camera"
              accessibilityRole="button"
              disabled={working}
              onPress={close}
              restColor={palette.mediaScrim}
              style={[styles.roundButton, working && { opacity: 0.55 }]}>
              <SymbolView
                name="xmark"
                size={22}
                tintColor={palette.onMedia}
              />
            </FieldPressable>
          </View>

          <FieldPressable
            accessibilityLabel={
              closeUpFor
                ? `Capture close-up of ${closeUpFor.label}`
                : `Capture ${PHOTO_ANGLE_LABELS[currentAngle]}`
            }
            accessibilityRole="button"
            disabled={!ready || working}
            onPress={() => void capture()}
            // A STYLE FUNCTION, so the press survives. `FieldPressable` applies
            // the caller's `style` LAST, so the flat array this used to pass —
            // carrying its own `opacity` for the ready/working state — landed on
            // top of the pressed block and erased its feedback: the one control
            // on the screen a driver taps eight times per car looked dead under
            // the thumb. Composing the two opacities keeps both meanings, and
            // `FieldPressable`'s press-scale is untouched either way.
            style={({ pressed }) => [
              styles.shutter,
              {
                borderColor: palette.onMedia,
                opacity:
                  (ready && !working ? 1 : 0.45) *
                  (pressed ? mobileMotion.pressedOpacity : 1),
              },
            ]}>
            <View
              style={[
                styles.shutterInner,
                { backgroundColor: palette.onMedia },
              ]}>
              {working ? (
                <ActivityIndicator color={palette.mediaChrome} />
              ) : null}
            </View>
          </FieldPressable>
        </View>
        {insets.right > 0 ? (
          <View
            pointerEvents="none"
            style={[
              styles.safeChromeRight,
              {
                backgroundColor: palette.mediaChrome,
                width: insets.right,
              },
            ]}
          />
        ) : null}
      </View>

      {savedLabel || displayedError ? (
        <View
          accessibilityLiveRegion={displayedError ? 'assertive' : 'polite'}
          accessibilityRole={displayedError ? 'alert' : undefined}
          style={[
            styles.saveState,
            {
              backgroundColor: displayedError
                ? palette.danger
                : palette.success,
            },
          ]}>
          <SymbolView
            name={
              displayedError
                ? 'exclamationmark.triangle.fill'
                : 'checkmark.circle.fill'
            }
            size={17}
            tintColor={palette.onMedia}
          />
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.saveStateText, { color: palette.onMedia }]}>
            {displayedError ?? savedLabel}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
