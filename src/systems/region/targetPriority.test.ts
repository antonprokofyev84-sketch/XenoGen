import { afterEach, describe, expect, it } from 'vitest';

import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { PRIORITY_SWITCH_MARGIN } from '@/data/region.rules';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { applyObservations, chooseGroupManeuver } from '@/systems/region/groupManeuver';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { resolveTargetPriorityWeights, scoreTargetPriority } from '@/systems/region/targetPriority';
import { createTestGroup, testObservation, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type {
  GroupAwareness,
  GroupManeuver,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type { RegionPoi } from '@/types/region.types';

const position = { x: 800, y: 800 };
const weights = { advantage: 1 / 3, prosperity: 1 / 3, hostility: 1 / 3 };
const record = (priorityScore: number, x = 900) =>
  testObservation({ x, y: 800 }, scriptedDecision('aggressive'), { priorityScore });
const memory = (maneuver: GroupManeuver = { type: 'ordinary' }): GroupAwareness => ({
  observations: { a: record(0.3), b: record(0.3, 810) },
  maneuver,
});

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Target motivation and scores', () => {
  const observer = { headcount: 1, fighterPower: 1, priorityWeights: weights };
  const target = { headcount: 1, fighterPower: 1, prosperity: 0 };

  it('gives two archetypes different priorities within the same faction', () => {
    const caravan = resolveTargetPriorityWeights(
      'caravan',
      FACTION_DEFINITIONS.raiders.targetMotivation,
    );
    const patrol = resolveTargetPriorityWeights(
      'patrol',
      FACTION_DEFINITIONS.raiders.targetMotivation,
    );
    expect(caravan).toEqual({ advantage: 2 / 3.5, prosperity: 0.5 / 3.5, hostility: 1 / 3.5 });
    expect(patrol).toEqual({ advantage: 0.5 / 3.75, prosperity: 0.25 / 3.75, hostility: 3 / 3.75 });
    const easy = { ...target, fighterPower: 0.25 };
    const enemy = { ...target, headcount: 2 };
    const trader = { ...observer, priorityWeights: caravan };
    const guard = { ...observer, priorityWeights: patrol };
    expect(scoreTargetPriority(trader, easy, 0)).toBeGreaterThan(
      scoreTargetPriority(trader, enemy, -100),
    );
    expect(scoreTargetPriority(guard, easy, 0)).toBeLessThan(
      scoreTargetPriority(guard, enemy, -100),
    );
  });
  it('combines trader motivation with the caravan bias and preserves a zero axis', () => {
    expect(
      resolveTargetPriorityWeights('caravan', FACTION_DEFINITIONS.traders.targetMotivation),
    ).toEqual({ advantage: 6 / 7, prosperity: 0, hostility: 1 / 7 });
  });
  it.each([
    [0.125, 0],
    [0.25, 0],
    [0.5, 0.25],
    [1, 0.5],
    [2, 0.75],
    [4, 1],
    [8, 1],
  ])('clamps the power advantage for ratio %s', (ratio, expected) => {
    const scout = {
      headcount: 1,
      fighterPower: ratio,
      priorityWeights: { advantage: 1, prosperity: 0, hostility: 0 },
    };
    expect(scoreTargetPriority(scout, { ...target, prosperity: 9 }, -100)).toBe(expected);
  });
  it('normalizes prosperity and clamps hostility independently', () => {
    expect(scoreTargetPriority(observer, { ...target, prosperity: 9 }, 100)).toBeCloseTo(0.5);
    expect(scoreTargetPriority(observer, target, -100)).toBeCloseTo(0.5);
    expect(
      scoreTargetPriority({ ...observer, headcount: 2 }, target, 0) -
        scoreTargetPriority(observer, target, 0),
    ).toBeCloseTo(0.25 / 3);
  });
});

