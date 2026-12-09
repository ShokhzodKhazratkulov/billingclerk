import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guards for the condition diagram.
 *
 * `apps/mobile/vitest.config.ts` runs in a `node` environment with no React
 * renderer and matches only `.ts`, so NOTHING in this package can render a
 * component. That is not a gap to apologise for — it is the measured reason PR
 * 355 shipped a coordinate-drift defect with an entirely green suite.
 *
 * These guards pin the structural properties that decide whether a mark lands
 * where the driver put it. THEY PROVE THE SHAPE OF THE CODE AND NOTHING ABOUT
 * THE RUNTIME. Said plainly because the previous version of this file oversold
 * itself and cost a release: it pinned "the mirror is below the Pressable" and
 * stayed green while the passenger panel stored every tap at its mirror
 * complement, because `locationX` is reported in the coordinate space of the
 * deepest hit-testable VIEW, not of the responder (defect class C-38).
 *
 * The runtime proof of the coordinate space is the SIMULATOR ROUND TRIP — tap a
 * known visual fraction, read the durable store, confirm the stored x is that
 * fraction and not `1 - x`, on BOTH panels. No assertion in this package can
 * stand in for it.
 *
 * Every match below runs against COMMENT-STRIPPED source, so a guard can never
 * be satisfied by the prose that explains it.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(HERE, '..', '..');
const PANEL = path.join(HERE, 'condition-diagram-panel.tsx');

/** Code only. A comment that names a construct is not that construct. */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * The source text of one JSX `<View>` element, opening tag through its matching
 * close — real nesting, self-closing tags counted as closed.
 *
 * Index arithmetic on prose markers is what the old guard did; it survived a
 * restructure that changed the runtime and reported green. This walks the tree.
 */
function viewElement(source: string, openAt: number): string {
  const CLOSE = '</View>';
  let depth = 0;
  let cursor = openAt;
  for (;;) {
    const nextOpen = source.indexOf('<View', cursor + 1);
    const nextClose = source.indexOf(CLOSE, cursor + 1);
    if (nextClose === -1) throw new Error('unbalanced <View> in panel source');
    if (nextOpen !== -1 && nextOpen < nextClose) {
      const tagEnd = source.indexOf('>', nextOpen);
      // `<View ... />` opens and closes in one tag: not a nesting level.
      if (source[tagEnd - 1] !== '/') depth += 1;
      cursor = nextOpen;
      continue;
    }
    if (depth === 0) return source.slice(openAt, nextClose + CLOSE.length);
    depth -= 1;
    cursor = nextClose;
  }
}

/**
 * The two files allowed to mirror the vehicle artwork, and why each is safe.
 *
 * Measured, not assumed — the design brief claimed the diagram panel would be
 * the ONLY file containing `scaleX: -1`, and that was already false when it was
 * written: `inspection-camera-guide.tsx` has mirrored the left art for the right
 * angle since the guided camera shipped. A guard asserting the brief's claim
 * would have been red on arrival.
 *
 * The camera guide is safe for a reason worth naming rather than grandfathering:
 * it contains no `Pressable` and no `onPress` anywhere, so there is no touch
 * coordinate for a transform to distort. It is a passive overlay. The diagram
 * panel IS a touch target, which is why its transform placement is pinned
 * separately below.
 */
const MIRROR_ALLOWED = [
  'design/inspection/condition-diagram-panel.tsx',
  'design/inspection/inspection-camera-guide.tsx',
];

/**
 * A JSX element's OPENING TAG, `<Tag` through the `>` that actually ends it.
 *
 * Not `indexOf('>')`: the first `>` in this file's `<Pressable` is the arrow of
 * `onAccessibilityAction={(event) => …}`, so the naive slice stops before the
 * `style` prop and a mirror hoisted onto the tap catcher passes unseen. That was
 * measured, not imagined — this helper exists because the first version of the
 * guard below was green against exactly that break.
 */
