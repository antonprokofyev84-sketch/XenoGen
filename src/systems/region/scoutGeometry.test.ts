import { afterEach, describe, expect, it, vi } from 'vitest';

import { PLAYER_REGION_SPEED } from '@/data/region.rules';
import { scoutProfile } from '@/systems/region/groupCharacteristics';
import {
  detectionRange,
  resolveScoutDiscovery,
  rollDetection,
} from '@/systems/region/playerScouting';
import { configureGameRng, randomInt } from '@/systems/rolls/rng';

afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});
describe('Shared detection geometry', () => {
  it.each([
    [0, 130, 130],
    [50, 180, 205],
    [340, 470, 640],
  ])(
    'derives both radii and handles their boundaries with strength %i',
    (strength, innerRadius, outerRadius) => {
      const profile = scoutProfile(strength);
      expect(profile).toEqual({ strength, innerRadius, outerRadius });
      const source = vi.spyOn(Math, 'random').mockReturnValue(0);
      configureGameRng({ mode: 'random' });
      expect(detectionRange(profile, 0)).toEqual({ min: strength, max: strength });
      expect(detectionRange(profile, profile.innerRadius)).toEqual({
        min: Math.floor(strength / 2),
        max: strength,
      });
      expect(detectionRange(profile, profile.innerRadius - 0.001).max).toBe(strength);
      expect(detectionRange(profile, profile.outerRadius)).toEqual({ min: 0, max: 0 });
      const before = source.mock.calls.length;
      expect(rollDetection(profile, profile.outerRadius + 0.001)).toBeUndefined();
      expect(source).toHaveBeenCalledTimes(before);
      expect(rollDetection(profile, profile.outerRadius)).toBe(0);
      expect(resolveScoutDiscovery('hidden', 0, 0)).toBe('revealed');
      if (strength > 0) {
        expect(detectionRange(profile, profile.innerRadius + 0.001).max).toBe(strength - 1);
        expect(detectionRange(profile, profile.outerRadius - 0.001)).toEqual({ min: 0, max: 0 });
      }
    },
  );
  it('uses one RNG draw including a fixed center result and the unknown band', () => {
    const source = vi.spyOn(Math, 'random').mockReturnValue(0.6);
    configureGameRng({ mode: 'random' });
    const profile = scoutProfile(50);
    expect(rollDetection(profile, 0)).toBe(50);
    expect(source).toHaveBeenCalledTimes(1);
    const roll = rollDetection(profile, profile.innerRadius);
    expect(roll).toBe(40);
    // Внутренний радиус находится в области проверки; rollDetection вернул результат.
    expect(resolveScoutDiscovery('hidden', roll!, 50)).toBe('unknown');
    expect(source).toHaveBeenCalledTimes(2);
  });
  it('compares both plateaus on identical passes, intervals and a series of 1000 seeds', () => {
    const profile = scoutProfile(50);
    for (const offset of [0, 160]) {
      const counts = { constant: 0, descendingMinimum: 0 };
      for (const plateau of ['constant', 'descendingMinimum'] as const) {
        for (let seed = 0; seed < 1000; seed++) {
          configureGameRng({ mode: 'seeded', seed });
          for (const minute of [5, 10, 15]) {
            const distance = Math.hypot(-300 + PLAYER_REGION_SPEED * minute, offset);
            if (distance > profile.outerRadius) continue;
            const roll =
              plateau === 'constant'
                ? randomInt(0, detectionRange(profile, distance).max)
                : rollDetection(profile, distance);
            if (roll !== undefined && roll >= 40) {
              counts[plateau]++;
              break;
            }
          }
        }
      }
      console.info(
        `Scout pass, offset=${offset}, difficulty=40, constant=${counts.constant}/1000, descendingMinimum=${counts.descendingMinimum}/1000`,
      );
      expect(counts.descendingMinimum).toBeGreaterThan(counts.constant);
    }
  });
});
