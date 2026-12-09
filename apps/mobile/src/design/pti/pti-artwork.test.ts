import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ptiTemplateSeed } from '@billingclerk/shared/pti-templates';
import { buildPtiZones } from '@/pti/pti-zone-contract';
import type { PtiAnswer } from '@/pti/pti-domain';
import { PtiItemRow } from '@/screens/pti-item-row';
import { PtiZoneArtwork, PtiStatusArtwork } from './pti-artwork';
import { ptiAnswerMark, ptiVerdictMark, ptiWalkMapMatches } from './pti-artwork-contract';
import { answerKey, defectSummary } from '@/pti/pti-domain';

const viewport = vi.hoisted(() => ({ width: 390, fontScale: 1 }));

// Render the actual component tree, substituting only the native host views.
// This catches a valid file/registry that is never connected to an Image.
vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  function host(props: Record<string, unknown> & { children?: ReactNode }) {
    const styles = [props.style].flat(5).filter(Boolean);
    return createElement('div', {
      'data-testid': props.testID,
      'aria-label': props.accessibilityLabel,
      'aria-hidden': props.accessibilityElementsHidden || undefined,
      'data-styles': JSON.stringify(styles),
      'data-lines': props.numberOfLines,
    }, props.children);
  }
  return {
    View: host, Text: host,
    useColorScheme: () => 'light',
    useWindowDimensions: () => viewport,
    StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {}, hairlineWidth: 1 },
  };
});

vi.mock('../mobile-components', async () => {
  const { createElement } = await import('react');
  return { FieldPressable: (props: Record<string, unknown> & { children?: ReactNode }) =>
    createElement('button', {
      'data-testid': props.testID,
      'aria-label': props.accessibilityLabel,
      'data-styles': JSON.stringify([props.style].flat(5).filter(Boolean)),
      'aria-expanded': (props.accessibilityState as { expanded?: boolean } | undefined)?.expanded,
    }, props.children),
  };
});

vi.mock('@/design', async () => ({
  ...await import('../foundation'),
  ...await import('../mobile-components'),
}));

vi.mock('expo-image', async () => {
  const { createElement } = await import('react');
  return { Image: (props: { source: string; testID: string; contentFit: string }) =>
    createElement('img', { src: props.source, 'data-testid': props.testID, 'data-fit': props.contentFit, alt: '' }),
  };
});

vi.mock('@/components/symbol-view', () => ({ SymbolView: () => null }));

const template = { ...ptiTemplateSeed('CarHaulTruck'), id: 'artwork-test', version: 1 };
const zones = buildPtiZones(template);

describe('PTI artwork connected to the inspection', () => {
  it('renders every real v2 item beside its own accessible label and exact image', () => {
    for (const item of template.sections.flatMap((section) => section.items)) {
      const markup = renderToStaticMarkup(createElement(PtiItemRow, {
        item, answer: undefined, photoCount: 0, accessibilityLayout: false, onPress: () => {},
      }));
      expect(markup).toContain(`pti-item-art-${item.key}`);
      expect(markup).toContain(`${item.key}.png`);
      expect(markup).toContain('data-fit="contain"');
      expect(markup).toContain('aria-label=');
      expect(markup).toContain(item.label.replaceAll('&', '&amp;'));
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).not.toContain('pti-status-art-pass');
    }
  });

  it('renders the correct hero for each zone without changing walk controls', () => {
    for (const zone of zones) {
      const markup = renderToStaticMarkup(createElement(PtiZoneArtwork, { zone, zones }));
      expect(markup).toContain(`zone_${zone.key}.png`);
      expect(markup).toContain('aria-expanded="false"');
      expect(markup).toContain('Show walk overview');
    }
  });

  it('preserves readable text with no invented picture for old or unfamiliar items', () => {
    const item = { ...template.sections[0].items[0], key: 'legacy_check', label: 'Legacy inspection' };
    const markup = renderToStaticMarkup(createElement(PtiItemRow, {
      item, answer: undefined, photoCount: 0, accessibilityLayout: false, onPress: () => {},
    }));
    expect(markup).toContain('Legacy inspection');
    expect(markup).not.toContain('<img');
  });

  it('stacks pictures above uncapped text on a narrow phone', () => {
    viewport.width = 320;
    try {
      const markup = renderToStaticMarkup(createElement(PtiItemRow, {
        item: template.sections[0].items[0], answer: undefined, photoCount: 0,
        accessibilityLayout: false, onPress: () => {},
      }));
      expect(markup).toContain('&quot;flexDirection&quot;:&quot;column&quot;');
      expect(markup).not.toContain('data-lines=');
    } finally { viewport.width = 390; }
  });

  it('renders all four status illustrations without replacing their neighboring labels', () => {
    for (const mark of ['pass', 'defect', 'critical', 'photo'] as const) {
      const markup = renderToStaticMarkup(createElement(PtiStatusArtwork, { mark }));
      expect(markup).toContain(`pti-status-art-${mark}`);
      expect(markup).toContain('aria-hidden="true"');
    }
  });
});

describe('PTI illustration meaning', () => {
  it.each([
    [undefined, null],
    [{ result: 'NA' }, null],
    [{ result: 'Pass' }, 'pass'],
    [{ result: 'Fail', severity: 'Minor' }, 'defect'],
    [{ result: 'Fail', severity: 'NeedsRepair' }, 'defect'],
    [{ result: 'Fail', severity: 'OutOfService' }, 'critical'],
  ] as const)('does not invent a passed result for %j', (answer, expected) => {
    expect(ptiAnswerMark(answer as PtiAnswer | undefined)).toBe(expected);
  });

  it('shows no five-zone map for legacy, missing, reordered, or custom zones', () => {
    expect(ptiWalkMapMatches(zones)).toBe(true);
    expect(ptiWalkMapMatches(zones.slice(1))).toBe(false);
    expect(ptiWalkMapMatches([...zones].reverse())).toBe(false);
    expect(ptiWalkMapMatches([...zones, zones[0]])).toBe(false);
    expect(ptiWalkMapMatches(zones.map((zone) => ({ key: `legacy_${zone.key}` })))).toBe(false);
  });

  it('shows a repair mark for a minor defect even when the rig is safe to operate', () => {
    const section = template.sections.find((zone) => zone.items.some((item) => !item.critical))!;
    const item = section.items.find((item) => !item.critical)!;
    const summary = defectSummary(template, {
      [answerKey(section.key, item.key)]: { result: 'Fail', severity: 'Minor', note: 'Repair needed' },
    });
    expect(summary.hasDefects).toBe(true);
    expect(ptiVerdictMark(summary)).toBe('defect');
  });
});
