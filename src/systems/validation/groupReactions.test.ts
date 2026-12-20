import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import {
  assertValidInitialData,
  validateInitialData,
} from '@/systems/validation/validateInitialData';
import type { ReactionProfileDefinition } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';

const profile = (): ReactionProfileDefinition => ({
  powerLogPoints: [-1, 0, 1],
  rows: [
    {
      reputation: -100,
      chances: [
        { aggression: 10, flee: 20 },
        { aggression: 30, flee: 20 },
        { aggression: 50, flee: 20 },
      ],
    },
    {
      reputation: 100,
      chances: [
        { aggression: 0, flee: 0 },
        { aggression: 10, flee: 0 },
        { aggression: 20, flee: 0 },
      ],
    },
  ],
});
function profileIssues(value: ReactionProfileDefinition) {
  const bundle = createInitialDataBundle();
  return validateInitialData({
    ...bundle,
    reactionProfiles: { ...bundle.reactionProfiles, test: value },
  }).filter((issue) => issue.path.startsWith('REACTION_PROFILES.test'));
}

describe('Reaction initial data', () => {
  it.each([-1, 100.1, NaN, Infinity, -Infinity])(
    'rejects assistance %s in both sources',
    (assistance) => {
      const bundle = createInitialDataBundle();
      const issues = validateInitialData({
        ...bundle,
        factions: { ...bundle.factions, raiders: { ...bundle.factions.raiders, assistance } },
        poiTemplates: {
          ...bundle.poiTemplates,
          fixturePatrol: { ...bundle.poiTemplates.fixturePatrol, assistance },
        },
      });
      expect(issues.map(({ path }) => path)).toEqual(
        expect.arrayContaining([
          'FACTION_DEFINITIONS.raiders.assistance',
          'POI_TEMPLATES.fixturePatrol.assistance',
        ]),
      );
    },
  );
  it.each([0, 37.5, 100])(
    'accepts assistance %s on a mobile template and a faction',
    (assistance) => {
      const bundle = createInitialDataBundle();
      assertValidInitialData({
        ...bundle,
        factions: { ...bundle.factions, raiders: { ...bundle.factions.raiders, assistance } },
        poiTemplates: {
          ...bundle.poiTemplates,
          fixturePatrol: { ...bundle.poiTemplates.fixturePatrol, assistance },
        },
      });
    },
  );
  it('rejects assistance on static places', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      poiTemplates: {
        ...bundle.poiTemplates,
        fixtureHub: { ...bundle.poiTemplates.fixtureHub, assistance: 75 },
      },
    });
    expect(issues).toContainEqual({
      path: 'POI_TEMPLATES.fixtureHub.assistance',
      message: expect.stringContaining('мобильной'),
    });
  });
  it.each([undefined, 0, -1, NaN, Infinity, -Infinity])(
    'requires positive integer mobile headcount (%s)',
    (headcount) => {
      const bundle = createInitialDataBundle();
      expect(
        validateInitialData({
          ...bundle,
          poiTemplates: {
            ...bundle.poiTemplates,
            // @ts-expect-error Проверяем невалидные внешние данные.
            fixtureCaravan: { ...bundle.poiTemplates.fixtureCaravan, headcount },
          },
        }),
      ).toContainEqual({
        path: 'POI_TEMPLATES.fixtureCaravan.headcount',
        message: expect.any(String),
      });
    },
  );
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
  it('requires every directed pair of placed mobile factions, including the same faction', () => {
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
        fixtureHub: { ...bundle.poiTemplates.fixtureHub, headcount: 1 },
      },
    });
    for (const path of [
      'FACTION_RELATIONS.missing',
      'FACTION_RELATIONS.raiders.missing',
      'POI_TEMPLATES.fixtureHub.archetypeId',
    ])
      expect(issues).toContainEqual({ path, message: expect.any(String) });
  });
  it('validates canonical references, profiles and faction definitions', () => {
    expect(() => assertValidInitialData(createInitialDataBundle())).not.toThrow();
    expect(profileIssues(profile())).toEqual([]);
  });
  it.each([
    { points: [] },
    { points: [0, 0] },
    { points: [1, 0] },
    { points: [NaN] },
    { points: [Infinity] },
  ])('rejects invalid power axis $points', ({ points }) => {
    expect(
      profileIssues({ ...profile(), powerLogPoints: points }).some((issue) =>
        issue.path.includes('powerLogPoints'),
      ),
    ).toBe(true);
  });
  it.each([
    { points: [] },
    { points: [0, 0] },
    { points: [1, 0] },
    { points: [-101] },
    { points: [101] },
    { points: [NaN] },
    { points: [Infinity] },
  ])('rejects invalid reputation axis $points', ({ points }) => {
    const base = profile();
    const issues = profileIssues({
      ...base,
      rows: points.map((reputation) => ({ reputation, chances: base.rows[0].chances })),
    });
    expect(
      issues.some((issue) => issue.path.endsWith('.rows') || issue.path.endsWith('.reputation')),
    ).toBe(true);
  });
  it('rejects rows with a different number of power cells', () => {
    const base = profile();
    expect(
      profileIssues({
        ...base,
        rows: [{ ...base.rows[0], chances: base.rows[0].chances.slice(1) }],
      }),
    ).toContainEqual({
      path: 'REACTION_PROFILES.test.rows.0.chances',
      message: expect.any(String),
    });
  });
  it.each(['aggression', 'flee'] as const)('rejects invalid %s values', (key) => {
    for (const value of [-1, 101, NaN, Infinity, -Infinity]) {
      expect(
        profileIssues({
          powerLogPoints: [0],
          rows: [{ reputation: 0, chances: [{ aggression: 0, flee: 0, [key]: value }] }],
        }),
      ).toContainEqual({
        path: `REACTION_PROFILES.test.rows.0.chances.0.${key}`,
        message: expect.any(String),
      });
    }
  });
  it('rejects a sum above 100 and permits exact 100 and zero chances', () => {
    const withChance = (aggression: number, flee: number) => ({
      powerLogPoints: [0],
      rows: [{ reputation: 0, chances: [{ aggression, flee }] }],
    });
    expect(profileIssues(withChance(60, 41))).toContainEqual({
      path: 'REACTION_PROFILES.test.rows.0.chances.0',
      message: expect.stringContaining('Сумма'),
    });
    expect(profileIssues(withChance(60, 40))).toEqual([]);
    expect(profileIssues(withChance(0, 0))).toEqual([]);
  });
  it('reports unknown faction and group profile references', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      factions: {
        ...bundle.factions,
        raiders: { ...bundle.factions.raiders, reactionProfileId: 'missing' },
      },
      poiTemplates: {
        ...bundle.poiTemplates,
        fixtureCaravan: { ...bundle.poiTemplates.fixtureCaravan, reactionProfileId: 'missing' },
      },
    });
    expect(issues).toContainEqual({
      path: 'FACTION_DEFINITIONS.raiders.reactionProfileId',
      message: expect.any(String),
    });
    expect(issues).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.reactionProfileId',
      message: expect.any(String),
    });
  });
  it('requires a profile resolved for the actual placement faction', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      poisByCell: {
        ...bundle.poisByCell,
        '0-0': bundle.poisByCell['0-0']?.map((poi) =>
          poi.id === 'fixturePatrol'
            ? { ...poi, details: { ...poi.details, faction: 'scavengers' } }
            : poi,
        ),
      },
    });
    expect(issues).toContainEqual({
      path: 'INITIAL_POIS_BY_CELL.0-0.fixturePatrol',
      message: expect.stringContaining('профиль'),
    });
  });
  it('permits a group override without a faction profile', () => {
    const bundle = createInitialDataBundle();
    const issues = validateInitialData({
      ...bundle,
      factions: {
        ...bundle.factions,
        independents: { ...bundle.factions.independents, reactionProfileId: undefined },
      },
      poiTemplates: {
        ...bundle.poiTemplates,
        fixtureStealthGroup: {
          ...bundle.poiTemplates.fixtureStealthGroup,
          reactionProfileId: 'peaceful',
        },
      },
    });
    expect(issues).toEqual([]);
  });
  it.each([-0.01, 1.01, NaN, Infinity])(
    'rejects invalid nightly reinforcement chance %s',
    (nightlyReinforcementChance) => {
      const bundle = createInitialDataBundle();
      expect(
        validateInitialData({
          ...bundle,
          factions: {
            ...bundle.factions,
            raiders: { ...bundle.factions.raiders, nightlyReinforcementChance },
          },
        }),
      ).toContainEqual({
        path: 'FACTION_DEFINITIONS.raiders.nightlyReinforcementChance',
        message: expect.any(String),
      });
    },
  );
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
  it.each(['scouting', 'stealth', 'maxStamina'] as const)('validates archetype %s', (key) => {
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
  });
  it('rejects detection on a static template', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: {
          ...bundle.poiTemplates,
          // @ts-expect-error Проверяем невалидные внешние данные.
          fixturePatrol: { ...bundle.poiTemplates.fixturePatrol, movement: undefined },
        },
      }),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixturePatrol.detection',
      message: expect.any(String),
    });
  });
});
