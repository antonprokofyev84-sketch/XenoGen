import { afterEach, describe, expect, it } from 'vitest';

import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import {
  resolveReactionChance,
  rollGroupReaction,
  selectGroupReaction,
} from '@/systems/region/groupReaction';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { ReactionProfileDefinition } from '@/types/groupReaction.types';

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Reaction profiles', () => {
  it.each([
    [-100, 25, 70, 95],
    [-50, 5, 25, 50],
    [-10, 0, 0, 0],
    [100, 0, 0, 0],
  ])('uses the mercenary profile at reputation %i', (relation, weak, even, strong) => {
    for (const [index, aggression] of [weak, even, strong].entries()) {
      const power = 2 ** (index - 1);
      expect(resolveReactionChance(REACTION_PROFILES.mercenaries, relation, power, 1)).toEqual({
        aggression,
        flee: 0,
      });
    }
  });

  it('resolves every exact node without changing its probabilities', () => {
    const profile = REACTION_PROFILES.raiders;
    for (const row of profile.rows)
      for (const [index, powerLog] of profile.powerLogPoints.entries()) {
        expect(resolveReactionChance(profile, row.reputation, 2 ** powerLog, 1)).toEqual(
          row.chances[index],
        );
      }
  });
  it.each([
    [0, 0.5, 40, 2.5],
    [-50, 0, 55, 5],
    [-50, -0.5, 33.75, 26.25],
  ])('interpolates reputation %s and powerLog %s', (reputation, powerLog, aggression, flee) => {
    const chance = resolveReactionChance(REACTION_PROFILES.raiders, reputation, 2 ** powerLog, 1);
    expect(chance.aggression).toBeCloseTo(aggression);
    expect(chance.flee).toBeCloseTo(flee);
  });
  it('supports uneven axes and conserves the neutral remainder throughout the matrix', () => {
    const powerLogPoints = [-2, 0, 3];
    const profile: ReactionProfileDefinition = {
      powerLogPoints,
      rows: [-100, -20, 100].map((reputation) => ({
        reputation,
        chances: powerLogPoints.map((powerLog) => ({
          aggression: 40 + reputation * 0.1 + powerLog * 4,
          flee: 10 - powerLog,
        })),
      })),
    };
    const chance = resolveReactionChance(profile, 40, 2 ** 1.5, 1);
    expect(chance).toEqual({ aggression: 50, flee: 8.5 });
    for (let reputation = -100; reputation <= 100; reputation += 10)
      for (let powerLog = -2; powerLog <= 3; powerLog += 0.25) {
        const current = resolveReactionChance(profile, reputation, 2 ** powerLog, 1);
        expect(current.aggression).toBeGreaterThanOrEqual(0);
        expect(current.flee).toBeGreaterThanOrEqual(0);
        expect(current.aggression + current.flee).toBeLessThanOrEqual(100);
      }
  });
  it.each([
    [-1000, 0.001, 20, 50],
    [1000, 1000, 15, 0],
  ])('clamps both axes to the edge plateau', (reputation, power, aggression, flee) => {
    expect(resolveReactionChance(REACTION_PROFILES.raiders, reputation, power, 1)).toEqual({
      aggression,
      flee,
    });
  });
  it('handles a single-row, single-column profile and the prototype power resolvers', () => {
    expect(resolveReactionChance(REACTION_PROFILES.peaceful, -90, 100, 0.1)).toEqual({
      aggression: 0,
      flee: 0,
    });
  });
  it.each([
    // Отношение, сила наблюдателя и цели, проценты атаки и бегства.
    [-100, 1, 4, 0, 60],
    [-50, 1, 2, 0, 60],
    [-100, 1, 1, 0, 0],
    [-50, 2, 1, 10, 0],
    [-100, 4, 1, 10, 0],
    [-35, 1, 2, 0, 30],
    [-35, 2, 1, 5, 0],
    [-20, 1, 2, 0, 0],
    [0, 2, 1, 0, 0],
    [100, 1, 2, 0, 0],
  ])('traders at relation %i and power %i vs %i', (relation, own, target, aggression, flee) => {
    expect(resolveReactionChance(REACTION_PROFILES.traders, relation, own, target)).toEqual({
      aggression,
      flee,
    });
  });
});

describe('Reaction selection', () => {
  it.each([
    [0, 'aggressive'],
    [29.999, 'aggressive'],
    [30, 'cowardly'],
    [34.999, 'cowardly'],
    [35, 'neutral'],
    [99.999, 'neutral'],
  ] as const)('maps roll %s to %s', (roll, reaction) => {
    expect(selectGroupReaction({ aggression: 30, flee: 5 }, roll)).toBe(reaction);
  });
  it('respects zero chances and a total of 100 without an impossible neutral interval', () => {
    expect(selectGroupReaction({ aggression: 0, flee: 0 }, 0)).toBe('neutral');
    expect(selectGroupReaction({ aggression: 0, flee: 100 }, 0)).toBe('cowardly');
    expect(selectGroupReaction({ aggression: 100, flee: 0 }, 99.999)).toBe('aggressive');
    expect(selectGroupReaction({ aggression: 50, flee: 50 }, 99.999)).toBe('cowardly');
  });
  it('uses exactly one shared RNG draw for the profile roll', () => {
    configureGameRng({ mode: 'seeded', seed: 33 });
    const reference = createSeededRng(33);
    const expected = selectGroupReaction({ aggression: 55, flee: 5 }, reference() * 100);
    expect(rollGroupReaction(REACTION_PROFILES.raiders, -50, 1, 1)).toBe(expected);
    expect(gameRng()).toBe(reference());
  });
});
