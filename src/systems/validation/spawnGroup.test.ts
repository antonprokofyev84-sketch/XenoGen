import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import type { ValidationIssue } from '@/systems/validation/validateInitialData';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import { validateEffects } from '@/systems/validation/validateInteractionRules';
import type { SpawnGroupEffect } from '@/types/gameEffect.types';
import type { GroupTemplateDefinition, PoiTemplateDefinition } from '@/types/poiContent.types';

const spawn: SpawnGroupEffect = {
  type: 'spawnGroup',
  templateId: 'pack',
  headcount: { min: 2, max: 5 },
};
const pack: GroupTemplateDefinition = {
  archetypeId: 'fixtureAggressive',
  population: {},
  details: { faction: 'raiders' },
  movement: { behavior: 'patrol', anchor: { type: 'source' }, radius: 200 },
};
const base = 'POI_TEMPLATES.fixtureHub';
const effect = base + '.onDayPass[0].effects[0]';

function scenario(group: GroupTemplateDefinition = pack, dispatch: SpawnGroupEffect = spawn) {
  const bundle = createInitialDataBundle();
  const fixtureHub: PoiTemplateDefinition = {
    ...bundle.poiTemplates.fixtureHub,
    population: { headcount: 10, maxGroups: 3 },
    onDayPass: [{ chance: 0.6, effects: [dispatch] }],
  };
  return {
    ...bundle,
    poiTemplates: { ...bundle.poiTemplates, fixtureHub, pack: group },
    frames: { ...bundle.frames, pack: {} },
  };
}

