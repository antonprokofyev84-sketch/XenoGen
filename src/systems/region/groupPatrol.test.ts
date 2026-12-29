import { afterEach, describe, expect, it } from 'vitest';

import { ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  MIN_GROUP_WALK_SPEED,
  NPC_PACE_SPEED,
  REGION_STEP_GAME_MINUTES,
} from '@/data/region.rules';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { createGroupGoal } from '@/systems/region/groupGoal';
import { setGroupManeuver } from '@/systems/region/groupManeuver';
import {
  groupDestination,
  moveRegionGroups,
  prepareGroupMovement,
} from '@/systems/region/groupMovement';
import { approximatePatrolPosition, patrolArea } from '@/systems/region/groupPatrol';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionGroupGoal, RegionPoi } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const center = { x: 100, y: 100 };
const postRadius =
  (MIN_GROUP_WALK_SPEED *
    MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE *
    NPC_PACE_SPEED.slow *
    REGION_STEP_GAME_MINUTES) /
  2;
const patrolGoal = (radius = 100) =>
  ({
    type: 'patrol',
    anchor: { type: 'point', position: center },
    radius,
  }) as const;
function group(goal: RegionGroupGoal = patrolGoal()): RegionPoi & { group: RegionGroupSimulation } {
  return {
    position: { ...center },
    discoveryState: 'revealed',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 0,
    ...createTestGroup({
      faction: 'independents',
      longTermGoal: structuredClone(goal),
      groupReactionRules: {},
    }),
  };
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Patrol movement', () => {
  it.each([0, 50])(
    'gives a guard and a plain patrol the same path around a moving POI at radius %i',
    (radius) => {
      const follow = (goal: RegionGroupGoal) => {
        configureGameRng({ mode: 'seeded', seed: 812 });
        const leader = group({ type: 'wander', waypoint: { x: 1500, y: 100 } });
        const follower = group(goal);
        follower.group.baseWalkSpeed = 32;
        const snapshot = testRegionSnapshot({ follower, leader }, size, 0);
        const samples = [];
        for (const minutes of [1, 5, 15, 60, 100, 1500]) {
          snapshot.currentTime += minutes * 60_000;
          catchUpGroups(snapshot, minutes);
          samples.push({
            position: follower.position,
            point: groupDestination(follower, snapshot),
          });
        }
        return { samples, nextRoll: gameRng() };
      };
      const patrol = follow({ type: 'patrol', anchor: { type: 'poi', poiId: 'leader' }, radius });
      const escort = follow(
        createGroupGoal({
          ...ESCORT_TEMPLATES.fixturePatrol.movement,
          escortTargetId: 'leader',
          followDistance: radius,
        }),
      );
      expect(escort).toEqual(patrol);
      expect(patrol.samples[2].position.x).toBeGreaterThan(center.x);
    },
    // Два суточных прогона. При нулевом радиусе охрана часто догоняет движущийся якорь внутри шага.
    15_000,
  );

  it('keeps an existing leg until the anchor moves more than two radii away from its destination', () => {
    const leader = group({ type: 'stationary' });
    const poi = group({
      type: 'patrol',
      anchor: { type: 'poi', poiId: 'leader' },
      radius: 50,
      waypoint: { x: 120, y: 100 },
    });
    configureGameRng({ mode: 'seeded', seed: 71 });
    const snapshot = testRegionSnapshot({ poi, leader }, size, 0);
    leader.position.x = 220;
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot)).toEqual({ x: 120, y: 100 });
    leader.position.x += 1;
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot)).toEqual({ x: 171, y: 100 });
    expect(gameRng()).toBe(createSeededRng(71)());
  });

  it.each([center, { x: 0, y: 0 }, { x: 1600, y: 1600 }])(
    'keeps points in the map and circle around $x,$y',
    (anchor) => {
      configureGameRng({ mode: 'seeded', seed: 812 });
      const poi = group({
        type: 'patrol',
        anchor: { type: 'point', position: anchor },
        radius: 150,
      });
      const snapshot = testRegionSnapshot({ poi }, size, 0);
      poi.position = { ...anchor };
      for (let i = 0; i < 30; i++) {
        const movement = prepareGroupMovement(snapshot);
        const target = groupDestination(poi, snapshot);
        expect(target).toBeDefined();
        // prepareGroupMovement назначил точку патруля с положительным радиусом.
        const point = target!;
        expect(point.x >= 0 && point.x <= 1600 && point.y >= 0 && point.y <= 1600).toBe(true);
        expect(regionDistance(point, anchor)).toBeLessThanOrEqual(150);
        expect(movement.minutes).toBeGreaterThan(0);
        moveRegionGroups(movement, movement.minutes);
        expect(poi.position).toEqual(point);
      }
    },
  );

  it('resolves a POI anchor to the same seeded route as a point anchor', () => {
    const point = group();
    const anchored = group({ type: 'patrol', anchor: { type: 'poi', poiId: 'site' }, radius: 100 });
    const site: RegionPoi = {
      templateId: 'fixtureHub',
      lifetimeDaysLeft: null,
      position: center,
      discoveryState: 'revealed',
      discoveryDifficulty: 0,
    };
    configureGameRng({ mode: 'seeded', seed: 71 });
    prepareGroupMovement(testRegionSnapshot({ point }, size, 0));
    const next = gameRng();
    configureGameRng({ mode: 'seeded', seed: 71 });
    prepareGroupMovement(testRegionSnapshot({ anchored, site }, size, 0));
    expect(groupDestination(anchored, { pois: {}, activeBattles: [] })).toEqual(
      groupDestination(point, { pois: {}, activeBattles: [] }),
    );
    expect(gameRng()).toBe(next);
  });

  it.each([0, 1e-10, postRadius])(
    'waits at a post without RNG or zero-duration events, and walks back after displacement (radius %d)',
    (radius) => {
      const goal = patrolGoal(radius);
      expect(patrolArea(goal, {}).radius).toBe(0);
      const poi = group(goal);
      configureGameRng({ mode: 'seeded', seed: 71 });
      const sim = testRegionSnapshot({ poi }, size, 0);
      for (let i = 0; i < 10; i++) expect(prepareGroupMovement(sim).minutes).toBe(Infinity);
      expect(groupDestination(poi, sim)).toBeUndefined();
      poi.position = { x: 500, y: 100 };
      const movement = prepareGroupMovement(sim);
      moveRegionGroups(movement, 1);
      expect(poi.position.x).toBeCloseTo(500 - 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE);
      sim.currentTime = 60 * 60_000;
      catchUpGroups(sim, 60);
      expect(poi.position).toEqual(center);
      expect(prepareGroupMovement(sim).minutes).toBe(Infinity);
      poi.position = { x: 500, y: 100 };
      sim.currentTime = 1500 * 60_000;
      catchUpGroups(sim, 60, undefined, 0);
      expect(poi.position).toEqual(center);
      expect(gameRng()).toBe(createSeededRng(71)());
    },
  );

  it('keeps patrolling a circle wider than the shortest step', () => {
    configureGameRng({ mode: 'seeded', seed: 71 });
    const radius = postRadius + 1e-8;
    const poi = group(patrolGoal(radius));
    const movement = prepareGroupMovement(testRegionSnapshot({ poi }, size, 0));
    expect(movement.minutes).toBeGreaterThan(0);
    expect(Number.isFinite(movement.minutes)).toBe(true);
    moveRegionGroups(movement, movement.minutes);
    expect(regionDistance(poi.position, center)).toBeGreaterThan(0);
    expect(regionDistance(poi.position, center)).toBeLessThanOrEqual(radius);
  });

  it.each(['pursue', 'flee'] as const)(
    'returns to its pending patrol point after %s without teleporting',
    (type) => {
      configureGameRng({ mode: 'seeded', seed: 71 });
      const poi = group();
      const snapshot = testRegionSnapshot({ poi }, size, 0);
      prepareGroupMovement(snapshot);
      const target = structuredClone(groupDestination(poi, snapshot));
      if (type === 'pursue') {
        poi.group.awareness.observations.$player = {
          priorityScore: 0,
          ...scriptedDecision('aggressive'),
          lastKnownComposition: { headcount: 1, fighterPower: 1 },
          lastKnownPosition: { x: 800, y: 100 },
          lastSeenAt: 0,
          until: 60000,
        };
        setGroupManeuver(poi.group, {
          type: 'pursue',
          task: 'moveToLastKnown',
          targetId: '$player',
        });
      } else {
        setGroupManeuver(poi.group, {
          type: 'flee',
          task: 'withdraw',
          until: 60000,
          waypoint: { x: 800, y: 100 },
        });
      }
      moveRegionGroups(prepareGroupMovement(snapshot), 1);
      const displaced = { ...poi.position };
      poi.group.awareness.maneuver = { type: 'ordinary' };
      snapshot.currentTime = 60000;
      const resumed = prepareGroupMovement(snapshot);
      expect(groupDestination(poi, snapshot)).toEqual(target);
      expect(poi.position).toEqual(displaced);
      moveRegionGroups(resumed, 0.1);
      expect(regionDistance(poi.position, displaced)).toBeCloseTo(
        24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 0.1,
      );
    },
  );

  it('creates independent runtime goals from the template', () => {
    const movement = {
      behavior: 'patrol',
      speed: 24,
      anchor: { type: 'point', position: center },
      radius: 100,
    } as const;
    const a = createGroupGoal(movement);
    const b = createGroupGoal(movement);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    if (a.type === 'patrol' && b.type === 'patrol') expect(a.anchor).not.toBe(b.anchor);
  });
});

