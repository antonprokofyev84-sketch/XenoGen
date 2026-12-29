import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import {
  assertValidInitialData,
  validateInitialData,
} from '@/systems/validation/validateInitialData';
import type { ReactionWindows } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';

function withPopulatedHub(maxHeadcount: number, nightlyRecovery?: number, minGarrison?: number) {
  const bundle = createInitialDataBundle();
  const fixtureHub = {
    ...bundle.poiTemplates.fixtureHub,
    population: { headcount: 3, maxHeadcount, nightlyRecovery, minGarrison },
  };
  return { ...bundle, poiTemplates: { ...bundle.poiTemplates, fixtureHub } };
}

function withGroupBase(id: string, shelterId: string) {
  const bundle = withPopulatedHub(5, 0, 0);
  return {
    ...bundle,
    poisByCell: {
      ...bundle.poisByCell,
      '0-0': bundle.poisByCell['0-0']?.map((poi) => (poi.id === id ? { ...poi, shelterId } : poi)),
    },
  };
}

describe('Faction rules for group reactions', () => {
  function withReactionRules(groupReactionRules: ReactionWindows) {
    const bundle = createInitialDataBundle();
    return {
      ...bundle,
      factions: { ...bundle.factions, raiders: { ...bundle.factions.raiders, groupReactionRules } },
    };
  }

  it('accepts disabled actions, overlapping plateaus, a point, zero slope and fractional values', () => {
    assertValidInitialData(withReactionRules({}));
    assertValidInitialData(
      withReactionRules({
        attack: { max: 100, from: 0, to: 100, slope: 0 },
        avoid: { max: 90.5, from: 0, to: 50, slope: 1.5 },
        help: { max: 0, from: 50, to: 50, minDelta: 100 },
      }),
    );
  });

  it.each([
    { groupReactionRules: null, path: 'groupReactionRules' },
    { groupReactionRules: [], path: 'groupReactionRules' },
    { groupReactionRules: { help: 'always' }, path: 'groupReactionRules.help' },
    { groupReactionRules: { avoid: { to: 0 } }, path: 'groupReactionRules.avoid.max' },
  ])('reports malformed reaction data at $path', ({ groupReactionRules, path }) => {
    const bundle = withReactionRules({});
    Object.assign(bundle.factions.raiders, { groupReactionRules });
    expect(validateInitialData(bundle)).toContainEqual({
      path: `FACTION_DEFINITIONS.raiders.${path}`,
      message: expect.any(String),
    });
  });

  it.each([-0.01, 100.01, NaN, Infinity, -Infinity])('rejects invalid percentage %s', (value) => {
    const issues = validateInitialData(
      withReactionRules({
        attack: { max: value, from: value },
        avoid: { max: 80, to: value },
        help: { max: 10, minDelta: value },
      }),
    );
    const paths = issues.map(({ path }) => path);
    for (const field of ['attack.max', 'attack.from', 'avoid.to', 'help.minDelta'])
      expect(paths).toContain(`FACTION_DEFINITIONS.raiders.groupReactionRules.${field}`);
  });

  it.each([-1, NaN, Infinity, -Infinity])('rejects invalid slope %s', (slope) => {
    expect(validateInitialData(withReactionRules({ help: { max: 80, slope } }))).toContainEqual({
      path: 'FACTION_DEFINITIONS.raiders.groupReactionRules.help.slope',
      message: expect.any(String),
    });
  });

  it('checks both boundaries of each window and reserves minDelta for help', () => {
    const window = { max: 40, from: 40, to: 0, minDelta: 0 };
    const issues = validateInitialData(
      withReactionRules({ attack: window, avoid: window, help: window }),
    );
    expect(issues.map(({ path }) => path)).toEqual([
      'FACTION_DEFINITIONS.raiders.groupReactionRules.attack.to',
      'FACTION_DEFINITIONS.raiders.groupReactionRules.attack.minDelta',
      'FACTION_DEFINITIONS.raiders.groupReactionRules.avoid.to',
      'FACTION_DEFINITIONS.raiders.groupReactionRules.avoid.minDelta',
      'FACTION_DEFINITIONS.raiders.groupReactionRules.help.to',
    ]);
  });
});

