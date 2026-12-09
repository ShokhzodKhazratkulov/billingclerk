/**
 * Shared fixtures for the PTI walk's contract suites.
 *
 * Lives in its own module rather than being copied into two test files: the v2
 * case deliberately runs against the REAL frozen seed (`CARHAUL_V2_SECTIONS`
 * via `ptiTemplateSeed`), so a second hand-maintained copy would be a second
 * thing to drift when the template content changes — which is exactly the
 * failure these suites exist to catch. Mirrors `offline/driver-outbox-fixtures.ts`.
 */
import { ptiTemplateSeed } from '@billingclerk/shared/pti-templates';
import type { PtiTemplate } from './pti-domain';
import type { PtiPriorDefectLike } from './pti-zone-contract';

/**
 * The walk's whole model, tested with no renderer.
 *
 * The v2 case runs against the REAL frozen seed (`CARHAUL_V2_SECTIONS` via
 * `ptiTemplateSeed`), not a hand-written fixture: the thing that can break the
 * walk is the actual template content losing its `walkOrder` or its `help`,
 * and a fixture that always carries them would never notice.
 */

export const v2: PtiTemplate = {
  id: 'template-v2',
  equipmentType: 'CarHaulTruck',
  name: 'Car Hauler Pre/Post-Trip',
  version: 3,
  contentVersion: 2,
  sections: ptiTemplateSeed('CarHaulTruck').sections.map((section) => ({
    ...section,
    items: section.items.map((item) => ({ ...item })),
  })),
};

/** A v1-shaped template: sections in template order, no walkOrder, no help. */
export const v1: PtiTemplate = {
  id: 'template-v1',
  equipmentType: 'CarHaulTruck',
  name: 'Car Hauler Pre/Post-Trip',
  version: 1,
  sections: [
    {
      key: 'approach',
      label: 'Approach',
      items: [
        { key: 'no_puddles', label: 'No puddles', critical: false },
        { key: 'dot_numbers', label: 'DOT numbers visible', critical: false },
      ],
    },
    {
      key: 'brakes',
      label: 'Brakes',
      items: [{ key: 'air_builds', label: 'Air builds', critical: true }],
    },
  ],
};


/** The prior report the gate cases share: one repaired, one still open, and
 *  one on a v1 row that v2 dropped — the three shapes the screen must tell
 *  apart. */
export const defects: PtiPriorDefectLike[] = [
  {
    id: 'defect-repaired',
    sectionKey: 'walk_around',
    itemKey: 'lights_reflectors',
    label: 'Lights, reflectors and conspicuity tape',
    severity: 'NeedsRepair',
    status: 'Repaired',
    note: 'Right rear marker lamp out.',
    resolvedAt: '2026-09-08T20:00:00.000Z',
    resolutionNote: 'Replaced the lamp.',
  },
  {
    id: 'defect-open',
    sectionKey: 'walk_around',
    itemKey: 'suspension_frame',
    label: 'Suspension, airbags and frame',
    severity: 'Minor',
    status: 'Open',
    note: 'Weep at the airbag fitting.',
    resolvedAt: null,
    resolutionNote: null,
  },
  {
    id: 'defect-retired-item',
    sectionKey: 'approach',
    itemKey: 'dot_numbers',
    label: 'DOT numbers visible',
    severity: 'Minor',
    status: 'Open',
    note: null,
    resolvedAt: null,
    resolutionNote: null,
  },
];