function openingTag(source: string, at: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = at; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    else if (ch === '>' && depth === 0) return source.slice(at, i + 1);
  }
  throw new Error('unterminated JSX opening tag in panel source');
}

/** The mirrored art element, located structurally rather than by prose. */
function mirroredArt(source: string): { element: string; endsAt: number } {
  const mirrorAt = source.indexOf('panel.mirrored && styles.mirrored');
  expect(mirrorAt).toBeGreaterThan(-1);
  const openAt = source.lastIndexOf('<View', mirrorAt);
  const element = viewElement(source, openAt);
  return { element, endsAt: openAt + element.length };
}

describe('the mirror never sits above the touch surface', () => {
  it('is declared only in the two files that are allowed to mirror artwork', () => {
    // A third `scaleX: -1` is a third opinion about which way the car faces.
    // On a surface that also takes taps, that puts passenger-side marks on the
    // driver's door of a signed document.
    const offenders = sourceFiles(SRC).filter(
      (file) =>
        !file.endsWith('.test.ts') &&
        !file.endsWith('.test.tsx') &&
        /scaleX:\s*-1/.test(code(file))
    );
    expect(offenders.map((file) => path.relative(SRC, file)).sort()).toEqual(
      [...MIRROR_ALLOWED].sort()
    );
  });

  it('confirms the camera guide is exempt because it takes no touches', () => {
    // The premise of its exemption, pinned. Give the guide a Pressable and this
    // reddens — correctly, because the reasoning above would no longer hold.
    expect(code(path.join(HERE, 'inspection-camera-guide.tsx'))).not.toMatch(
      /Pressable|onPress|onTouch/
    );
  });

  it('opens the tap catcher only AFTER the mirrored element has closed', () => {
    // THE C-38 GUARD. `locationX` is `[uiTouch locationInView:componentView]`
    // where componentView is the deepest view answering `touchEventEmitterAtPoint:`
    // (RCTSurfaceTouchHandler.mm:59,82-92 → BaseTouch.cpp:16) — NOT the responder.
    // Put the transformed art anywhere under the tap catcher and every tap on
    // the passenger panel arrives as `1 - x`, which is the shipped defect: the
    // dot drew where the finger was not and the BOL named the far end of the car.
    //
    // This proves a TREE PROPERTY, not a behaviour. The Simulator round trip is
    // the runtime proof and cannot be replaced by anything in this file.
    const source = code(PANEL);
    const { endsAt } = mirroredArt(source);
    const pressableAt = source.indexOf('<Pressable');
    expect(pressableAt).toBeGreaterThan(-1);
    // Greater than the CLOSE of the mirrored element ⇒ sibling, never ancestor
    // (an ancestor would open before it) and never descendant.
    expect(pressableAt).toBeGreaterThan(endsAt);
  });

  it('keeps every touchable construct out of the transformed subtree', () => {
    // The complement of the rule above: nesting a handler INSIDE the mirror is
    // the other way to make the hit view a transformed one.
    const { element } = mirroredArt(code(PANEL));
    expect(element).not.toMatch(/Pressable|onPress|onTouch|onLayout/);
  });

  it('makes the transformed subtree pointer-transparent', () => {
    // Belt to the sibling brace. Even laid over the tap catcher, a
    // pointerEvents="none" view returns nil from hitTest
    // (RCTViewComponentView.mm:777-778) and can never become the frame
    // `locationX` is measured in.
    const { element } = mirroredArt(code(PANEL));
    const openingTag = element.slice(0, element.indexOf('>'));
    expect(openingTag).toMatch(/pointerEvents="none"/);
  });

  it('never puts the mirror on the tap catcher itself', () => {
    // The whole opening tag, arrow functions and all.
    const source = code(PANEL);
    expect(openingTag(source, source.indexOf('<Pressable'))).not.toMatch(
      /mirror/i
    );
  });

  it('references the mirror style exactly once, on the art element', () => {
    // The count is the point. Two references means a second node is mirrored,
    // and the tests above only ever inspect the first one — which is how a
    // mirror hoisted onto the tap catcher hid from an earlier draft of this
    // file while every other assertion stayed green.
    const source = code(PANEL);
    expect(source.match(/styles\.mirrored/g) ?? []).toHaveLength(1);
    const { element, endsAt } = mirroredArt(source);
    expect(element).toContain('styles.mirrored');
    expect(source.indexOf('styles.mirrored')).toBeLessThan(endsAt);
  });

  it('keeps every marker dot pointer-transparent', () => {
    // A 22pt dot with pointerEvents auto becomes the hit view, and `locationX`
    // then arrives relative to the DOT — 0..22 — so `markAtPoint` misses and
    // `normalizeTap` records a point on the vehicle's nose. Same class, smaller
    // blast radius, equally invisible here.
    const source = code(PANEL);
    expect(source).toMatch(/key=\{mark\.id\}\s+pointerEvents="none"/);
  });

  it('keeps the marker layer OUTSIDE the transformed element', () => {
    // The markers' `left` must be in the same displayed space as the tap.
    // Inside the mirror they would flip too, double-applying it.
    const source = code(PANEL);
    const { endsAt } = mirroredArt(source);
    expect(source.indexOf('placed.map(')).toBeGreaterThan(endsAt);
  });

  it('hands normalizeTap the raw event coordinate, unflipped', () => {
    // §E.2 pins `normalizeTap`, and the fix for C-38 is structural. A mirror
    // un-applied HERE would double-correct the moment the tree is right again.
    const source = code(PANEL);
    expect(source).toMatch(
      /x:\s*event\.nativeEvent\.locationX,\s*y:\s*event\.nativeEvent\.locationY,/
    );
    expect(source).not.toMatch(/1\s*-\s*(point|event\.nativeEvent\.location)/);
  });
});

