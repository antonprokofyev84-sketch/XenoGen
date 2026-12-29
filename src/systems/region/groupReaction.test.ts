import { afterEach, describe, expect, it } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import {
  encounterChances,
  helpChance,
  intentChances,
  rollEncounter,
  rollEncounterAction,
  rollWindowContact,
  selectEncounterAction,
  selectIntent,
  windowChance,
} from '@/systems/region/groupReaction';
import { createTestGroup } from '@/systems/region/testGroup';
import { winChance } from '@/systems/region/winChance';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { ReactionWindows } from '@/types/groupReaction.types';

afterEach(() => configureGameRng({ mode: 'random' }));

const squad = (headcount: number) => ({ headcount, fighterPower: 1 });
function rulesForFaction(id: string) {
  // Для всех фракций из этих примеров в начальных данных заданы правила реакции отрядов.
  return FACTION_DEFINITIONS[id].groupReactionRules!;
}

describe('Group reaction rules', () => {
  it('distinguishes omitted actions and boundaries from explicit zeroes', () => {
    expect(windowChance(undefined, 20)).toBe(0);
    expect(windowChance({ max: 45 }, 100)).toBe(45);
    expect(windowChance({ max: 0 }, 70)).toBe(0);
    expect(windowChance({ max: 40, to: 0 }, 13)).toBe(27);
    expect(windowChance({ max: 40, to: 0, slope: 0 }, 99)).toBe(40);
    expect(windowChance({ max: 40, from: 30 }, 20.25)).toBe(30.25);
    expect(windowChance({ max: 40, from: 30 }, 99)).toBe(40);
  });

  it.each([
    [0, 0],
    [25, 30],
    [30, 40],
    [45, 40],
    [60, 40],
    [65, 30],
    [100, 0],
  ])('evaluates both slopes and the inclusive plateau at %s', (victory, expected) => {
    expect(windowChance({ max: 40, from: 30, to: 60, slope: 2 }, victory)).toBe(expected);
  });

  it('uses the forecast with us on the left and without us on the right, with an inclusive gate', () => {
    const help = rulesForFaction('mercenarys').help;
    expect(helpChance(help, 49.999, 25)).toBe(0);
    expect(helpChance(help, 50, 25)).toBe(85);
    expect(helpChance(help, 50.001, 25)).toBe(85);
    expect(helpChance(help, 49, 50)).toBe(0);
    expect(helpChance({ max: 10, minDelta: 0 }, 49, 50)).toBe(10);
    expect(helpChance(help, 45, 20)).toBe(75);
    expect(helpChance(help, 80, 55)).toBe(75);
    expect(helpChance(help, 70, 30)).toBe(85);
    expect(helpChance({ max: 10 }, 50, 50)).toBe(10);
    expect(helpChance(undefined, 100, 0)).toBe(0);
  });

  it('splits overlap only for the encounter and leaves the original avoidance chance intact', () => {
    const settings = { attack: { max: 80 }, avoid: { max: 40 } };
    const chances = encounterChances(settings, 50);
    expect(chances).toEqual({ attack: 70, neutral: 0, avoid: 30 });
    expect(selectEncounterAction(chances, 69.999)).toBe('attack');
    expect(selectEncounterAction(chances, 70)).toBe('avoid');
    expect(windowChance(settings.avoid, 50)).toBe(40);
    expect(encounterChances({}, 50)).toEqual({ attack: 0, neutral: 100, avoid: 0 });
  });

  it('keeps beasts on the attack or avoidance intervals throughout the forecast range', () => {
    for (let i = 0; i <= 100; i++) {
      expect(encounterChances(rulesForFaction('beasts'), i)).toEqual({
        attack: i,
        neutral: 0,
        avoid: 100 - i,
      });
    }
  });

  it('consumes no random numbers when reading chances or comparing compositions', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const chances = intentChances(-20);
    selectIntent(chances, 50);
    const settings = rulesForFaction('raiders');
    const victory = winChance([squad(10)], [squad(10)]);
    selectEncounterAction(encounterChances(settings, victory), 40);
    helpChance(settings.help, victory, 10);
    expect(gameRng()).toBe(createSeededRng(812)());
  });
});

