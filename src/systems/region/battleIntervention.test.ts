import { describe, expect, it } from 'vitest';

import { battleMotives, interventionChance } from '@/systems/region/battleIntervention';
import { createTestGroup } from '@/systems/region/testGroup';
import { winChance } from '@/systems/region/winChance';

describe('Choosing a side of an ongoing battle', () => {
  const left = { id: 'a', side: 0, relation: 0 } as const;
  const right = { id: 'b', side: 1, relation: 0 } as const;
  const both = { id: 'c', side: 'both', relation: 0 } as const;

  it('accepts a single ally or enemy at the exact thresholds and confirms only neutral statuses', () => {
    for (const relation of [49, 50]) {
      const ally = { ...left, relation };
      const enemy = { ...right, relation: -relation };
      const factions = [ally, enemy];
      const support = battleMotives(factions, { a: 'sympathetic', b: 'neutral' });
      const strike = battleMotives(factions, { a: 'neutral', b: 'hostile' });
      expect(support).toEqual({
        side: 0,
        reason: 'help',
        confirm: relation === 49 ? ally : undefined,
      });
      expect(strike).toEqual({
        side: 0,
        reason: 'attack',
        confirm: relation === 49 ? enemy : undefined,
      });
      expect(battleMotives(factions, { a: 'sympathetic', b: 'hostile' })).toEqual({
        side: 0,
        reason: 'both',
        confirm: undefined,
      });
    }
  });

  it('needs no confirmation for two agreeing sympathies and never sums their windows', () => {
    const factions = [left, { ...right, side: 0 as const }, both];
    const motives = battleMotives(factions, { a: 'sympathetic', b: 'sympathetic', c: 'hostile' });
    expect(motives).toEqual({ side: 0, reason: 'help', confirm: undefined });
  });

  it('refuses neutral, conflicting or undirected motives without switching sides', () => {
    expect(battleMotives([left, right], { a: 'neutral', b: 'neutral' })).toBeUndefined();
    expect(battleMotives([left, right], { a: 'hostile', b: 'hostile' })).toBeUndefined();
    expect(battleMotives([left, right], { a: 'sympathetic', b: 'sympathetic' })).toBeUndefined();
    expect(battleMotives([both], { c: 'hostile' })).toBeUndefined();
  });

  it.each([-50, 50])(
    'applies vetoes for relation %i even with neutral intentions on one or both sides',
    (relation) => {
      const support = { ...left, relation: 100 };
      const veto = { ...both, relation };
      const intents = { a: 'sympathetic', c: 'neutral' } as const;
      expect(battleMotives([support, veto], intents)).toBeUndefined();
      expect(
        battleMotives([support, { ...veto, side: relation > 0 ? 1 : 0 }], intents),
      ).toBeUndefined();
      expect(battleMotives([support, { ...veto, side: relation > 0 ? 0 : 1 }], intents)?.side).toBe(
        0,
      );
    },
  );
});

describe('Volunteer order probability', () => {
  const windows = createTestGroup({ faction: 'mercenarys' }).group.windows;
  const help = { side: 0, reason: 'help' } as const;
  const both = { ...help, reason: 'both' } as const;
  const squad = (headcount: number) => ({ headcount, fighterPower: 1 });
  const ten = squad(10);

  it.each([
    [20, 6.24, 49.97, 43.73, 84.95],
    [26, 0.42, 26.28, 25.86, 37.57],
    [27, 0.24, 24.83, 24.59, 0],
    [30, 0.03, 21.02, 20.99, 0],
  ])(
    'uses the unrounded contribution of ten mercenaries against %i',
    (count, w0, w1, delta, chance) => {
      const enemy = [squad(count)];
      const before = winChance([ten], enemy);
      const after = winChance([ten, ten], enemy);
      expect(before).toBeCloseTo(w0, 2);
      expect(after).toBeCloseTo(w1, 2);
      expect(after - before).toBeCloseTo(delta, 2);
      expect(interventionChance(windows, help, [[ten], enemy], ten)).toBeCloseTo(chance, 2);
    },
  );

  it('keeps the attack window open even when the gain is below minDelta', () => {
    expect(interventionChance(windows, both, [[ten], [squad(30)]], ten)).toBeCloseTo(1.53, 2);
  });

  it('uses the forecast as is when six reinforcements lift 26 against 31 by just over 25 points', () => {
    const allies = [squad(26)];
    const enemies = [squad(31)];
    const observer = squad(6);
    const delta = winChance([...allies, observer], enemies) - winChance(allies, enemies);
    expect(delta).toBeCloseTo(25.01, 2);
    expect(interventionChance(windows, help, [allies, enemies], observer)).toBeGreaterThan(0);
  });

  it('applies overlap only to the strike and takes the greater applicable chance', () => {
    const settings = { attack: { max: 90 }, avoid: { max: 70 }, help: { max: 75 } };
    const sides = [[ten], [ten]] as const;
    expect(interventionChance(settings, { ...both, reason: 'attack' }, sides, ten)).toBe(60);
    expect(interventionChance(settings, both, sides, ten)).toBe(75);
    expect(interventionChance(settings, help, sides, ten)).toBe(75);
    expect(interventionChance({ ...settings, help: { max: 20 } }, both, sides, ten)).toBe(60);
    expect(interventionChance({ attack: { max: 90 } }, help, sides, ten)).toBe(0);
  });
});
