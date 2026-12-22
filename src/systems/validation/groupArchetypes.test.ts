import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { validateInitialData } from '@/systems/validation/validateInitialData';
import type { GroupStatRange } from '@/types/groupArchetype.types';

describe('Group archetype initial data', () => {
  it.each([undefined, 'missing'])('requires a valid archetype reference %s', (archetypeId) => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: {
          ...bundle.poiTemplates,
          // @ts-expect-error Проверяем невалидные внешние данные.
          fixtureCaravan: { ...FIXTURE_POI_TEMPLATES.fixtureCaravan, archetypeId },
        },
      }),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.archetypeId',
      message: expect.any(String),
    });
  });
  it('rejects fractional headcount', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        poiTemplates: {
          ...bundle.poiTemplates,
          fixtureCaravan: {
            ...FIXTURE_POI_TEMPLATES.fixtureCaravan,
            population: { headcount: 1.5 },
          },
        },
      }),
    ).toContainEqual({
      path: 'POI_TEMPLATES.fixtureCaravan.population.headcount',
      message: expect.any(String),
    });
  });
  it.each(['scouting', 'stealth', 'maxStamina'] as const)('checks the full %s range', (stat) => {
    const bundle = createInitialDataBundle();
    const invalid: GroupStatRange[] = [
      { min: 2, max: 1 },
      { min: 0, max: Infinity },
      { min: NaN, max: 1 },
      { min: -1, max: 1 },
    ];
    if (stat === 'maxStamina') invalid.push({ min: 0, max: 100 });
    for (const range of invalid) {
      expect(
        validateInitialData({
          ...bundle,
          groupArchetypes: {
            ...bundle.groupArchetypes,
            caravan: { ...bundle.groupArchetypes.caravan, [stat]: range },
          },
        }),
      ).toContainEqual({
        path: `GROUP_ARCHETYPE_PROFILES.caravan.${stat}`,
        message: expect.any(String),
      });
    }
  });
  it('allows zero scouting and stealth independently of the automatic detection flag', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        groupArchetypes: {
          ...bundle.groupArchetypes,
          caravan: {
            ...bundle.groupArchetypes.caravan,
            scouting: { min: 0, max: 0 },
            stealth: { min: 0, max: 0 },
          },
        },
      }),
    ).toEqual([]);
  });
  it.each(['wander', 'patrol'] as const)(
    'requires positive archetype speed for %s but permits a stationary actor',
    (behavior) => {
      const bundle = createInitialDataBundle();
      const groupArchetypes = {
        ...bundle.groupArchetypes,
        caravan: { ...bundle.groupArchetypes.caravan, walkSpeed: 0 },
      };
      const movement =
        behavior === 'patrol'
          ? { behavior, radius: 0, anchor: { type: 'poi' as const, poiId: 'fixtureHub' } }
          : { behavior };
      expect(
        validateInitialData({
          ...bundle,
          groupArchetypes,
          poiTemplates: {
            ...bundle.poiTemplates,
            fixtureCaravan: { ...FIXTURE_POI_TEMPLATES.fixtureCaravan, movement },
          },
        }),
      ).toContainEqual({
        path: 'POI_TEMPLATES.fixtureCaravan.movement',
        message: expect.any(String),
      });
      expect(
        validateInitialData({
          ...bundle,
          groupArchetypes,
          poiTemplates: {
            ...bundle.poiTemplates,
            fixtureCaravan: {
              ...FIXTURE_POI_TEMPLATES.fixtureCaravan,
              movement: { behavior: 'stationary' as const },
            },
          },
        }),
      ).toEqual([]);
    },
  );
});
