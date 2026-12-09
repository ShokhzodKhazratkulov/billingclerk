import { describe, expect, it, vi } from 'vitest';

// `@maplibre/maplibre-react-native` is a native-linked package: its JS entry
// pulls in real-device APIs (native view/module registration, codegen specs)
// that only exist inside a React Native runtime. Under plain `vitest` (node
// environment, no renderer) we mock the `react-native` surface it touches at
// import time, following the same pattern as `src/design/foundation.test.ts`
// and `src/design/interaction.test.ts`. This test does NOT exercise map
// rendering or native behavior — that is proven separately by an iOS
// simulator `xcodebuild` link/compile step run as part of this change. Its
// only job is to prove the package's JS module graph resolves under the
// project's toolchain (Expo 57 / RN 0.86 / New Architecture) so a broken
// install or an incompatible version is caught by `npm test`, not discovered
// mid-feature-build.
vi.mock('react-native', () => {
  // Minimal stand-in for RN's `Animated` class hierarchy: MapLibre's
  // animated-coordinates helpers do `Object.getPrototypeOf(Animated.ValueXY)`
  // to find a real, extendable base class at import time — the shape (not
  // the behavior) is what matters for a module-graph resolution proof.
  class AnimatedWithChildren {}
  class AnimatedValue extends AnimatedWithChildren {}
  class AnimatedValueXY extends AnimatedWithChildren {}

  return {
    Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
    StyleSheet: { create: (styles: unknown) => styles },
    View: 'View',
    Animated: {
      View: 'Animated.View',
      Value: AnimatedValue,
      ValueXY: AnimatedValueXY,
      timing: vi.fn(),
      spring: vi.fn(),
      createAnimatedComponent: (component: unknown) => component,
    },
    NativeModules: {},
    NativeEventEmitter: class {
      addListener() {
        return { remove: vi.fn() };
      }
      removeAllListeners() {}
    },
    TurboModuleRegistry: {
      get: () => null,
      getEnforcing: () => new Proxy({}, { get: () => vi.fn() }),
    },
    requireNativeComponent: (name: string) => name,
    codegenNativeComponent: (name: string) => name,
    codegenNativeCommands: () => ({}),
    findNodeHandle: () => null,
    UIManager: { getViewManagerConfig: () => ({ Commands: {} }) },
  };
});

describe('MapLibre native-link proof (JS module graph)', () => {
  it(
    'resolves @maplibre/maplibre-react-native and exposes Map/Camera',
    // The package's import graph is large; under a saturated machine (e.g.
    // an xcodebuild running beside the suite) the first import alone can
    // exceed the 5s default. Module-graph resolution is the assertion here,
    // not import latency.
    { timeout: 30000 },
    async () => {
      const MapLibre = await import('@maplibre/maplibre-react-native');

      // 11.3.6 exports the map root component as `Map` (not `MapView`, an
      // earlier-major name) — verified against the installed package's
      // `lib/module/index.js` export list.
      expect(MapLibre.Map).toBeDefined();
      expect(MapLibre.Camera).toBeDefined();
    }
  );
});