describe('Choosing and switching pursuit targets', () => {
  it('ranks fresh aggressive targets by score, distance and stable ID without consuming RNG', () => {
    configureGameRng({ mode: 'seeded', seed: 18 });
    const state = memory();
    state.observations.a.priorityScore = 0.8;
    state.observations.rich = { ...record(1, 801), action: 'neutral' };
    state.observations.stale = record(1, 802);
    const group = { awareness: state, longTermGoal: { type: 'stationary' } } as const;
    expect(
      chooseGroupManeuver(group, position, ['rich', 'b', 'a'], { pois: {}, activeBattles: [] }),
    ).toMatchObject({
      targetId: 'a',
    });
    state.observations.b.priorityScore = 0.8;
    expect(
      chooseGroupManeuver(group, position, ['a', 'b'], { pois: {}, activeBattles: [] }),
    ).toMatchObject({ targetId: 'b' });
    state.observations.a.lastKnownPosition = { x: 810, y: 800 };
    expect(
      chooseGroupManeuver(group, position, ['b', 'a'], { pois: {}, activeBattles: [] }),
    ).toMatchObject({ targetId: 'a' });
    expect(gameRng()).toBe(createSeededRng(18)());
  });
  describe.each(['moveToLastKnown', 'searchArea'] as const)('%s', (task) => {
    const maneuver = (): GroupManeuver =>
      task === 'searchArea'
        ? { type: 'pursue', targetId: 'a', task, until: 900000, waypoint: { x: 950, y: 800 } }
        : { type: 'pursue', targetId: 'a', task };
    it.each([
      { difference: 0, switches: false },
      { difference: PRIORITY_SWITCH_MARGIN - 0.000001, switches: false },
      { difference: PRIORITY_SWITCH_MARGIN, switches: true },
      { difference: PRIORITY_SWITCH_MARGIN + 0.000001, switches: true },
    ])('switches=$switches for difference=$difference', ({ difference, switches }) => {
      const state = memory(maneuver());
      state.observations.b.priorityScore = state.observations.a.priorityScore + difference;
      const selected = chooseGroupManeuver(
        { awareness: state, longTermGoal: { type: 'stationary' } },
        position,
        ['b'],
        { pois: {}, activeBattles: [] },
      );
      if (switches)
        expect(selected).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'b' });
      else expect(selected).toEqual(state.maneuver);
    });
    it.each<{ scenario: string; updates: GroupAwareness['observations'] }>([
      { scenario: 'ignores the stale score of a hidden competitor', updates: { a: record(0.1) } },
      {
        scenario: 'compares the new scores from one batch',
        updates: { a: record(0.7), b: record(0.8) },
      },
    ])('$scenario', ({ updates }) => {
      const state = memory(maneuver());
      state.observations.b.priorityScore = 1;
      applyObservations(
        { awareness: state, longTermGoal: { type: 'wander' } },
        position,
        updates,
        24,
        { pois: {}, activeBattles: [] },
      );
      expect(state.maneuver).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'a' });
    });
    it('keeps hidden changes out of scores until a successful observation', () => {
      const group = (
        x: number,
        prosperity: number,
      ): RegionPoi & { group: RegionGroupSimulation } => ({
        position: { x, y: 800 },
        discoveryState: 'revealed',
        templateId: 'fixtureAggressiveGroup',
        lifetimeDaysLeft: null,
        discoveryDifficulty: 0,
        ...createTestGroup({
          priorityWeights: { advantage: 0, prosperity: 1, hostility: 0 },
          groupReactionRules: { attack: { max: 100 } },
          reputation: -50,
        }),
        regionLevelOverrides: { threat: 0, techLevel: 0, prosperity, contamination: 0 },
      });
      configureGameRng({ mode: 'seeded', seed: 18 });
      const observer = group(800, 0),
        a = group(900, 3),
        b = group(850, 2);
      observer.group.faction = 'traders';
      observer.group.scout = { perception: 50, scouting: 50 };
      const snapshot = testRegionSnapshot({ observer, a, b }, { width: 1600, height: 1600 }, 0);
      advanceGroupAwareness(snapshot, 5, 300000);
      expect(observer.group.awareness.maneuver).toMatchObject({ targetId: 'a' });
      observer.group.awareness.maneuver = maneuver();
      a.regionLevelOverrides.prosperity = 0;
      b.regionLevelOverrides.prosperity = 9;
      a.discoveryDifficulty = 1000;
      b.discoveryDifficulty = 1000;
      advanceGroupAwareness(snapshot, 1, 360000);
      expect(observer.group.awareness.observations.a.priorityScore).toBeCloseTo(1 / 3);
      expect(observer.group.awareness.observations.b.priorityScore).toBeCloseTo(2 / 9);
      expect(observer.group.awareness.maneuver).toEqual(maneuver());
      b.discoveryDifficulty = 0;
      advanceGroupAwareness(snapshot, 2, 480000);
      expect(observer.group.awareness.observations.b.priorityScore).toBe(1);
      expect(observer.group.awareness.maneuver).toEqual({
        type: 'pursue',
        task: 'moveToLastKnown',
        targetId: 'b',
      });
    });
  });
});
