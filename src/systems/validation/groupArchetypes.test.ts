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
  it.each(['perception', 'scouting', 'stealth', 'maxStamina'] as const)(
    'checks the full %s range',
    (stat) => {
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
    },
  );
  it('allows zero perception, scouting and stealth independently of the automatic detection flag', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        groupArchetypes: {
          ...bundle.groupArchetypes,
          caravan: {
            ...bundle.groupArchetypes.caravan,
            perception: { min: 0, max: 0 },
            scouting: { min: 0, max: 0 },
            stealth: { min: 0, max: 0 },
          },
        },
      }),
    ).toEqual([]);
  });
  it('requires positive walking speed even for a stationary group', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        groupArchetypes: {
          ...bundle.groupArchetypes,
          fixtureStealth: { ...bundle.groupArchetypes.fixtureStealth, baseWalkSpeed: 0 },
        },
      }),
    ).toContainEqual({
      path: 'GROUP_ARCHETYPE_PROFILES.fixtureStealth.baseWalkSpeed',
      message: expect.stringContaining('положительной'),
    });
  });
});
