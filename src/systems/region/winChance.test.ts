import { afterEach, describe, expect, it } from 'vitest';

import { REGION_BATTLE_RULES } from '@/data/region.rules';
import { resolveGroupCharacteristics } from '@/systems/region/groupCharacteristics';
import { helpChance } from '@/systems/region/groupReaction';
import { winChance } from '@/systems/region/winChance';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';

const pack = (headcount: number, fighterPower = 1) => ({ headcount, fighterPower });
const extended = process.env.REGION_ACCEPTANCE === '1';
const limit = extended ? 125 : 15;
const {
  advantageChancePerSide: p,
  hitThreshold: { advantage, even, disadvantage },
} = REGION_BATTLE_RULES;
const accuracy = [
  [advantage, disadvantage, p],
  [even, even, 1 - 2 * p],
  [disadvantage, advantage, p],
] as const;

/** Биномиальные вероятности числа попаданий у 0..limit стрелков. */
function volleys(threshold: number, limit: number) {
  const p = threshold / REGION_BATTLE_RULES.dieSides;
  const rows = [[1]];
  for (let n = 1; n <= limit; n++) {
    const prev = rows[n - 1];
    rows.push(
      Array.from(
        { length: n + 1 },
        (_, hits) => (prev[hits] ?? 0) * (1 - p) + (prev[hits - 1] ?? 0) * p,
      ),
    );
  }
  return rows;
}

