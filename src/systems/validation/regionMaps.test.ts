import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import type { InitialPoi } from '@/types/poiContent.types';
import type { RegionMapDefinition, RegionPoint } from '@/types/region.types';

import { assertValidInitialData, validateInitialData } from './validateInitialData';

const regionMap: RegionMapDefinition = {
  size: { width: 1600, height: 1600 },
  background: 'region.png',
};

function bundleWithMap(overrides: Partial<RegionMapDefinition> = {}) {
  return {
    ...createInitialDataBundle(),
    regionMaps: { '0-0': { ...regionMap, ...overrides } },
  };
}

function bundleWithPoi(poiId: string, changes: Partial<InitialPoi>) {
  const bundle = bundleWithMap();
  return {
    ...bundle,
    poisByCell: Object.fromEntries(
      Object.entries(bundle.poisByCell).map(([cellId, pois]) => [
        cellId,
        pois?.map((poi) => (poi.id === poiId ? { ...poi, ...changes } : poi)),
      ]),
    ),
  };
}

describe('Region map initial data', () => {
  it.each([NaN, Infinity, -1, 1000])(
    'rejects invalid raw threat %s before resolving levels',
    (threat) => {
      const bundle = bundleWithMap();
      const cells = structuredClone(bundle.cells);
      cells[0].details.regionParameters.threat = threat;
      expect(validateInitialData({ ...bundle, cells })).toEqual([
        { path: 'INITIAL_CELLS[0].details.regionParameters.threat', message: expect.any(String) },
      ]);
    },
  );

  it('distinguishes absolute POI levels from signed integer modifiers', () => {
    const bundle = bundleWithMap();
    const fixtureHub = {
      ...bundle.poiTemplates.fixtureHub,
      regionLevelOverrides: { threat: -1, prosperity: 10, techLevel: 9, contamination: 0 },
      regionLevelModifiers: { threat: -1, techLevel: 0.5 },
    };
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, fixtureHub },
    });
    expect(issues.map(({ path }) => path)).toEqual([
      'POI_TEMPLATES.fixtureHub.regionLevelOverrides.threat',
      'POI_TEMPLATES.fixtureHub.regionLevelOverrides.prosperity',
      'POI_TEMPLATES.fixtureHub.regionLevelModifiers.techLevel',
    ]);
  });

  it.each([
    ['fixtureRegionWorkshop', 'workshop'],
    ['fixtureCaravan', 'tradingPost'],
  ])('rejects category %s / %s outside the static POI contract', (templateId, category) => {
    const bundle = bundleWithMap();
    const template = { ...bundle.poiTemplates[templateId] };
    Object.assign(template, { category });
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, [templateId]: template },
    });
    expect(issues).toEqual([
      { path: `POI_TEMPLATES.${templateId}.category`, message: expect.any(String) },
    ]);
  });

  it.each([
    { type: 'smoke' },
    { type: 'fog', visibility: 'always' },
    { type: 'smoke', visibility: 'hidden' },
  ])('rejects invalid POI map effects %j', (mapEffect) => {
    const bundle = bundleWithMap();
    const workshop = { ...bundle.poiTemplates.fixtureRegionWorkshop };
    Object.assign(workshop, { mapEffect });
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, fixtureRegionWorkshop: workshop },
    });
    expect(issues).toEqual([
      { path: 'POI_TEMPLATES.fixtureRegionWorkshop.mapEffect', message: expect.any(String) },
    ]);
  });

  it.each(['0-0', 'fixtureHub', 'fixtureDecaySite'])(
    'rejects a foreign or cyclic parent %s',
    (parentId) => {
      const issues = validateInitialData(bundleWithPoi('fixtureDecaySite', { parentId }));
      expect(issues).toContainEqual(
        expect.objectContaining({ path: 'INITIAL_POIS_BY_CELL.1-0.fixtureDecaySite.parentId' }),
      );
    },
  );
  it('rejects a cycle through another POI within the same cell', () => {
    const bundle = bundleWithMap();
    // The technical cell in the canonical bundle contains fixtureDecaySite.
    const [site] = bundle.poisByCell['1-0']!;
    const issues = validateInitialData({
      ...bundle,
      poisByCell: {
        ...bundle.poisByCell,
        '1-0': [
          { ...site, parentId: 'second' },
          { ...site, id: 'second', parentId: site.id },
        ],
      },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.1-0.fixtureDecaySite.parentId',
      message: expect.stringContaining('Цикл'),
    });
  });
  it('shares one ID namespace between POIs and cells', () => {
    const issues = validateInitialData(bundleWithPoi('fixtureDecaySite', { id: '0-0' }));
    expect(issues).toContainEqual(expect.objectContaining({ path: 'INITIAL_POIS_BY_CELL.0-0' }));
  });
  it('does not accept prototype keys for an archetype', () => {
    const bundle = bundleWithMap();
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: {
        ...bundle.poiTemplates,
        fixturePatrol: { ...FIXTURE_POI_TEMPLATES.fixturePatrol, archetypeId: 'constructor' },
      },
    });
    expect(issues).toContainEqual(
      expect.objectContaining({ path: 'POI_TEMPLATES.fixturePatrol.archetypeId' }),
    );
  });
  it('validates the canonical bundle with the start, known POI and a cell without a map', () => {
    const bundle = createInitialDataBundle();

    expect(() => assertValidInitialData(bundle)).not.toThrow();
    expect(bundle.initialPartyPosition).toEqual({ cellId: '0-0', position: { x: 688, y: 832 } });
    expect(bundle.regionMaps['0-0']?.size).toEqual({ width: 1600, height: 1600 });
    expect(bundle.regionMaps['0-0']?.background).toBeTruthy();
    expect(bundle.regionMaps['1-0']).toBeUndefined();
    expect(bundle.poisByCell['0-0']?.find((poi) => poi.id === 'fixtureHub')).toMatchObject({
      parentId: '0-0',
      regionPosition: { x: 1136, y: 1104 },
      details: { discoveryState: 'revealed' },
    });
  });

  it('allows a temporary patrol on a map without exits', () => {
    assertValidInitialData(bundleWithPoi('fixturePatrol', { details: { lifetimeDaysLeft: 1 } }));
  });

  it('requires the start map even without mobile actors or region placements', () => {
    const bundle = bundleWithMap();
    const poisByCell = Object.fromEntries(
      Object.entries(bundle.poisByCell).map(([id, pois]) => [
        id,
        pois?.map((poi) => ({ ...poi, regionPosition: undefined })),
      ]),
    );
    for (const [id, pois] of Object.entries(poisByCell))
      poisByCell[id] = pois?.filter((poi) => !bundle.poiTemplates[poi.templateId].movement);
    expect(validateInitialData({ ...bundle, poisByCell, regionMaps: {} })).toContainEqual({
      path: 'INITIAL_PARTY_POSITION.cellId',
      message: expect.stringContaining('Стартовой'),
    });
    expect(
      validateInitialData({
        ...bundle,
        initialPartyPosition: { ...bundle.initialPartyPosition, cellId: '1-0' },
      }),
    ).toContainEqual({
      path: 'INITIAL_PARTY_POSITION.cellId',
      message: expect.stringContaining('Стартовой'),
    });
  });

  it('rejects a map whose cell does not exist', () => {
    const bundle = bundleWithMap();
    expect(
      validateInitialData({
        ...bundle,
        regionMaps: { ...bundle.regionMaps, '9-9': regionMap },
      }),
    ).toEqual([
      {
        path: 'REGION_MAP_DEFINITIONS.9-9',
        message: expect.stringContaining('несуществующую клетку'),
      },
    ]);
  });

  it.each(['width', 'height'] as const)('rejects invalid %s values', (dimension) => {
    for (const value of [0, -1, NaN, Infinity, -Infinity]) {
      const issues = validateInitialData(
        bundleWithMap({ size: { ...regionMap.size, [dimension]: value } }),
      );
      expect(issues).toContainEqual({
        path: `REGION_MAP_DEFINITIONS.0-0.size.${dimension}`,
        message: expect.any(String),
      });
    }
  });

  it('rejects an empty background', () => {
    expect(validateInitialData(bundleWithMap({ background: ' ' }))).toEqual([
      { path: 'REGION_MAP_DEFINITIONS.0-0.background', message: expect.any(String) },
    ]);
  });

  describe.each([
    {
      name: 'start',
      withPosition: (position: RegionPoint) => ({
        ...bundleWithMap(),
        initialPartyPosition: { cellId: '0-0', position },
      }),
      path: 'INITIAL_PARTY_POSITION.position',
    },
    {
      name: 'POI',
      withPosition: (position: RegionPoint) =>
        bundleWithPoi('fixtureHub', { regionPosition: position }),
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHub.regionPosition',
    },
  ])('$name position', ({ withPosition, path }) => {
    it.each(['x', 'y'] as const)('rejects out-of-bounds and non-finite %s', (axis) => {
      for (const value of [-1, 1601, NaN, Infinity, -Infinity]) {
        expect(validateInitialData(withPosition({ x: 800, y: 800, [axis]: value }))).toEqual([
          { path: `${path}.${axis}`, message: expect.any(String) },
        ]);
      }
    });

    it.each([
      { x: 0, y: 0 },
      { x: 1600, y: 1600 },
      { x: 425.5, y: 960.25 },
    ])('accepts valid coordinates $x, $y', (position) => {
      expect(validateInitialData(withPosition(position))).toEqual([]);
    });
  });

  it('checks each axis against its own map dimension', () => {
    expect(
      validateInitialData({
        ...bundleWithMap({ size: { width: 1600, height: 1920 } }),
        initialPartyPosition: { cellId: '0-0', position: { x: 1601, y: 1760 } },
      }),
    ).toEqual([{ path: 'INITIAL_PARTY_POSITION.position.x', message: expect.any(String) }]);
  });

  it.each([
    { id: 'fixtureOpenSite', cell: '0-0', reason: 'nested POI', message: 'прямому ребёнку' },
    {
      id: 'fixtureDecaySite',
      cell: '1-0',
      reason: 'cell without a map',
      message: 'нет региональной карты',
    },
  ])('rejects coordinates on $id ($reason)', ({ id, cell, message }) => {
    const bundle = bundleWithPoi(id, { regionPosition: { x: 50, y: 50 } });
    expect(validateInitialData(bundle)).toEqual([
      {
        path: `INITIAL_POIS_BY_CELL.${cell}.${id}.regionPosition`,
        message: expect.stringContaining(message),
      },
    ]);
  });

  it('requires a position for a direct child of a cell with a map', () => {
    expect(validateInitialData(bundleWithPoi('fixtureHub', { regionPosition: undefined }))).toEqual(
      [
        {
          path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHub.regionPosition',
          message: expect.stringContaining('нужна региональная позиция'),
        },
        {
          path: 'INITIAL_POIS_BY_CELL.0-0.fixturePatrol.movement.anchor',
          message: 'Якорь патруля должен быть POI с позицией в том же регионе',
        },
      ],
    );
  });
});
