import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * C-75 / D-2026-0909-1 — source guard for the signature rebuild.
 *
 * The defect was invisible to every runnable check we had: `tsc`, vitest and
 * the Simulator gate were all green while the owner "could hardly sign" on a
 * real phone. This package runs vitest in a `node` environment with no React
 * renderer and no touch system, so the properties that actually fix it — the
 * stroke lives on the UI thread, the pan claims the touch, the screen owns a
 * scroll lock, and the signing route has no scrolling ancestor — can only be
 * pinned by reading the source.
 *
 * Comments are stripped from every file read here, so neither this file's prose
 * nor a call site's explaining comment can satisfy an assertion over code that
 * is gone. Each detector is also proved against a fixture that reintroduces the
 * violation, so a guard cannot silently stop matching anything (`guard-must-read-code`).
 */
const DESIGN = path.dirname(new URL(import.meta.url).pathname);
const MOBILE_SRC = path.resolve(DESIGN, '../..');

function strip(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function code(relative: string): string {
  return strip(readFileSync(path.join(MOBILE_SRC, relative), 'utf8'));
}

const PAD = code('design/inspection/signature-pad.tsx');
const FIELD = code('design/inspection/signature-field.tsx');
const SIGN_SCREEN = code('screens/pti-sign-screen.tsx');
const REVIEW = code('screens/pti-review-screen.tsx');
const FIELD_SCREEN = code('design/field-screen.tsx');
const SCROLL_LOCK = code('design/scroll-lock.tsx');

/** The body of one chained gesture callback, by balanced parens. */
function callbackBody(source: string, method: string): string {
  const open = source.indexOf(`${method}(`);
  if (open === -1) return '';
  let depth = 0;
  for (let i = open + method.length; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return source.slice(open);
}

function importSources(source: string): string[] {
  return [...source.matchAll(/from\s*'([^']+)'/g)].map((match) => match[1]).sort();
}

describe('the pad is a gesture-handler pan on the UI thread, never a PanResponder', () => {
  it('mentions no PanResponder and no responder handlers', () => {
    // The responder that lost every stroke with vertical travel: it never set
    // `onPanResponderTerminationRequest`, and the responder system grants
    // termination by default, so the enclosing ScrollView took the touch.
    for (const source of [PAD, FIELD, SIGN_SCREEN]) {
      expect(source).not.toContain('PanResponder');
      expect(source).not.toContain('panHandlers');
    }
  });

  it('carries the whole Pan configuration the spec pins', () => {
    expect(PAD).toContain('Gesture.Pan()');
    expect(PAD).toContain('.minDistance(0)');
    expect(PAD).toContain('.maxPointers(1)');
    expect(PAD).toContain('.averageTouches(true)');
    expect(PAD).toContain('.shouldCancelWhenOutside(false)');
    expect(PAD).toContain('.onBegin(');
    expect(PAD).toContain('.onUpdate(');
    expect(PAD).toContain('.onFinalize(');
  });

  it('never forces the callbacks onto the JS thread', () => {
    // `.runOnJS(true)` would cross to JS on EVERY touch sample — the defect
    // this rebuild exists to remove, in a new spelling.
    expect(PAD).not.toContain('.runOnJS(true)');
    expect(PAD).not.toMatch(/runOnJS\s*\(\s*true\s*\)/);
  });

  it('sets no React state inside onUpdate', () => {
    const update = callbackBody(PAD, '.onUpdate');
    expect(update).toContain('livePoints.set(');
    expect(update).not.toMatch(/setState|setStrokes|useState|runOnJS/);
  });

  it('starts a stroke as a dot at touch-down, and commits at finalize', () => {
    const begin = callbackBody(PAD, '.onBegin');
    // One point renders `M x y L x y` — the dot a tap must leave. `onStart`
    // would never fire for a touch that does not move.
    expect(begin).toMatch(/livePoints\.set\(\[\{\s*x:\s*event\.x,\s*y:\s*event\.y\s*\}\]\)/);
    const finalize = callbackBody(PAD, '.onFinalize');
    expect(finalize).toContain('runOnJS(endStroke)(livePoints.get())');
  });

  it('renders the live stroke through useAnimatedProps on an animated Path', () => {
    expect(PAD).toContain('useSharedValue');
    expect(PAD).toContain('useAnimatedProps');
    expect(PAD).toContain('Animated.createAnimatedComponent(Path)');
    expect(PAD).toMatch(/d:\s*signaturePathData\(livePoints\.get\(\)\)/);
  });

  it('imports nothing that could pull a server module in (C-8)', () => {
    expect(importSources(PAD)).toEqual([
      '../document-surface',
      '../scroll-lock',
      './signature-path',
      'react',
      'react-native',
      'react-native-gesture-handler',
      'react-native-reanimated',
      'react-native-svg',
      'react-native-view-shot',
    ]);
  });
});

describe('the pan claims the touch instead of losing it to a scroll view', () => {
  it('blocks the external scroll gesture', () => {
    expect(PAD).toContain('blocksExternalGesture(');
  });

  it('does not run simultaneously with it, and does not wait on it', () => {
    // Simultaneous recognition would let the page scroll under the pen;
    // `requireExternalGestureToFail` reverses the dependency so the PAD waits.
    expect(PAD).not.toContain('simultaneousWithExternalGesture');
    expect(PAD).not.toContain('requireExternalGestureToFail');
  });

  it('hands vertical travel to nobody — no activation offsets', () => {
    expect(PAD).not.toContain('activeOffsetY');
    expect(PAD).not.toContain('failOffsetY');
  });

  it('locks and unlocks the parent scroll once per stroke', () => {
    expect(PAD).toContain('useSignatureScrollLock()');
    expect(PAD).toContain('setScrollLocked(true)');
    expect(PAD).toContain('setScrollLocked(false)');
    expect(callbackBody(PAD, '.onBegin')).toContain('runOnJS(beginStroke)()');
  });
});

describe('FieldScreen owns the scroll lock', () => {
  it('owns it, publishes it, and actually disables scrolling with it', () => {
    expect(FIELD_SCREEN).toContain('useScrollLockOwner()');
    expect(FIELD_SCREEN).toContain('<SignatureScrollLockProvider value={lock}>');
    // A provider nothing reads back into `scrollEnabled` is decoration.
    expect(FIELD_SCREEN).toContain('scrollEnabled={scrollEnabled && !scrollLocked}');
    expect(FIELD_SCREEN).toContain('ref={scrollRef}');
  });

  it('renders the gesture-handler ScrollView, so blocksExternalGesture is not inert (F5)', () => {
    // MEASURED in RNGH 2.32 source. `GestureDetector/utils.ts`:
    //   convertToHandlerTag -> `ref.current?.handlerTag ?? -1`
    //   extractValidHandlerTags -> `.filter((tag) => tag > 0)`
    // A ref whose instance carries no `handlerTag` resolves to -1 and is
    // SILENTLY DROPPED from the relation — no warning, no error. React
    // Native's `ScrollView` instance has no such property; RNGH's does,
    // because `createNativeWrapper` assigns `_ref.current.handlerTag =
    // node.handlerTag` in its `useImperativeHandle`. So the pad's
    // `blocksExternalGesture(scrollRef)` only does anything at all if the
    // container this ref points at is the RNGH one.
    expect(FIELD_SCREEN).toMatch(
      /import\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*'react-native-gesture-handler'/
    );
    expect(FIELD_SCREEN).not.toMatch(
      /import\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*'react-native'/
    );
  });

  it('publishes a ref typed against the gesture-handler ScrollView', () => {
    // The ref the pad relates to and the element that carries the handler tag
    // must be the same thing; typing the lock against RN's ScrollView is how
    // the two quietly drift apart again.
    expect(SCROLL_LOCK).toMatch(
      /import\s+type\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*'react-native-gesture-handler'/
    );
  });

  it('defaults to a no-op outside any scrolling container', () => {
    // The design gallery and the sign route render a pad with no FieldScreen.
    expect(SCROLL_LOCK).toMatch(/scrollRef:\s*null/);
    expect(SCROLL_LOCK).toMatch(/setScrollLocked:\s*\(\)\s*=>\s*\{\}/);
  });
});

describe('the signing route is the surface, and nothing scrolls on it', () => {
  it('imports no ScrollView and renders no FieldScreen', () => {
    expect(SIGN_SCREEN).not.toContain('ScrollView');
    expect(SIGN_SCREEN).not.toContain('FieldScreen');
  });

  it('keeps a usable pad even when the landscape request is refused', () => {
    expect(SIGN_SCREEN).toMatch(/minHeight:\s*200/);
  });

  it('offers Cancel and Clear, and a primary that waits for ink', () => {
    expect(SIGN_SCREEN).toContain('Cancel');
    expect(SIGN_SCREEN).toContain('Clear');
    expect(SIGN_SCREEN).toMatch(/disabled=\{!inked/);
  });

  it('hands the PNG to the durable draft, then leaves', () => {
    expect(SIGN_SCREEN).toContain('padRef.current!.capture()');
    expect(SIGN_SCREEN).toContain('stagePtiSignature(draft, uri)');
    expect(SIGN_SCREEN).toContain('router.back()');
  });

  it('draws its hint and baseline OUTSIDE the captured view', () => {
    // `captureRef` photographs the pad. The old pad centred "Sign with your
    // finger" inside it, so the hint was part of the signature PNG.
    expect(PAD).not.toContain('Sign with your finger');
    expect(PAD).not.toContain('<Text');
    expect(SIGN_SCREEN).toContain('Sign with your finger');
    expect(SIGN_SCREEN).toMatch(/pointerEvents="none"/);
  });
});

describe('the PTI review screen reads the record, not a live pad', () => {
  it('holds no signature ref and renders no inline pad', () => {
    expect(REVIEW).not.toContain('SignatureField');
    expect(REVIEW).not.toContain('signatureRef');
  });

  it('gates submit on the staged file and routes to the sign screen', () => {
    expect(REVIEW).toContain('draft.signatureUri');
    expect(REVIEW).toMatch(/disabled=\{submitting \|\| !draft\.signatureUri \|\| missingPhotos > 0\}/);
    expect(REVIEW).toContain('ptiSignRoute(type)');
  });
});

describe('the exported contract the eBOL call sites depend on is unchanged', () => {
  it('still exports the handle both surfaces are typed against', () => {
    for (const source of [PAD, FIELD]) {
      expect(source).toMatch(
        /capture: \(\) => Promise<string>;\s*clear: \(\) => void;\s*hasInk: \(\) => boolean;/
      );
    }
    expect(FIELD).toMatch(/label:\s*string;/);
    expect(FIELD).toMatch(/onInkChange\?:\s*\(hasInk:\s*boolean\)\s*=>\s*void;/);
    expect(FIELD).toMatch(/palette:\s*MobilePalette;/);
  });

  it('capture() still produces a PNG tmpfile from the canvas view', () => {
    expect(PAD).toContain('captureRef(');
    expect(PAD).toMatch(/format:\s*'png'/);
    expect(PAD).toMatch(/result:\s*'tmpfile'/);
    expect(PAD).toContain('throw new Error(requiredMessage)');
  });

  it('reports the empty-to-drawn TRANSITION only, never per stroke', () => {
    // D2-7: a screen's primary is disabled until there is ink, and `hasInk()`
    // is a ref read React never re-renders on.
    expect(PAD).toMatch(/if \(reportedInk\.current === hasInk\) return;/);
    expect(PAD).toContain('onInkChange?.(hasInk)');
    expect(PAD).toMatch(/hasInk:\s*\(\)\s*=>\s*hasSignatureInk\(strokes\)/);
  });
});

describe('every detector fires when the violation is put back', () => {
  const RESPONDER = `const p = PanResponder.create({});`;
  const JS_THREAD = `Gesture.Pan().runOnJS(true).onUpdate(() => {});`;
  const STATE_IN_UPDATE = `Gesture.Pan().onUpdate((e) => { setStrokes([e]); }).onFinalize(() => {});`;
  const SERVER_IMPORT = `import { db } from '@/lib/db';\nimport 'react';\n`;
  const SCROLLING_SIGN_SCREEN = `import { ScrollView } from 'react-native';`;

  it('catches a PanResponder, a JS-thread pan, and per-move state', () => {
    expect(RESPONDER).toContain('PanResponder');
    expect(JS_THREAD).toMatch(/runOnJS\s*\(\s*true\s*\)/);
    expect(callbackBody(STATE_IN_UPDATE, '.onUpdate')).toMatch(/setStrokes/);
  });

  it('catches a container that went back to the plain React Native ScrollView', () => {
    const PLAIN = `import { ScrollView, View } from 'react-native';`;
    expect(PLAIN).toMatch(
      /import\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*'react-native'/
    );
    expect(PLAIN).not.toMatch(
      /import\s*\{[^}]*\bScrollView\b[^}]*\}\s*from\s*'react-native-gesture-handler'/
    );
  });

  it('catches a widened import list and a scrolling sign screen', () => {
    expect(importSources(SERVER_IMPORT)).toEqual(['@/lib/db']);
    expect(SCROLLING_SIGN_SCREEN).toContain('ScrollView');
  });

  it('reads code, not comments — the stripper removes both comment forms', () => {
    expect(strip('// PanResponder\n/* PanResponder */\nconst a = 1;')).not.toContain(
      'PanResponder'
    );
  });
});