describe('Intent and encounter rolls', () => {
  it.each([
    [-100, 100, 0, 0],
    [-50, 50, 50, 0],
    [0, 25, 50, 25],
    [20, 15, 50, 35],
    [50, 0, 50, 50],
    [100, 0, 0, 100],
  ])('derives intent from relation %i', (relation, hostile, neutral, sympathetic) => {
    expect(intentChances(relation)).toEqual({ hostile, neutral, sympathetic });
  });

  it('uses left-inclusive intervals for the three intentions and the three actions', () => {
    const intent = intentChances(0);
    const action = encounterChances({ attack: { max: 25 }, avoid: { max: 25 } }, 60);
    const rolls = [0, 24.999, 25, 74.999, 75, 99.999];
    expect(rolls.map((u) => selectIntent(intent, u))).toEqual([
      'hostile',
      'hostile',
      'neutral',
      'neutral',
      'sympathetic',
      'sympathetic',
    ]);
    expect(rolls.map((u) => selectEncounterAction(action, u))).toEqual([
      'attack',
      'attack',
      'neutral',
      'neutral',
      'avoid',
      'avoid',
    ]);
  });

  it.each([
    [0, 'neutral', 'neutral', 1],
    [4, 'sympathetic', 'neutral', 1],
    [7, 'hostile', 'attack', 2],
    [8, 'hostile', 'neutral', 2],
    [9, 'hostile', 'avoid', 2],
  ] as const)(
    'uses one draw for intent and only rolls a hostile action for seed %i',
    (seed, intent, action, draws) => {
      configureGameRng({ mode: 'seeded', seed });
      const settings = { attack: { max: 20 }, avoid: { max: 20 } };
      expect(rollEncounter(settings, 0, [squad(1)], [squad(1)])).toEqual({ intent, action });
      const expected = createSeededRng(seed);
      for (let i = 0; i < draws; i++) expected();
      expect(gameRng()).toBe(expected());
    },
  );

  it('uses the new composition and just one action draw when intent is already known', () => {
    const settings = { attack: { max: 100, from: 80, slope: 3 } };
    configureGameRng({ mode: 'seeded', seed: 2 });
    expect(rollEncounterAction(settings, 'hostile', [squad(10)], [squad(30)])).toBe('neutral');
    expect(rollEncounterAction(settings, 'hostile', [squad(10)], [squad(1)])).toBe('attack');
    const next = createSeededRng(2);
    next();
    next();
    expect(gameRng()).toBe(next());
  });

  it.each([
    ['traders', -49, 'avoid'],
    ['traders', -50, 'attack'],
    [undefined, -49, 'attack'],
  ] as const)(
    'limits initiative before splitting overlapping chances for employer %s at %i',
    (employerFactionId, relation, action) => {
      const { group } = createTestGroup({
        faction: 'mercenarys',
        employerFactionId,
        groupReactionRules: { attack: { max: 100 }, avoid: { max: 100 } },
      });
      configureGameRng({ mode: 'seeded', seed: 7 });
      expect(rollWindowContact(group, squad(1), relation)).toEqual({
        intent: 'hostile',
        action,
      });
    },
  );

  it.each([
    [5, 49.7, 44.6, 20.4, 27.5],
    [6, 36.2, 24.3, 40.7, 55.0],
  ])(
    'reacts to %i enemies of the employer with five aggressive mercenaries',
    (enemy, win, attack, avoid, flee) => {
      const settings = rulesForFaction('mercenarys');
      const victory = winChance([squad(5)], [squad(enemy)]);
      const action = encounterChances(settings, victory);
      expect(victory).toBeCloseTo(win, 1);
      expect(action.attack).toBeCloseTo(attack, 1);
      expect(action.avoid).toBeCloseTo(avoid, 1);
      expect(action.neutral).toBeCloseTo(35, 1);
      // При отношении −100 второй бросок намерения тоже всегда враждебный.
      const flight = action.avoid + (action.neutral * windowChance(settings.avoid, victory)) / 100;
      expect(flight).toBeCloseTo(flee, 1);
    },
  );

  it('uses the same hostile roll for different mercenary rules and enemy compositions', () => {
    function encounter(faction: string, enemy: number) {
      // Один и тот же бросок действия около 6,2% при гарантированной враждебности.
      configureGameRng({ mode: 'seeded', seed: 7 });
      return rollEncounter(rulesForFaction(faction), -100, [squad(10)], [squad(enemy)]).action;
    }
    expect(encounter('mercenarys', 10)).toBe('attack');
    expect(encounter('mercenaryGuards', 10)).toBe('neutral');
    expect(encounter('mercenaryGuards', 5)).toBe('attack');
  });

  it('can force avoidance in a single scenario without making every scavenger avoid', () => {
    configureGameRng({ mode: 'seeded', seed: 7 });
    const result = rollEncounter({ avoid: { max: 100 } }, -100, [squad(1)], [squad(10)]);
    expect(result).toEqual({ intent: 'hostile', action: 'avoid' });
    expect(encounterChances(rulesForFaction('scavengers'), 100).attack).toBe(50);
  });
});