/** При равной силе бойца каждое попадание выводит одного противника. */
function exactWins(
  ourThreshold: number,
  enemyThreshold: number,
  limit: number,
  payoff: (survivors: number) => number = () => 100,
) {
  const ours = volleys(ourThreshold, limit);
  const enemy = volleys(enemyThreshold, limit);
  const win = Array.from({ length: limit + 1 }, () => new Float64Array(limit + 1));
  for (let a = 1; a <= limit; a++) {
    win[a][0] = payoff(a);
    for (let b = 1; b <= limit; b++) {
      let sum = 0;
      for (let x = 0; x <= a; x++) {
        for (let y = 0; y <= b; y++) {
          if (x + y === 0) continue;
          sum += ours[a][x] * enemy[b][y] * win[Math.max(0, a - y)][Math.max(0, b - x)];
        }
      }
      // При двух промахнувшихся сторонах вернёмся к той же паре.
      win[a][b] = sum / (1 - ours[a][0] * enemy[b][0]);
    }
  }
  return win;
}

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Nominal victory chance', () => {
  it('handles empty sides, including mutual destruction', () => {
    expect(winChance([], [])).toBe(0);
    expect(winChance([pack(0)], [pack(1)])).toBe(0);
    expect(winChance([pack(1)], [])).toBe(100);
    expect(2 * winChance([pack(1)], [pack(1)])).toBeLessThan(100);
  });

  it.each([
    [2, 4, 12.74],
    [30, 60, 2.77],
    [5, 5, 49.75],
    [5, 6, 36.2],
    [10, 10, 49.92],
    [10, 20, 6.24],
    [20, 20, 49.97],
  ])('estimates %i against %i', (a, b, expected) => {
    expect(winChance([pack(a)], [pack(b)])).toBeCloseTo(expected, 2);
  });

  it('accounts for the power of each shooter and the arrival of another group', () => {
    expect(winChance([pack(1, 4)], [pack(2, 3)])).toBeCloseTo(28.88, 2);
    const enemy = [pack(3, 4)];
    expect(winChance([pack(3, 3)], enemy)).toBeCloseTo(31.91, 2);
    expect(winChance([pack(3, 3), pack(3, 4)], enemy)).toBeCloseTo(84.3, 2);
    expect(winChance(enemy, [pack(3, 3), pack(3, 4)])).toBeCloseTo(15.36, 2);
  });

  it('ignores order and splitting of identical fighters and consumes no random draws', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const fractional = 4 ** (7 / 9);
    const enemy = [pack(6, 3)];
    const original = winChance([pack(2, 4), pack(3, fractional)], enemy);
    expect(winChance([pack(1, fractional), pack(2, fractional), pack(2, 4)], enemy)).toBeCloseTo(
      original,
      11,
    );
    expect(gameRng()).toBe(createSeededRng(812)());
  });

  it('matches exact simultaneous volleys with hidden accuracy', () => {
    const tables = accuracy.map(([a, b, weight]) => ({ win: exactWins(a, b, limit), weight }));
    const exact = Array.from({ length: limit + 1 }, () => new Float64Array(limit + 1));
    const nominal = Array.from({ length: limit + 1 }, () => new Float64Array(limit + 1));
    let maxError = 0;
    for (let a = 1; a <= limit; a++) {
      for (let b = 1; b <= limit; b++) {
        exact[a][b] = tables.reduce((sum, t) => sum + t.weight * t.win[a][b], 0);
        nominal[a][b] = winChance([pack(a)], [pack(b)]);
        maxError = Math.max(maxError, Math.abs(nominal[a][b] - exact[a][b]));
      }
    }
    expect(maxError).toBeLessThan(0.1);
    if (!extended) return;
    let comparisons = 0,
      crossed = 0,
      maxDeltaError = 0;
    for (let a = 1; a < limit; a++)
      for (let b = 1; b <= limit; b++)
        for (let n = a + 1; n <= limit; n++) {
          const delta = exact[n][b] - exact[a][b];
          const estimate = nominal[n][b] - nominal[a][b];
          comparisons++;
          const exactHelp = delta >= 25;
          const predictedHelp = estimate >= 25;
          if (exactHelp !== predictedHelp) crossed++;
          maxDeltaError = Math.max(maxDeltaError, Math.abs(delta - estimate));
        }
    console.info({ pairs: limit ** 2, maxError, comparisons, crossed, maxDeltaError });
    expect(comparisons).toBe(968750);
    expect(crossed).toBe(776);
    expect(maxDeltaError).toBeCloseTo(0.163, 3);
  }, 30000);

  it('keeps the forecast at the 25 point threshold even where the exact result falls short', () => {
    let delta = 0;
    for (const [a, b, weight] of accuracy) {
      const win = exactWins(a, b, 32);
      delta += weight * (win[32][31] - win[26][31]);
    }
    expect(delta).toBeCloseTo(24.98, 2);
    const before = winChance([pack(26)], [pack(31)]);
    const after = winChance([pack(26), pack(6)], [pack(31)]);
    expect(after - before).toBeCloseTo(25.01, 2);
    expect(helpChance({ max: 80, minDelta: 25 }, after, before)).toBe(80);
  });

  it('distinguishes winning from keeping a trader alive with ten traders and ten guards', () => {
    // Если живы k человек, вероятность, что все они охранники, равна C(10,k)/C(20,k).
    function survivingTrader(k: number) {
      let guardsOnly = 1;
      for (let i = 0; i < k; i++) guardsOnly *= (10 - i) / (20 - i);
      return 100 * (1 - guardsOnly);
    }
    let win = 0,
      shuffled = 0,
      tradersFirst = 0;
    for (const [a, b, weight] of accuracy) {
      win += weight * exactWins(a, b, 20)[20][20];
      shuffled += weight * exactWins(a, b, 20, survivingTrader)[20][20];
      tradersFirst += weight * exactWins(a, b, 20, (n) => (n > 10 ? 100 : 0))[20][20];
    }
    expect(win).toBeCloseTo(49.96, 2);
    expect(shuffled).toBeCloseTo(49.22, 2);
    expect(tradersFirst).toBeCloseTo(30.93, 2);
  });

  it('counts wins and losses before reinforcements can arrive after zero to three volleys', () => {
    const result = [0, 0, 0, 0];
    for (const [our, their, weight] of accuracy) {
      const wins = exactWins(our, their, 20);
      const ours = volleys(our, 10),
        enemy = volleys(their, 20);
      // До прибытия бой идёт в исходных условиях. Завершившийся бой не возобновляется.
      let future = Array.from({ length: 11 }, (_, a) =>
        Array.from({ length: 21 }, (_, b) => (a === 0 ? 0 : wins[a + 10][b])),
      );
      result[0] += weight * future[10][20];
      for (let delay = 1; delay <= 3; delay++) {
        future = future.map((row, a) =>
          row.map((value, b) => {
            if (!a || !b) return value;
            let total = 0;
            for (let x = 0; x <= a; x++)
              for (let y = 0; y <= b; y++)
                total += ours[a][x] * enemy[b][y] * future[Math.max(0, a - y)][Math.max(0, b - x)];
            return total;
          }),
        );
        result[delay] += weight * future[10][20];
      }
    }
    [49.96, 41.16, 34.45, 29.72].forEach((value, i) => expect(result[i]).toBeCloseTo(value, 2));
  });

  it('checks the contribution of reinforcements across all 19 levels', () => {
    const powers = Array.from(
      { length: 19 },
      (_, sum) =>
        resolveGroupCharacteristics('patrol', {
          threat: Math.min(9, sum),
          techLevel: Math.max(0, sum - 9),
          contamination: 0,
          prosperity: 0,
        }).fighterPower,
    );
    const formations = (sizes: number[]) =>
      sizes.flatMap((n) => powers.map((power, level) => ({ level, group: pack(n, power) })));
    const sides = formations(extended ? [1, 2, 5, 10, 20] : [5]);
    const reinforcements = formations(extended ? [1, 3, 10] : [1]);
    let cases = 0,
      nearby = 0,
      declines = 0,
      maxDrop = 0,
      nearbyDrop = 0;
    for (const a of sides) {
      for (const b of sides) {
        const opponents = [b.group];
        const before = winChance([a.group], opponents);
        for (const c of reinforcements) {
          const after = winChance([a.group, c.group], opponents);
          cases++;
          const spread = Math.max(a.level, b.level, c.level) - Math.min(a.level, b.level, c.level);
          if (spread <= 2) {
            nearby++;
            nearbyDrop = Math.max(nearbyDrop, before - after);
          }
          if (after < before) {
            declines++;
            maxDrop = Math.max(maxDrop, before - after);
            expect(helpChance({ max: 100, minDelta: 0 }, after, before)).toBe(100);
          }
        }
      }
    }
    expect(nearbyDrop).toBe(0);
    if (!extended) return;
    console.info({ cases, nearby, declines, maxDrop, nearbyDrop });
    expect(cases).toBe(514425);
    expect(nearby).toBe(24825);
    expect(maxDrop).toBeCloseTo(0.27, 2);
  }, 30000);
});