describe('Patrol during a long absence', () => {
  it.each([1441, 4320])(
    'uses only the remaining travel budget to return after %i minutes of pursuit',
    (minutes) => {
      const poi = group();
      poi.position = { x: 900, y: 100 };
      poi.group.scout = { perception: 2000, scouting: 1000 };
      const held = group({ type: 'stationary' });
      held.position = { ...poi.position };
      poi.group.awareness.observations.held = {
        priorityScore: 0,
        ...scriptedDecision('aggressive'),
        lastKnownComposition: { headcount: 1, fighterPower: 1 },
        lastKnownPosition: { ...held.position },
        lastSeenAt: 0,
        until: 5000 * 60000,
      };
      poi.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: 'held' };
      configureGameRng({ mode: 'seeded', seed: 812 });
      catchUpGroups(testRegionSnapshot({ poi, held }, size, minutes * 60000), minutes, 'held');
      expect(held.position).toEqual({ x: 900, y: 100 });
      if (minutes === 1441)
        expect(poi.position).toEqual({
          x: 900 - 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
          y: 100,
        });
      else expect(regionDistance(poi.position, center)).toBeLessThanOrEqual(100);
      expect(poi.group.longTermGoal).not.toHaveProperty('waypoint');
    },
  );
  it.each([0, 100])('limits return displacement when the patrol radius is %i', (radius) => {
    configureGameRng({ mode: 'seeded', seed: 71 });
    const position = { x: 600, y: 100 };
    const result = approximatePatrolPosition(position, center, radius, 200, size);
    expect(result).toEqual({ x: 400, y: 100 });
    expect(gameRng()).toBe(createSeededRng(71)());
    const returned = approximatePatrolPosition(position, center, radius, 600, size);
    expect(regionDistance(returned, center)).toBeLessThanOrEqual(radius);
    expect(regionDistance(returned, position)).toBeLessThanOrEqual(600);
  });

  it('keeps a held patrol and its pending point through the approximate remainder', () => {
    const poi = group(patrolGoal(0));
    poi.position = { x: 1000, y: 1000 };
    const before = structuredClone(poi);
    configureGameRng({ mode: 'seeded', seed: 71 });
    catchUpGroups(testRegionSnapshot({ poi }, size, 4320 * 60000), 4320, 'poi');
    expect(poi).toEqual(before);
    expect(gameRng()).toBe(createSeededRng(71)());
  });

  it('returns to a patrol area during the approximate remainder and clears the old leg', () => {
    const poi = group();
    poi.position = { x: 1300, y: 100 };
    poi.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: '$player' };
    poi.group.awareness.observations.$player = {
      priorityScore: 0,
      ...scriptedDecision('aggressive'),
      lastKnownComposition: { headcount: 1, fighterPower: 1 },
      lastKnownPosition: { x: 1300, y: 100 },
      lastSeenAt: 0,
      until: 5000 * 60000,
    };
    configureGameRng({ mode: 'seeded', seed: 71 });
    catchUpGroups(testRegionSnapshot({ poi }, size, 4320 * 60000), 4320);
    expect(regionDistance(poi.position, center)).toBeLessThanOrEqual(100);
    expect(poi.group.longTermGoal).not.toHaveProperty('waypoint');
    expect(poi.group.awareness.maneuver).toEqual({ type: 'ordinary' });
  });
});