describe('Reaction initial data', () => {
  it.each([undefined, 0, -1, 1.5, NaN, Infinity, -Infinity])(
    'requires positive integer mobile headcount (%s)',
    (headcount) => {
      const bundle = createInitialDataBundle();
      const fixtureCaravan = { ...bundle.poiTemplates.fixtureCaravan, population: { headcount } };
      expect(
        validateInitialData({
          ...bundle,
          // @ts-expect-error Проверяем невалидные внешние данные.
          poiTemplates: { ...bundle.poiTemplates, fixtureCaravan },
        }),
      ).toContainEqual({
        path: 'POI_TEMPLATES.fixtureCaravan.population.headcount',
        message: expect.any(String),
      });
    },
  );
  it('requires population on mobile templates', () => {
    const bundle = createInitialDataBundle();
    const fixtureCaravan = { ...bundle.poiTemplates.fixtureCaravan, population: undefined };
    const issues = validateInitialData({
      ...bundle,
      // @ts-expect-error Проверяем внешние данные без обязательного блока.
      poiTemplates: { ...bundle.poiTemplates, fixtureCaravan },
    });
    expect(issues).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.population',
      message: expect.any(String),
    });
  });
  it.each([0, -1, 2, 3.5, NaN, Infinity])(
    'rejects invalid population threshold %s on a static POI',
    (maxHeadcount) => {
      expect(validateInitialData(withPopulatedHub(maxHeadcount))).toContainEqual({
        path: 'POI_TEMPLATES.fixtureHub.population.maxHeadcount',
        message: expect.any(String),
      });
    },
  );
  it.each([3, 5])('accepts a populated static site with a threshold of %s', (maxHeadcount) => {
    assertValidInitialData(withPopulatedHub(maxHeadcount));
  });
  it.each([-1, 0.5, NaN, Infinity])('rejects invalid recovery and garrison %s', (value) => {
    const issues = validateInitialData(withPopulatedHub(5, value, value));
    for (const field of ['nightlyRecovery', 'minGarrison'])
      expect(issues).toContainEqual({
        path: `POI_TEMPLATES.fixtureHub.population.${field}`,
        message: expect.any(String),
      });
  });
  it('accepts a placed group with a populated base and zero recovery and reserve', () => {
    assertValidInitialData(withGroupBase('fixturePatrol', 'fixtureHub'));
  });
  it.each([
    ['fixtureHub', 'fixtureHub'],
    ['fixturePatrol', 'unknown'],
    ['fixturePatrol', 'fixtureAggressiveGroup'],
    ['fixturePatrol', 'fixtureRegionCache'],
    ['fixturePatrol', 'fixtureOpenSite'],
  ])('rejects invalid base link from %s to %s', (id, shelterId) => {
    expect(validateInitialData(withGroupBase(id, shelterId))).toContainEqual({
      path: `INITIAL_POIS_BY_CELL.0-0.${id}.shelterId`,
      message: expect.any(String),
    });
  });
  it('requires a faction even for mobile targets without their own detection', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: {
          ...bundle.poiTemplates,
          fixtureStealthGroup: {
            ...bundle.poiTemplates.fixtureStealthGroup,
            details: { discoveryDifficulty: 100 },
          },
        },
      }),
    ).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureStealthGroup',
      message: expect.stringContaining('фракция'),
    });
  });
  it('reserves the player actor ID independently of faction IDs', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        poisByCell: {
          ...bundle.poisByCell,
          '0-0': bundle.poisByCell['0-0']?.map((poi) =>
            poi.id === 'fixtureStealthGroup' ? { ...poi, id: PLAYER_REGION_ACTOR_ID } : poi,
          ),
        },
      }),
    ).toContainEqual({
      path: `INITIAL_POIS_BY_CELL.0-0.${PLAYER_REGION_ACTOR_ID}`,
      message: expect.stringContaining('зарезервирован'),
    });
  });
  it('requires relations in both directions for group factions, including self-relations', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      factionRelations: {
        ...bundle.factionRelations,
        raiders: { scavengers: -60 },
      },
    });
    for (const target of ['raiders', 'independents'])
      expect(issues).toContainEqual({
        path: `FACTION_RELATIONS.raiders.${target}`,
        message: expect.stringContaining('обязательно'),
      });
    expect(issues.some((issue) => issue.path === 'FACTION_RELATIONS.raiders.scavengers')).toBe(
      false,
    );
  });
  it.each([-101, 101, NaN, Infinity, -Infinity])(
    'rejects invalid faction relation %s',
    (relation) => {
      const bundle = createInitialDataBundle();
      expect(
        validateInitialData({
          ...bundle,
          factionRelations: {
            ...bundle.factionRelations,
            raiders: { ...bundle.factionRelations.raiders, independents: relation },
          },
        }),
      ).toContainEqual({
        path: 'FACTION_RELATIONS.raiders.independents',
        message: expect.any(String),
      });
    },
  );
  it('checks both relation faction references and rejects group characteristics on static templates', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      factionRelations: {
        ...bundle.factionRelations,
        missing: { raiders: 0 },
        raiders: {
          ...bundle.factionRelations.raiders,
          missing: 0,
        },
      },
      poiTemplates: {
        ...bundle.poiTemplates,
        // @ts-expect-error Проверяем невалидные внешние данные.
        fixtureHub: { ...bundle.poiTemplates.fixtureHub, archetypeId: 'caravan' },
      },
    });
    for (const path of [
      'FACTION_RELATIONS.missing',
      'FACTION_RELATIONS.raiders.missing',
      'POI_TEMPLATES.fixtureHub.archetypeId',
    ])
      expect(issues).toContainEqual({ path, message: expect.any(String) });
  });
  it('validates canonical references, reaction rules and faction definitions', () => {
    expect(() => assertValidInitialData(createInitialDataBundle())).not.toThrow();
  });
  it.each([
    { faction: 'testNeutral', message: 'groupReactionRules' },
    { faction: 'mercenarys', message: 'нанимателя' },
    { faction: 'mercenaryGuards', message: 'нанимателя' },
  ])('checks the resolved patrol faction $faction', ({ faction, message }) => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      poisByCell: {
        ...bundle.poisByCell,
        '0-0': bundle.poisByCell['0-0']?.map((poi) =>
          poi.id === 'fixturePatrol' ? { ...poi, details: { ...poi.details, faction } } : poi,
        ),
      },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixturePatrol',
      message: expect.stringContaining(message),
    });
  });
  it('requires reaction rules even when the group has no automatic detection', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      factions: {
        ...bundle.factions,
        independents: { ...bundle.factions.independents, groupReactionRules: undefined },
      },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixtureStealthGroup',
      message: expect.stringContaining('groupReactionRules'),
    });
  });
  it.each([-101, 101, NaN, Infinity])(
    'rejects invalid initial reputation %s',
    (initialReputation) => {
      const bundle = createInitialDataBundle();
      expect(
        validateInitialData({
          ...bundle,
          factions: {
            ...bundle.factions,
            raiders: { ...bundle.factions.raiders, initialReputation },
          },
        }),
      ).toContainEqual({
        path: 'FACTION_DEFINITIONS.raiders.initialReputation',
        message: expect.any(String),
      });
    },
  );
  it.each(['perception', 'scouting', 'stealth', 'maxStamina'] as const)(
    'validates archetype %s',
    (key) => {
      const bundle = createInitialDataBundle();
      for (const value of [-1, NaN, Infinity]) {
        expect(
          validateInitialData({
            ...bundle,
            groupArchetypes: {
              ...bundle.groupArchetypes,
              patrol: { ...bundle.groupArchetypes.patrol, [key]: { min: value, max: 100 } },
            },
          }),
        ).toContainEqual({
          path: `GROUP_ARCHETYPE_PROFILES.patrol.${key}`,
          message: expect.any(String),
        });
      }
    },
  );
  it('rejects autoDetect on a static template', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: {
          ...bundle.poiTemplates,
          // @ts-expect-error Статичное место не ведёт автоматическую разведку.
          fixtureHub: { ...bundle.poiTemplates.fixtureHub, autoDetect: true },
        },
      }),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixtureHub.autoDetect',
      message: expect.any(String),
    });
  });
});
