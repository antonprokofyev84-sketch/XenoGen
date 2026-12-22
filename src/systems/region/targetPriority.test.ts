import { afterEach, describe, expect, it } from 'vitest';

import { FIXTURE_POI_TEMPLATES } from '@/data/initial/fixtures/poiTemplates.fixture';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { PRIORITY_SWITCH_MARGIN } from '@/data/region.rules';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { scoutProfile } from '@/systems/region/groupCharacteristics';
import {
  applyObservations,
  chooseGroupManeuver,
  observedTarget,
} from '@/systems/region/groupManeuver';
import { resolveTargetPriorityWeights, scoreTargetPriority } from '@/systems/region/targetPriority';
import { createTestGroup } from '@/systems/region/testGroup';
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
  observedTarget(undefined, { x, y: 800 }, 'aggressive', 0, priorityScore);
const memory = (maneuver: GroupManeuver = { type: 'ordinary' }): GroupAwareness => ({
  observations: { a: record(0.3), b: record(0.3, 810) },
  maneuver,
});

afterEach(() => configureGameRng({ mode: 'random' }));

describe('Target motivation and scores', () => {
  it('gives two archetypes different priorities within the same faction', () => {
    const caravan = resolveTargetPriorityWeights(FIXTURE_POI_TEMPLATES.fixtureCaravan, 'raiders');
    const patrol = resolveTargetPriorityWeights(FIXTURE_POI_TEMPLATES.fixturePatrol, 'raiders');
    expect(caravan).toEqual({ advantage: 2 / 3.5, prosperity: 0.5 / 3.5, hostility: 1 / 3.5 });
    expect(patrol).toEqual({ advantage: 0.5 / 3.75, prosperity: 0.25 / 3.75, hostility: 3 / 3.75 });
    const easy = { power: 0.25, prosperity: 0 };
    const enemy = { power: 2, prosperity: 0 };
    expect(scoreTargetPriority(1, easy, 0, caravan)).toBeGreaterThan(
      scoreTargetPriority(1, enemy, -100, caravan),
    );
    expect(scoreTargetPriority(1, easy, 0, patrol)).toBeLessThan(
      scoreTargetPriority(1, enemy, -100, patrol),
    );
  });
  it('preserves a zero faction axis and allows a full template override to replace all weights', () => {
    expect(
      resolveTargetPriorityWeights(FIXTURE_POI_TEMPLATES.fixturePatrol, 'independents').prosperity,
    ).toBe(0);
    expect(
      resolveTargetPriorityWeights(
        {
          ...FIXTURE_POI_TEMPLATES.fixturePatrol,
          targetPriorityWeights: { advantage: 0, prosperity: 8, hostility: 0 },
        },
        'independents',
      ),
    ).toEqual({ advantage: 0, prosperity: 1, hostility: 0 });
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
    expect(
      scoreTargetPriority(ratio, { power: 1, prosperity: 9 }, -100, {
        advantage: 1,
        prosperity: 0,
        hostility: 0,
      }),
    ).toBe(expected);
  });
  it('normalizes prosperity and clamps hostility independently', () => {
    expect(scoreTargetPriority(1, { power: 1, prosperity: 9 }, 100, weights)).toBeCloseTo(0.5);
    expect(scoreTargetPriority(1, { power: 1, prosperity: 0 }, -100, weights)).toBeCloseTo(0.5);
    expect(
      scoreTargetPriority(2, { power: 1, prosperity: 0 }, 0, weights) -
        scoreTargetPriority(1, { power: 1, prosperity: 0 }, 0, weights),
    ).toBeCloseTo(0.25 / 3);
  });
});

describe('Choosing and switching pursuit targets', () => {
  it('ranks fresh aggressive targets by score, distance and stable ID without consuming RNG', () => {
    configureGameRng({ mode: 'seeded', seed: 18 });
    const state = memory();
    state.observations.a.priorityScore = 0.8;
    state.observations.rich = { ...record(1, 801), reaction: 'neutral' };
    state.observations.stale = record(1, 802);
    expect(chooseGroupManeuver(state, position, ['rich', 'b', 'a'])).toMatchObject({
      targetId: 'a',
    });
    state.observations.b.priorityScore = 0.8;
    expect(chooseGroupManeuver(state, position, ['a', 'b'])).toMatchObject({ targetId: 'b' });
    state.observations.a.lastKnownPosition = { x: 810, y: 800 };
    expect(chooseGroupManeuver(state, position, ['b', 'a'])).toMatchObject({ targetId: 'a' });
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
      const selected = chooseGroupManeuver(state, position, ['b']);
      if (switches)
        expect(selected).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'b' });
      else expect(selected).toEqual(state.maneuver);
    });
    it('never promotes an old high score when only the current target is seen again', () => {
      const state = memory(maneuver());
      state.observations.b.priorityScore = 1;
      applyObservations(
        { awareness: state, longTermGoal: { type: 'wander' } },
        position,
        { a: record(0.1) },
        24,
      );
      expect(state.maneuver).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'a' });
    });
    it('compares against the current target score from the same observation batch', () => {
      const state = memory(maneuver());
      applyObservations(
        { awareness: state, longTermGoal: { type: 'wander' } },
        position,
        { a: record(0.7), b: record(0.8) },
        24,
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
          profile: REACTION_PROFILES.fixtureAggressive,
          reputation: -50,
        }),
        regionLevelOverrides: { threat: 0, techLevel: 0, prosperity, contamination: 0 },
      });
      configureGameRng({ mode: 'seeded', seed: 18 });
      const observer = group(800, 0),
        a = group(900, 3),
        b = group(850, 2);
      observer.group.detection = scoutProfile(50);
      const pois = { observer, a, b };
      advanceGroupAwareness(pois, 5, 300000);
      expect(observer.group.awareness.maneuver).toMatchObject({ targetId: 'a' });
      observer.group.awareness.maneuver = maneuver();
      a.regionLevelOverrides.prosperity = 0;
      b.regionLevelOverrides.prosperity = 9;
      a.discoveryDifficulty = 1000;
      b.discoveryDifficulty = 1000;
      advanceGroupAwareness(pois, 1, 360000);
      expect(observer.group.awareness.observations.a.priorityScore).toBeCloseTo(1 / 3);
      expect(observer.group.awareness.observations.b.priorityScore).toBeCloseTo(2 / 9);
      expect(observer.group.awareness.maneuver).toEqual(maneuver());
      b.discoveryDifficulty = 0;
      advanceGroupAwareness(pois, 2, 480000);
      expect(observer.group.awareness.observations.b.priorityScore).toBe(1);
      expect(observer.group.awareness.maneuver).toEqual({
        type: 'pursue',
        task: 'moveToLastKnown',
        targetId: 'b',
      });
    });
  });
});