describe('one panel, one size, one view', () => {
  it('measures each panel independently rather than sharing a screen size', () => {
    // The PR 355 defect in structural form. A sedan side panel is 2.91:1 and
    // its front 1.35:1; feeding one size to both still returns a coordinate
    // inside 0..1 — it does not return null, it records a different panel of
    // the car. Only per-panel measurement makes that unrepresentable.
    const source = code(PANEL);
    expect(source).toMatch(/onLayout=\{\(event\) => setSize\(event\.nativeEvent\.layout\)\}/);
    expect(source).toMatch(/const \[size, setSize\] = useState/);
  });

  it('takes its aspect ratio from the panel, which is what removes the letterbox', () => {
    const source = code(PANEL);
    expect(source).toMatch(/aspectRatio:\s*panel\.ratio/);
  });

  it('offers a screen-reader path that records the panel without a coordinate', () => {
    // A coordinate tap is meaningless to a VoiceOver user, and a surface whose
    // ONLY way to record damage is a tap on artwork records nothing for them.
    // The named action stores view/x/y all absent — the one shape the boundary
    // and the server accept beside a full trio — and the panel still reaches
    // the BOL through the free-text area.
    const source = code(PANEL);
    expect(source).toMatch(/accessibilityActions=\{\[/);
    expect(source).toMatch(/name: 'addMark', label: `Add mark to \$\{panel\.label\}`/);
    expect(source).toMatch(/actionName === 'addMark'\) onAddUnplaced\(\)/);
  });

  it('resolves the tap and every marker against the SAME rect', () => {
    // Not "a rect computed the same way" — the same value. The drift shipped
    // last time because the tap normalized against `outlineRect` while the
    // marker drew at a percentage of the outer box.
    const source = code(PANEL);
    expect(source).toMatch(/const rect: Rect = outlineRect\(size, art\)/);
    expect(source).toMatch(/markerOffset\(rect,/);
    expect(source).toMatch(/markAtPoint\(placed, panel\.view, rect, point\)/);
    // A percentage-positioned marker is the exact shape of the old bug.
    expect(source).not.toMatch(/left:\s*`\$\{/);
    expect(source).not.toMatch(/top:\s*`\$\{/);
  });
});
