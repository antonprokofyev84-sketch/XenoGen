import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { INITIAL_CELLS } from '@/data/initial/cells';
import { createCellNode, createPoiNode } from '@/systems/world/initialWorldFactory';
import type { InitialPoiDetails, PoiTemplateDefinition } from '@/types/poiContent.types';

import { assertValidInitialData, validateInitialData } from './validateInitialData';

function bundleWithDetails(details: Partial<InitialPoiDetails>) {
  const bundle = createInitialDataBundle();
  return {
    ...bundle,
    poisByCell: {
      ...bundle.poisByCell,
      '0-0': bundle.poisByCell['0-0']?.map((poi) =>
        poi.id === 'fixtureRegionCache' ? { ...poi, details: { ...poi.details, ...details } } : poi,
      ),
    },
  };
}

describe('POI discovery initial data', () => {
  it('reserves the dynamic POI namespace for the region simulation', () => {
    const bundle = createInitialDataBundle();
    const id = 'dynamic:0-0:1';
    const issues = validateInitialData({
      ...bundle,
      poisByCell: {
        ...bundle.poisByCell,
        '0-0': bundle.poisByCell['0-0']?.map((poi) =>
          poi.id === 'fixtureRegionCache' ? { ...poi, id } : poi,
        ),
      },
    });
    expect(issues).toContainEqual({
      path: `INITIAL_POIS_BY_CELL.${id}`,
      message: expect.stringContaining('dynamic:'),
    });
  });

  it('validates the new regional fixtures and all three initial discovery states', () => {
    expect(() => assertValidInitialData(createInitialDataBundle())).not.toThrow();
    for (const discoveryState of ['hidden', 'unknown', 'revealed'] as const) {
      expect(validateInitialData(bundleWithDetails({ discoveryState }))).toEqual([]);
    }
  });

  it('normalizes hidden by default and lets a placement override template difficulty', () => {
    const template: PoiTemplateDefinition = { details: { discoveryDifficulty: 50 } };
    const placement = { id: 'test', templateId: 'test', parentId: '0-0', details: {} };
    expect(
      createPoiNode(placement, createCellNode(INITIAL_CELLS[0]), template).details,
    ).toMatchObject({
      discoveryState: 'hidden',
      discoveryDifficulty: 50,
    });
    expect(
      createPoiNode(
        { ...placement, details: { discoveryState: 'unknown', discoveryDifficulty: 0 } },
        createCellNode(INITIAL_CELLS[0]),
        template,
      ).details,
    ).toMatchObject({ discoveryState: 'unknown', discoveryDifficulty: 0 });
    expect(
      createPoiNode(placement, createCellNode(INITIAL_CELLS[0]), undefined).details,
    ).toMatchObject({
      discoveryState: 'hidden',
      discoveryDifficulty: 0,
    });
  });

  it('reports an invalid state from external data at its placement path', () => {
    const bundle = bundleWithDetails({
      discoveryState: 'invalid' as InitialPoiDetails['discoveryState'],
    });
    const issues = validateInitialData(bundle);
    expect(issues).toContainEqual({
      path: expect.stringMatching(/fixture|POIS_BY_CELL/),
      message: expect.stringContaining('состояние обнаружения'),
    });
    expect(issues.some((issue) => issue.path.endsWith('.details.discoveryState'))).toBe(true);
  });

  it.each([-1, NaN, Infinity, -Infinity])(
    'rejects invalid difficulty %s in placements and templates',
    (discoveryDifficulty) => {
      const bundle = bundleWithDetails({ discoveryDifficulty });
      const issues = validateInitialData({
        ...bundle,
        poiTemplates: {
          ...bundle.poiTemplates,
          fixtureRegionCache: {
            ...bundle.poiTemplates.fixtureRegionCache,
            details: { discoveryDifficulty },
          },
        },
      });
      expect(issues.filter((issue) => issue.path.endsWith('.discoveryDifficulty'))).toHaveLength(2);
    },
  );

  it.each([0, 0.5, 50, 1000])('accepts finite nonnegative difficulty %s', (discoveryDifficulty) => {
    expect(validateInitialData(bundleWithDetails({ discoveryDifficulty }))).toEqual([]);
  });
});
