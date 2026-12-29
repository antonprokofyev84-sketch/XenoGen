import { afterEach, describe, expect, it, vi } from 'vitest';

import { PLAYER_REGION_SPEED } from '@/data/region.rules';
import { resolveScoutDiscovery } from '@/systems/region/playerScouting';
import { detectionRange, rollDetection, scoutRadii } from '@/systems/region/scouting';
import { configureGameRng, randomInt } from '@/systems/rolls/rng';

afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});
describe('Shared detection geometry', () => {
  it.each([
    [30, 160, 175],
    [50, 180, 205],
    [100, 230, 280],
    [140, 270, 340],
  ])(
    'derives both radii from perception %i independently of scouting',
    (perception, innerRadius, outerRadius) => {
      const profile = { perception, scouting: 41 };
      expect(scoutRadii(perception)).toEqual({ innerRadius, outerRadius });
      expect(detectionRange(profile, 0)).toEqual({ min: 41, max: 41 });
      expect(detectionRange(profile, innerRadius - 0.001)?.max).toBe(41);
      expect(detectionRange(profile, innerRadius)).toEqual({ min: 20, max: 41 });
      expect(detectionRange(profile, innerRadius + 0.001)?.max).toBe(40);
      expect(detectionRange(profile, outerRadius - 0.001)).toEqual({ min: 0, max: 0 });
      expect(detectionRange(profile, outerRadius)).toEqual({ min: 0, max: 0 });

      const source = vi.spyOn(Math, 'random').mockReturnValue(0);
      configureGameRng({ mode: 'random' });
      expect(rollDetection(profile, outerRadius + 0.001)).toBeUndefined();
      expect(source).not.toHaveBeenCalled();
      expect(rollDetection(profile, outerRadius)).toBe(0);
      expect(source).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the inner boundary when zero perception leaves no fading ring', () => {
    const profile = { perception: 0, scouting: 70 };
    expect(scoutRadii(0)).toEqual({ innerRadius: 130, outerRadius: 130 });
    expect(detectionRange(profile, 130)).toEqual({ min: 35, max: 70 });
    expect(rollDetection(profile, 130.001)).toBeUndefined();
  });

  it('changes the detection roll at the same distance without extending reach', () => {
    for (const [scouting, min, max] of [
      [0, 0, 0],
      [30, 9, 18],
      [50, 15, 30],
      [70, 21, 42],
    ]) {
      const profile = { perception: 50, scouting };
      expect(detectionRange(profile, 190)).toEqual({ min, max });
      expect(detectionRange(profile, 206)).toBeUndefined();
    }
  });

  it('uses one RNG draw including a fixed center result and the unknown band', () => {
    const source = vi.spyOn(Math, 'random').mockReturnValue(0.6);
    configureGameRng({ mode: 'random' });
    const profile = { perception: 50, scouting: 50 };
    expect(rollDetection(profile, 0)).toBe(50);
    expect(source).toHaveBeenCalledTimes(1);
    const roll = rollDetection(profile, 180);
    expect(roll).toBe(40);
    // Внутренний радиус находится в области проверки; rollDetection вернул результат.
    expect(resolveScoutDiscovery('hidden', roll!, 50)).toBe('unknown');
    expect(source).toHaveBeenCalledTimes(2);
  });
  it('compares both plateaus on identical passes, intervals and a series of 1000 seeds', () => {
    const profile = { perception: 50, scouting: 50 };
    for (const offset of [0, 160]) {
      const counts = { constant: 0, descendingMinimum: 0 };
      for (const plateau of ['constant', 'descendingMinimum'] as const) {
        for (let seed = 0; seed < 1000; seed++) {
          configureGameRng({ mode: 'seeded', seed });
          for (const minute of [5, 10, 15]) {
            const distance = Math.hypot(-300 + PLAYER_REGION_SPEED * minute, offset);
            const range = detectionRange(profile, distance);
            if (!range) continue;
            const roll =
              plateau === 'constant' ? randomInt(0, range.max) : rollDetection(profile, distance);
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