describe('Faction examples with ten fighters', () => {
  const examples: Record<string, ReactionWindows> = {
    militia: {
      attack: { max: 15, from: 50 },
      avoid: { max: 70, to: 10 },
      help: { max: 100, from: 35, to: 50, slope: 2.5 },
    },
    hunters: { attack: { max: 100, from: 100, slope: 2 }, avoid: { max: 90, to: 0, slope: 1.5 } },
    fanatics: { attack: { max: 100 }, help: { max: 100, from: 20, to: 70, slope: 4 } },
    refugees: { avoid: { max: 100, to: 50, slope: 2 } },
    earlyRaiders: { ...rulesForFaction('raiders'), avoid: { max: 100, to: 20, slope: 2 } },
  };
  const ten = squad(10);
  function aid(settings: ReactionWindows, count: number) {
    const enemy = [squad(count)];
    return helpChance(settings.help, winChance([ten, ten], enemy), winChance([ten], enemy));
  }

  it.each([
    // Атака против 5 и 10, обход против 10, помощь десятке против 20 и 30.
    ['traders', 10, 0, 60, 5, 0],
    ['scavengers', 50, 9.9, 20.1, 5, 0],
    ['raiders', 90, 74.9, 0.2, 15, 0],
    ['mercenarys', 75, 44.9, 20.1, 84.9, 0],
    ['mercenaryGuards', 10, 0, 20.1, 84.9, 0],
    ['independents', 0, 0, 0, 50, 21],
    ['beasts', 91.5, 49.9, 50.1, 0, 0],
    ['militia', 15, 14.9, 30.1, 100, 65.1],
    ['hunters', 83, 0, 15.1, 0, 0],
    ['fanatics', 100, 100, 0, 100, 100],
    ['refugees', 0, 0, 100, 0, 0],
    ['earlyRaiders', 90, 67.4, 32.6, 15, 0],
  ] as const)(
    'matches the attack, avoidance and help examples for %s',
    (id, weak, even, avoid, help20, help30) => {
      const settings = examples[id] ?? rulesForFaction(id);
      const equal = encounterChances(settings, winChance([ten], [ten]));
      expect(encounterChances(settings, winChance([ten], [squad(5)])).attack).toBeCloseTo(weak, 1);
      expect(equal.attack).toBeCloseTo(even, 1);
      expect(equal.avoid).toBeCloseTo(avoid, 1);
      expect(aid(settings, 20)).toBeCloseTo(help20, 1);
      expect(aid(settings, 30)).toBeCloseTo(help30, 1);
    },
  );

  it.each(['mercenarys', 'mercenaryGuards'])('applies the 25-point help threshold for %s', (id) => {
    expect(aid(rulesForFaction(id), 20)).toBeCloseTo(84.95, 2);
    expect(aid(rulesForFaction(id), 26)).toBeCloseTo(37.57, 2);
    expect(aid(rulesForFaction(id), 27)).toBe(0);
  });
});
