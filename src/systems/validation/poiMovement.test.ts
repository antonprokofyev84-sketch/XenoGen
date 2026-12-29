import { assert, describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { ESCORT_PLACEMENTS, ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import {
  assertValidInitialData,
  validateInitialData,
} from '@/systems/validation/validateInitialData';
import type { PoiMovementDefinition } from '@/types/region.types';

const withMovement = (movement: PoiMovementDefinition) => {
  const bundle = createInitialDataBundle();
  return {
    ...bundle,
    poiTemplates: {
      ...bundle.poiTemplates,
      fixtureCaravan: { ...FIXTURE_POI_TEMPLATES.fixtureCaravan, movement },
    },
  };
};

describe('Mobile POI initial data', () => {
  it('allows ordinary routes away from a gate with or without intermediate visits', () => {
    const finish = { type: 'poi', poiId: 'fixtureHub' } as const;
    const stop = {
      target: { type: 'point' as const, position: { x: 123, y: 200 } },
      durationMinutes: 0,
    };
    for (const stops of [[], [stop, stop]]) {
      const bundle = withMovement({ behavior: 'route', stops, finish });
      assertValidInitialData(bundle);
    }
  });

  it('requires at least one stop when no finish is given', () => {
    const bundle = withMovement({ behavior: 'route', stops: [] });
    expect(validateInitialData(bundle)).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.movement.stops',
      message: expect.any(String),
    });
    assertValidInitialData(
      withMovement({
        behavior: 'route',
        stops: [{ target: { type: 'poi', poiId: 'fixtureHub' }, durationMinutes: 0 }],
      }),
    );
  });

  it('validates locations and durations on the map of the assigned route', () => {
    const issues = validateInitialData(
      withMovement({
        behavior: 'route',
        stops: [
          { target: { type: 'point', position: { x: -1, y: 0 } }, durationMinutes: 0 },
          { target: { type: 'poi', poiId: 'fixturePatrol' }, durationMinutes: -1 },
        ],
        finish: { type: 'poi', poiId: 'fixtureOpenSite' },
      }),
    );
    const prefix = 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan.movement.';
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        prefix + 'stops.0.target.position.x',
        prefix + 'stops.1.target',
        prefix + 'finish',
        'POI_TEMPLATES.fixtureCaravan.movement.stops.1.durationMinutes',
      ]),
    );
  });

  const escort = ESCORT_TEMPLATES.fixturePatrol.movement;
  it.each([[], ['fixtureFarm', 'fixtureFarm']].map((stops) => ({ stops })))(
    'rejects invalid trade stops $stops',
    ({ stops }) => {
      const issues = validateInitialData(
        withMovement({ behavior: 'tradeRoute', stopCandidates: stops }),
      );
      expect(issues).toContainEqual({
        path: 'POI_TEMPLATES.fixtureCaravan.movement.stopCandidates',
        message: expect.any(String),
      });
    },
  );
  it.each(['missing', 'fixturePatrol', 'fixtureOpenSite', 'fixtureDecaySite'])(
    'rejects starting off the road and stopping at %s',
    (id) => {
      const issues = validateInitialData(
        withMovement({ behavior: 'tradeRoute', stopCandidates: [id] }),
      );
      const path = 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan';
      expect(issues).toContainEqual({
        path: path + '.regionPosition',
        message: expect.any(String),
      });
      expect(issues).toContainEqual({
        path: path + '.movement.stopCandidates',
        message: expect.any(String),
      });
    },
  );
  it('validates the separate caravan scene including the hired guard', () => {
    const bundle = createInitialDataBundle();
    assertValidInitialData({
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, ...ESCORT_TEMPLATES },
      poisByCell: { ...bundle.poisByCell, '0-0': ESCORT_PLACEMENTS },
    });
  });
  function withHiringOptions(choices: readonly string[]) {
    const bundle = createInitialDataBundle();
    return {
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, ...ESCORT_TEMPLATES },
      poisByCell: {
        ...bundle.poisByCell,
        '0-0': ESCORT_PLACEMENTS.map((poi) =>
          poi.id === 'fixtureHiredGuard'
            ? { ...poi, details: {}, mercenaryFactions: choices }
            : poi,
        ),
      },
    };
  }

  it.each(['mercenarys', 'guards', null, {}])(
    'reports the placement path for a malformed hiring list %j',
    (value) => {
      const bundle = withHiringOptions([]);
      const guard = bundle.poisByCell['0-0'].find(({ id }) => id === 'fixtureHiredGuard');
      assert.isDefined(guard);
      Object.assign(guard, { mercenaryFactions: value });
      expect(validateInitialData(bundle)).toContainEqual({
        path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHiredGuard.mercenaryFactions',
        message: expect.any(String),
      });
    },
  );

  it('reports a missing hiring option at its original index', () => {
    const choices = ['mercenarys'];
    choices[2] = 'mercenaryGuards';

    expect(validateInitialData(withHiringOptions(choices))).toEqual([
      {
        path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHiredGuard.mercenaryFactions.1',
        message: expect.any(String),
      },
    ]);
  });

  it('rejects a nested array even when it converts to a valid mercenary ID', () => {
    const choices = ['mercenarys'];
    Object.assign(choices, { 1: ['mercenaryGuards'] });
    expect(validateInitialData(withHiringOptions(choices))).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHiredGuard.mercenaryFactions.1',
      message: expect.any(String),
    });
  });

  it.each([
    { choices: [] },
    { choices: ['mercenarys', 'mercenarys'] },
    { choices: ['mercenarys', 'independents'] },
    { choices: ['mercenaryGuards', 'missing'] },
  ])('rejects invalid hiring options $choices before the draw', ({ choices }) => {
    const issues = validateInitialData(withHiringOptions(choices));
    expect(issues).toContainEqual({
      path: expect.stringContaining('fixtureHiredGuard.mercenaryFactions'),
      message: expect.any(String),
    });
  });

  it.each(['mercenarys', 'mercenaryGuards'])('checks reaction rules for hiring option %s', (id) => {
    const choices = ['mercenarys', 'mercenaryGuards'];
    const bundle = withHiringOptions(choices);
    const issues = validateInitialData({
      ...bundle,
      factions: {
        ...bundle.factions,
        [id]: { ...bundle.factions[id], groupReactionRules: undefined },
      },
    });
    expect(issues).toEqual([
      {
        path: `INITIAL_POIS_BY_CELL.0-0.fixtureHiredGuard.mercenaryFactions.${choices.indexOf(id)}`,
        message: expect.stringContaining('groupReactionRules'),
      },
    ]);
  });

  it('requires an exit for the surviving mercenaries', () => {
    const bundle = createInitialDataBundle();
    // В расстановке сопровождения все группы находятся на карте долины.
    const valley = bundle.regionMaps['0-0']!;
    const issues = validateInitialData({
      ...bundle,
      regionMaps: { ...bundle.regionMaps, '0-0': { ...valley, exits: [] } },
      poiTemplates: { ...bundle.poiTemplates, ...ESCORT_TEMPLATES },
      poisByCell: { ...bundle.poisByCell, '0-0': ESCORT_PLACEMENTS },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHiredGuard',
      message: expect.stringContaining('выход'),
    });
  });
  it('rejects a mercenary escort hired by another mercenary faction', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, ...ESCORT_TEMPLATES },
      poisByCell: {
        ...bundle.poisByCell,
        '0-0': ESCORT_PLACEMENTS.map((poi) =>
          poi.id === 'fixtureCaravan' ? { ...poi, details: { faction: 'mercenaryGuards' } } : poi,
        ),
      },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHiredGuard.movement.escortTargetId',
      message: expect.stringContaining('Нанимателю'),
    });
  });
  it.each(['missing', 'fixtureCaravan', 'fixtureHub', 'fixtureOpenSite', 'fixtureDecaySite'])(
    'rejects escort target %s',
    (escortTargetId) => {
      expect(validateInitialData(withMovement({ ...escort, escortTargetId }))).toContainEqual({
        path: 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan.movement.escortTargetId',
        message: expect.any(String),
      });
    },
  );
  it('rejects a cycle between two mobile groups', () => {
    const bundle = withMovement({ ...escort, escortTargetId: 'fixturePatrol' });
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: { ...bundle.poiTemplates, fixturePatrol: ESCORT_TEMPLATES.fixturePatrol },
      }),
    ).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixturePatrol.movement.escortTargetId',
      message: expect.stringContaining('Цикл'),
    });
  });
  it.each([-1, 81, NaN, Infinity])(
    'rejects invalid escort follow distance %s',
    (followDistance) => {
      expect(
        validateInitialData(
          withMovement({ ...escort, escortTargetId: 'fixturePatrol', followDistance }),
        ),
      ).toContainEqual({
        path: 'POI_TEMPLATES.fixtureCaravan.movement.followDistance',
        message: expect.any(String),
      });
    },
  );
  it.each([0, 80])('accepts escort follow distance %i at the boundary', (followDistance) => {
    expect(
      validateInitialData(
        withMovement({ ...escort, escortTargetId: 'fixturePatrol', followDistance }),
      ),
    ).toEqual([]);
  });
  it('requires a guard that can move', () => {
    const bundle = withMovement({ ...escort, escortTargetId: 'fixturePatrol' });
    expect(
      validateInitialData({
        ...bundle,
        groupArchetypes: {
          ...bundle.groupArchetypes,
          caravan: { ...bundle.groupArchetypes.caravan, baseWalkSpeed: 0 },
        },
      }),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.movement',
      message: expect.stringContaining('скорость'),
    });
  });
  it.each([0, 100])(
    'accepts a patrol with radius %i anchored to a point, site or mobile group',
    (radius) => {
      expect(
        validateInitialData(
          withMovement({
            behavior: 'patrol',
            radius,
            anchor: { type: 'point', position: { x: 0, y: 1600 } },
          }),
        ),
      ).toEqual([]);
      for (const poiId of ['fixtureHub', 'fixturePatrol'])
        assertValidInitialData(
          withMovement({
            behavior: 'patrol',
            radius,
            anchor: { type: 'poi', poiId },
          }),
        );
    },
  );
  it.each([-1, NaN, Infinity])('rejects invalid patrol radius %s', (radius) => {
    expect(
      validateInitialData(
        withMovement({
          behavior: 'patrol',
          radius,
          anchor: { type: 'poi', poiId: 'fixtureHub' },
        }),
      ),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.movement.radius',
      message: expect.any(String),
    });
  });
  it('rejects a cycle between an ordinary patrol and an escort', () => {
    const bundle = withMovement({
      behavior: 'patrol',
      radius: 100,
      anchor: { type: 'poi', poiId: 'fixturePatrol' },
    });
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: { ...bundle.poiTemplates, fixturePatrol: ESCORT_TEMPLATES.fixturePatrol },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan.movement.anchor',
      message: expect.stringContaining('Цикл'),
    });
  });
  it.each(['missing', 'fixtureCaravan', 'fixtureOpenSite', 'fixtureDecaySite'])(
    'rejects invalid patrol POI anchor %s',
    (poiId) => {
      expect(
        validateInitialData(
          withMovement({
            behavior: 'patrol',
            radius: 100,
            anchor: { type: 'poi', poiId },
          }),
        ),
      ).toContainEqual({
        path: 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan.movement.anchor',
        message: expect.any(String),
      });
    },
  );
  it('rejects a point outside the region', () => {
    const issues = validateInitialData(
      withMovement({
        behavior: 'patrol',
        radius: 100,
        anchor: { type: 'point', position: { x: -1, y: 800 } },
      }),
    );
    expect(
      issues.some((issue) =>
        issue.path.startsWith('INITIAL_POIS_BY_CELL.0-0.fixtureCaravan.movement.anchor'),
      ),
    ).toBe(true);
  });
  it('validates standing and wandering canonical fixtures', () => {
    expect(() => assertValidInitialData(createInitialDataBundle())).not.toThrow();
    expect(validateInitialData(withMovement({ behavior: 'stationary' }))).toEqual([]);
  });
  it.each([-1, 0, NaN, Infinity, -Infinity])('rejects invalid wandering speed %s', (speed) => {
    const bundle = withMovement({ behavior: 'wander' });
    expect(
      validateInitialData({
        ...bundle,
        groupArchetypes: {
          ...bundle.groupArchetypes,
          caravan: { ...bundle.groupArchetypes.caravan, baseWalkSpeed: speed },
        },
      }),
    ).toContainEqual({
      path:
        speed === 0
          ? 'POI_TEMPLATES.fixtureCaravan.movement'
          : 'GROUP_ARCHETYPE_PROFILES.caravan.baseWalkSpeed',
      message: expect.any(String),
    });
  });
  it('rejects an unknown ordinary behavior', () => {
    expect(
      validateInitialData(
        withMovement({ behavior: 'invalid' } as unknown as PoiMovementDefinition),
      ),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.movement.behavior',
      message: expect.any(String),
    });
  });
  it('rejects mobile templates placed in a room', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      poisByCell: {
        ...bundle.poisByCell,
        '0-0': bundle.poisByCell['0-0']?.map((poi) =>
          poi.id === 'fixtureCaravan'
            ? { ...poi, parentId: 'fixtureHub', regionPosition: undefined }
            : poi,
        ),
      },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan',
      message: expect.stringContaining('Мобильный POI'),
    });
  });
});