describe('Group dispatch authoring', () => {
  it('resolves source for an unplaced template whose starting size is chosen by its base', () => {
    expect(validateInitialData(scenario())).toEqual([]);
  });

  it('requires an exit for scripted departure but allows a temporary patrol without one', () => {
    const bundle = scenario({
      ...pack,
      details: { ...pack.details, lifetimeDaysLeft: 2 },
      actionIds: ['sendAway'],
    });
    // fixtureHub расположен на стартовой карте долины.
    const valley = bundle.regionMaps['0-0']!;
    const issues = validateInitialData({
      ...bundle,
      actions: {
        ...bundle.actions,
        sendAway: { label: 'Send away', result: { effects: [{ type: 'leaveRegion' }] } },
      },
      regionMaps: { ...bundle.regionMaps, '0-0': { ...valley, exits: [] } },
    });
    expect(issues).toEqual([
      { path: 'ACTION_DEFINITIONS.sendAway', message: expect.stringContaining('выход') },
    ]);
  });

  it('requires reaction rules for the faction of a pack dispatched only by its base', () => {
    const bundle = scenario();
    const raiders = { ...bundle.factions.raiders, groupReactionRules: undefined };
    expect(
      validateInitialData({ ...bundle, factions: { ...bundle.factions, raiders } }),
    ).toContainEqual({
      path: 'POI_TEMPLATES.pack',
      message: expect.stringContaining('groupReactionRules'),
    });
  });

  it.each([0, -1, 1.5, Infinity])(
    'rejects lifetime %s on a pack created only by spawnGroup',
    (lifetimeDaysLeft) => {
      const group = { ...pack, details: { ...pack.details, lifetimeDaysLeft } };
      expect(validateInitialData(scenario(group))).toContainEqual({
        path: 'POI_TEMPLATES.pack.details.lifetimeDaysLeft',
        message: expect.any(String),
      });
    },
  );

  it('reports an unknown spawn faction at its template exactly once', () => {
    const group = { ...pack, details: { faction: 'missing' } };
    const issues = validateInitialData(scenario(group));
    expect(issues.filter(({ path }) => path === 'POI_TEMPLATES.pack.details.faction')).toHaveLength(
      1,
    );
  });

  it('keeps the lifetime of a temporary group valid and checks the base placement separately', () => {
    const bundle = scenario({ ...pack, details: { ...pack.details, lifetimeDaysLeft: 2 } });
    expect(validateInitialData(bundle)).toEqual([]);
    bundle.poisByCell = {
      ...bundle.poisByCell,
      '0-0': bundle.poisByCell['0-0']?.map((poi) =>
        poi.id === 'fixtureHub'
          ? { ...poi, details: { ...poi.details, lifetimeDaysLeft: 0 } }
          : poi,
      ),
    };
    expect(validateInitialData(bundle)).toEqual([
      {
        path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHub.details.lifetimeDaysLeft',
        message: expect.any(String),
      },
    ]);
  });

  it.each([undefined, 0, -1, 0.5, Infinity])(
    'requires a positive group limit, got %s',
    (maxGroups) => {
      const bundle = scenario();
      bundle.poiTemplates.fixtureHub.population = { headcount: 10, maxGroups };
      expect(validateInitialData(bundle)).toContainEqual({
        path: base + '.population.maxGroups',
        message: expect.any(String),
      });
    },
  );

  it.each(['missing', 'fixtureHub'])(
    'rejects a missing or static group template %s',
    (templateId) => {
      expect(validateInitialData(scenario(pack, { ...spawn, templateId }))).toContainEqual({
        path: effect + '.templateId',
        message: expect.any(String),
      });
    },
  );

  it.each([
    [0, 1],
    [3, 2],
    [1.5, 5],
    [1, 2.5],
    [1, Infinity],
  ])('rejects size range %s..%s', (min, max) => {
    expect(
      validateInitialData(scenario(pack, { ...spawn, headcount: { min, max } })),
    ).toContainEqual({
      path: effect + '.headcount',
      message: expect.any(String),
    });
  });

  it('checks the largest possible group against its own threshold', () => {
    const group = { ...pack, population: { maxHeadcount: 4 } };
    expect(validateInitialData(scenario(group))).toContainEqual({
      path: effect + '.headcount.max',
      message: expect.any(String),
    });
  });

  it('requires a starting size and a resolved source for an initially placed instance', () => {
    const bundle = scenario();
    const placed = {
      id: 'placed',
      templateId: 'pack',
      parentId: '0-0',
      regionPosition: { x: 50, y: 50 },
      details: {},
    };
    bundle.poisByCell = {
      ...bundle.poisByCell,
      '0-0': [...(bundle.poisByCell['0-0'] ?? []), placed],
    };
    const paths = validateInitialData(bundle).map((issue) => issue.path);
    expect(paths).toContain('POI_TEMPLATES.pack.population.headcount');
    expect(paths).toContain('INITIAL_POIS_BY_CELL.0-0.placed.movement.anchor');
  });

  it('requires a real region position at the sending base', () => {
    const bundle = scenario();
    bundle.poisByCell = {
      ...bundle.poisByCell,
      '0-0': bundle.poisByCell['0-0']?.map((poi) =>
        poi.id === 'fixtureHub' ? { ...poi, regionPosition: undefined } : poi,
      ),
    };
    expect(validateInitialData(bundle)).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureHub.spawnGroup.pack',
      message: expect.any(String),
    });
  });

  it('checks archetype, faction, reaction rules and relations for unplaced groups', () => {
    const group = { ...pack, archetypeId: 'missing', details: { faction: 'testEnemy' } };
    const issues = validateInitialData(scenario(group)).map((issue) => issue.path);
    expect(issues).toContain('POI_TEMPLATES.pack.archetypeId');
    expect(issues).toContain('POI_TEMPLATES.pack');
    expect(issues).toContain('FACTION_RELATIONS.testEnemy.raiders');
    expect(issues).toContain('FACTION_RELATIONS.raiders.testEnemy');
    expect(issues).toContain('FACTION_RELATIONS.testEnemy.testEnemy');
    expect(validateInitialData(scenario({ ...pack, details: {} }))).toContainEqual({
      path: 'POI_TEMPLATES.pack',
      message: expect.stringContaining('фракция'),
    });
  });

  it('only accepts a rule chance and a day context', () => {
    const dispatch = { ...spawn, chance: 0.6 };
    expect(validateInitialData(scenario(pack, dispatch))).toContainEqual({
      path: effect + '.chance',
      message: expect.any(String),
    });
    for (const context of ['contextual', 'questTimer'] as const) {
      const issues: ValidationIssue[] = [];
      // @ts-expect-error На вход валидатора передан эффект вне допустимого контекста.
      validateEffects([spawn], 'effects', scenario(), issues, context);
      expect(issues).toContainEqual({
        path: 'effects[0]',
        message: expect.stringContaining('onDayPass'),
      });
    }
  });
});
