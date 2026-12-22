import { describe, expect, it } from 'vitest';

import { GROUP_ARCHETYPE_PROFILES } from '@/data/initial/groupArchetypes';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import {
  groupPower,
  groupWalkSpeed,
  resolveGroupCharacteristics,
} from '@/systems/region/groupCharacteristics';
import { resolveReactionChance } from '@/systems/region/groupReaction';
import type { ResolvedRegionLevels } from '@/types/region.types';

const regionLevels = (threat: number, techLevel: number): ResolvedRegionLevels => ({
  threat,
  techLevel,
  prosperity: 3,
  contamination: 0,
});
describe('Group characteristics', () => {
  it('keeps mathematically equal powers equal across different headcounts', () => {
    const power = (headcount: number, threat: number, tech: number) =>
      groupPower({
        headcount,
        ...resolveGroupCharacteristics('caravan', regionLevels(threat, tech)),
      });
    expect(power(3, 0, 5)).toBe(power(3, 1, 4));
    for (let sum = 0; sum <= 9; sum++) expect(power(12, 0, sum)).toBe(power(3, 9, sum));
  });
  it.each([
    [0, 0, 1],
    [9, 0, 4],
    [0, 9, 4],
    [9, 9, 16],
  ])('computes power for threat=%i, tech=%i', (threat, tech, perFighter) => {
    const stats = resolveGroupCharacteristics('caravan', regionLevels(threat, tech));
    expect(stats.fighterPower).toBe(perFighter);
    for (const headcount of [1, 3, 10])
      expect(groupPower({ ...stats, headcount })).toBe(headcount * perFighter);
  });
  it('applies the speed floor to the current headcount and keeps immobile groups stationary', () => {
    const group = { baseWalkSpeed: 24, headcount: 50 };
    expect(groupWalkSpeed(group)).toBe(5);
    group.headcount = 3;
    expect(groupWalkSpeed(group)).toBe(23);
    group.headcount = 1;
    expect(groupWalkSpeed(group)).toBe(24);
    expect(groupWalkSpeed({ baseWalkSpeed: 0, headcount: 3 })).toBe(0);
  });
  it.each(Object.keys(GROUP_ARCHETYPE_PROFILES))(
    'interpolates each range independently for archetype %s',
    (archetypeId) => {
      const profile = GROUP_ARCHETYPE_PROFILES[archetypeId];
      for (const [threat, tech, t] of [
        [0, 0, 0],
        [9, 0, 0.5],
        [0, 9, 0.5],
        [9, 9, 1],
      ]) {
        const stats = resolveGroupCharacteristics(archetypeId, regionLevels(threat, tech));
        for (const name of ['scouting', 'stealth', 'maxStamina'] as const) {
          const range = profile[name];
          const expected = range.min + (range.max - range.min) * t;
          expect(stats[name]).toBe(name === 'maxStamina' ? expected : Math.round(expected));
        }
        expect(stats.baseWalkSpeed).toBe(profile.walkSpeed);
      }
    },
  );
  it('saturates the existing raider reaction profile at the new power extremes', () => {
    expect(resolveReactionChance(REACTION_PROFILES.raiders, -100, 16, 1)).toEqual({
      aggression: 100,
      flee: 0,
    });
    expect(resolveReactionChance(REACTION_PROFILES.raiders, -100, 1, 16)).toEqual({
      aggression: 20,
      flee: 50,
    });
  });
});
