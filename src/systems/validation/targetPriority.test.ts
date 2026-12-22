import { describe, expect, it } from 'vitest';

import { createInitialDataBundle } from '@/data/initial/bundle';
import {
  assertValidInitialData,
  validateInitialData,
} from '@/systems/validation/validateInitialData';
import type { TargetPriorityWeights } from '@/types/groupReaction.types';
import { TARGET_PRIORITY_AXES } from '@/types/groupReaction.types';

describe('Target priority initial data', () => {
  it('validates multiplier axes independently of their sum, checking the resolved weights', () => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        factions: {
          ...bundle.factions,
          traders: {
            ...bundle.factions.traders,
            targetMotivation: { advantage: 0.25, prosperity: 0.25, hostility: 0.25 },
          },
        },
        groupArchetypes: {
          ...bundle.groupArchetypes,
          caravan: {
            ...bundle.groupArchetypes.caravan,
            priorityBias: {
              advantage: Number.MAX_VALUE / 2,
              prosperity: Number.MAX_VALUE / 2,
              hostility: Number.MAX_VALUE / 2,
            },
          },
        },
      }),
    ).toEqual([]);
  });
  it('accepts the current bundle with zero motivation axes', () => {
    expect(() => assertValidInitialData(createInitialDataBundle())).not.toThrow();
  });
  describe.each(TARGET_PRIORITY_AXES)('%s', (axis) => {
    it.each([-1, Infinity, NaN, undefined])('rejects invalid faction weights %s', (value) => {
      const bundle = createInitialDataBundle();
      const weights = {
        advantage: 1,
        prosperity: 1,
        hostility: 1,
        [axis]: value,
      } as TargetPriorityWeights;
      const issues = validateInitialData({
        ...bundle,
        factions: {
          ...bundle.factions,
          traders: { ...bundle.factions.traders, targetMotivation: weights },
        },
      });
      expect(issues).toContainEqual({
        path: `FACTION_DEFINITIONS.traders.targetMotivation.${axis}`,
        message: expect.any(String),
      });
    });
    it.each([0, -1, Infinity, NaN, undefined])(
      'rejects invalid archetype multiplier %s',
      (value) => {
        const bundle = createInitialDataBundle();
        const priorityBias = {
          advantage: 1,
          prosperity: 1,
          hostility: 1,
          [axis]: value,
        } as TargetPriorityWeights;
        expect(
          validateInitialData({
            ...bundle,
            groupArchetypes: {
              ...bundle.groupArchetypes,
              caravan: { ...bundle.groupArchetypes.caravan, priorityBias },
            },
          }),
        ).toContainEqual({
          path: `GROUP_ARCHETYPE_PROFILES.caravan.priorityBias.${axis}`,
          message: expect.any(String),
        });
      },
    );
  });
  it.each([
    undefined,
    { advantage: 0, prosperity: 0, hostility: 0 },
    { advantage: Number.MAX_VALUE, prosperity: Number.MAX_VALUE, hostility: 0 },
  ])('rejects missing or unusable faction weights %j', (targetMotivation) => {
    const bundle = createInitialDataBundle();
    expect(
      validateInitialData({
        ...bundle,
        factions: {
          ...bundle.factions,
          traders: {
            ...bundle.factions.traders,
            targetMotivation: targetMotivation as TargetPriorityWeights,
          },
        },
      }),
    ).toContainEqual({
      path: 'FACTION_DEFINITIONS.traders.targetMotivation',
      message: expect.any(String),
    });
  });
  it.each([Number.MIN_VALUE, Number.MAX_VALUE / 4])(
    'checks resolved products before normalization %s',
    (value) => {
      const bundle = createInitialDataBundle();
      const targetMotivation = { advantage: value, prosperity: value, hostility: value };
      const priorityBias =
        value === Number.MIN_VALUE
          ? targetMotivation
          : { advantage: 16, prosperity: 16, hostility: 16 };
      const issues = validateInitialData({
        ...bundle,
        factions: {
          ...bundle.factions,
          traders: { ...bundle.factions.traders, targetMotivation },
        },
        groupArchetypes: {
          ...bundle.groupArchetypes,
          caravan: { ...bundle.groupArchetypes.caravan, priorityBias },
        },
      });
      expect(issues).toContainEqual({
        path: 'INITIAL_POIS_BY_CELL.0-0.fixtureCaravan.priorityWeights',
        message: expect.any(String),
      });
    },
  );
});
