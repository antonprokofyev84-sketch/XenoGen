import { afterEach, describe, expect, it } from 'vitest';

import { MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE } from '@/data/region.rules';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { chooseFleeTarget } from '@/systems/region/fleeSteering';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { applyObservations } from '@/systems/region/groupManeuver';
import {
  groupDestination,
  moveRegionGroups,
  prepareGroupMovement,
} from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { stepRegion } from '@/systems/region/stepRegion';
import {
  createTestGroup,
  testObservation,
  testRegionSimulation,
  testRegionSnapshot,
} from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { GroupAlert, GroupFleeManeuver, GroupReaction } from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoint, RegionSimulation } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const threat = { x: 800, y: 800 };
const alert = (reaction: GroupReaction, position = threat): GroupAlert => ({
  priorityScore: 0,
  until: 60 * 60_000,
  ...scriptedDecision(reaction),
  lastSeenAt: 0,
  lastKnownComposition: { headcount: 1, fighterPower: 1 },
  lastKnownPosition: { ...position },
});
function initialManeuver(reaction: GroupReaction) {
  switch (reaction) {
    case 'neutral':
      return { type: 'ordinary' } as const;
    case 'aggressive':
      return { type: 'pursue', task: 'moveToLastKnown', targetId: PLAYER_REGION_ACTOR_ID } as const;
    case 'cowardly':
      return { type: 'flee', task: 'evade' } as const;
  }
}
function snapshot(reaction: GroupReaction): RegionSimulation {
  return testRegionSimulation({
    size,
    scout: { strength: 1, innerRadius: 1, outerRadius: 1 },
    pois: {
      group: {
        position: { x: 600, y: 800 },
        discoveryState: 'revealed',
        templateId: 'fixtureAggressiveGroup',
        lifetimeDaysLeft: null,
        discoveryDifficulty: 100,
        ...createTestGroup({
          longTermGoal: { type: 'wander' },
          detection: { strength: 1, innerRadius: 131, outerRadius: 1600 },
          awareness: {
            maneuver: initialManeuver(reaction),
            observations: { [PLAYER_REGION_ACTOR_ID]: alert(reaction) },
          },
        }),
      },
    },
  });
}
function currentAlert(poi: RegionPoi): GroupAlert {
  // Все вызовы используют группу из snapshot до окончания её настороженности.
  return poi.group!.awareness.observations[PLAYER_REGION_ACTOR_ID]!;
}
function withinMap(point: RegionPoint) {
  expect(point.x).toBeGreaterThanOrEqual(0);
  expect(point.x).toBeLessThanOrEqual(size.width);
  expect(point.y).toBeGreaterThanOrEqual(0);
  expect(point.y).toBeLessThanOrEqual(size.height);
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Flee steering', () => {
  it.each([
    { x: 800, y: 800 },
    { x: 0, y: 800 },
    { x: 1600, y: 800 },
    { x: 800, y: 0 },
    { x: 800, y: 1600 },
    { x: 0, y: 0 },
    { x: 1600, y: 0 },
    { x: 0, y: 1600 },
    { x: 1600, y: 1600 },
  ])('moves inside the map from $x,$y without a dangerous approach to the threat', (position) => {
    const observed = position.x === 800 && position.y === 800 ? { x: 700, y: 800 } : threat;
    const target = chooseFleeTarget(position, size, [observed], {
      type: 'flee',
      task: 'evade',
    });
    withinMap(target);
    expect(regionDistance(position, target)).toBeGreaterThan(0);
    const corner = position.x !== 800 && position.y !== 800;
    const distance = regionDistance(position, observed);
    if (position.x === 800 && position.y === 800)
      expect(regionDistance(target, observed)).toBeGreaterThan(distance);
    else if (!corner)
      expect(regionDistance(target, observed)).toBeGreaterThanOrEqual(distance * 0.95);
  });

  it.each([
    { x: 0, y: 0 },
    { x: 1600, y: 0 },
    { x: 0, y: 1600 },
    { x: 1600, y: 1600 },
  ])('keeps escaping the old corner through several waypoints from $x,$y', (corner) => {
    const awareness: GroupFleeManeuver = { type: 'flee', task: 'evade' };
    let position = corner;
    // Сравниваем прежнюю длину пути в 10 полных участков. Вдоль края участок
    // сокращается, если полный ход нарушил бы предел сближения.
    let traveled = 0;
    while (traveled < 1200 - 1e-9) {
      const target = chooseFleeTarget(position, size, [threat], awareness);
      withinMap(target);
      if (awareness.followingEdge && position !== corner)
        expect(regionDistance(target, threat)).toBeGreaterThanOrEqual(
          0.95 * regionDistance(position, threat) - 1e-9,
        );
      traveled += regionDistance(position, target);
      expect(regionDistance(target, corner)).toBeGreaterThan(regionDistance(position, corner));
      position = target;
    }
    expect(position.x > 0 && position.x < 1600 && position.y > 0 && position.y < 1600).toBe(true);
    expect(awareness.followingEdge).toBeUndefined();
  });

  it('uses previous direction to choose between symmetric paths without consuming RNG', () => {
    configureGameRng({ mode: 'seeded', seed: 33 });
    const left: GroupFleeManeuver = {
      type: 'flee',
      task: 'evade',

      direction: { x: -1, y: 0 },
    };
    const up: GroupFleeManeuver = {
      type: 'flee',
      task: 'evade',

      direction: { x: 0, y: -1 },
    };
    const a = chooseFleeTarget({ x: 400, y: 400 }, size, [threat], left);
    const b = chooseFleeTarget({ x: 400, y: 400 }, size, [threat], up);
    expect(a.x).toBeLessThan(b.x);
    expect(a.y).toBeGreaterThan(b.y);
    expect(gameRng()).toBe(createSeededRng(33)());
  });
});

describe('Executing group reactions', () => {
  it('pursues an absent player, then searches locally without losing its alert or restarting the search', () => {
    configureGameRng({ mode: 'seeded', seed: 81 });
    const sim = snapshot('aggressive');
    const poi = sim.pois.group;
    const duration = prepareGroupMovement(sim).minutes;
    expect(groupDestination(poi, sim.activeBattles)).toEqual(threat);
    expect(poi.group?.awareness.maneuver).not.toHaveProperty('waypoint');
    catchUpGroups(testRegionSnapshot(sim.pois, size, duration * 60_000), duration);
    expect(poi.group?.awareness.maneuver).toMatchObject({
      type: 'pursue',
      task: 'searchArea',
      targetId: PLAYER_REGION_ACTOR_ID,
    });
    expect(poi.position).toEqual(threat);
    expect(currentAlert(poi)).toMatchObject({
      action: 'attack',
      until: 3600000,
    });
    const search = prepareGroupMovement(sim);
    const waypoint = groupDestination(poi, sim.activeBattles);
    expect(waypoint).not.toEqual(threat);
    moveRegionGroups(search, 0.1);
    prepareGroupMovement(sim);
    expect(groupDestination(poi, sim.activeBattles)).toEqual(waypoint);
  });

  it('keeps a neutral group on its ordinary route even when touching the player', () => {
    const sim = snapshot('neutral');
    sim.partyPosition = { ...sim.pois.group.position };
    // snapshot initializes an ordinary mobile group for this neutral observation.
    sim.pois.group.group!.longTermGoal = { type: 'wander', waypoint: { x: 1200, y: 800 } };
    expect(stepRegion(sim, 1).pauseReason).toBeNull();
    expect(sim.pois.group.position.x).toBeCloseTo(
      600 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
    );
    expect(groupDestination(sim.pois.group, sim.activeBattles)).toEqual({ x: 1200, y: 800 });
  });

  it.each(['aggressive', 'cowardly'] as const)(
    'does not track an unseen bypass with reaction %s; a new observation changes direction',
    (reaction) => {
      const sim = snapshot(reaction);
      const poi = sim.pois.group;
      prepareGroupMovement(sim);
      const original = { ...groupDestination(poi, sim.activeBattles) };
      sim.partyPosition = { x: 400, y: 800 };
      advanceGroupAwareness(sim, 2, 2 * 60_000, { player: sim });
      prepareGroupMovement(sim);
      expect(groupDestination(poi, sim.activeBattles)).toEqual(original);
      expect(currentAlert(poi).lastKnownPosition).toEqual(threat);
      // Успех обнаружения без переброса реакции в текущем периоде alerted.
      let seed = 0;
      while (createSeededRng(seed)() < 0.9) seed++;
      configureGameRng({ mode: 'seeded', seed });
      // Группа snapshot всегда имеет detection; увеличиваем силу для успешного наблюдения.
      poi.group!.detection = { strength: 100, innerRadius: 131, outerRadius: 1600 };
      advanceGroupAwareness(sim, 2, 4 * 60_000, { player: sim });
      prepareGroupMovement(sim);
      expect(currentAlert(poi).lastKnownPosition).toEqual(sim.partyPosition);
      expect(groupDestination(poi, sim.activeBattles)).not.toEqual(original);
      if (reaction === 'aggressive')
        expect(groupDestination(poi, sim.activeBattles)).toEqual(sim.partyPosition);
      else expect(groupDestination(poi, sim.activeBattles)?.x).toBeGreaterThan(poi.position.x);
    },
  );

  it('selects a fresh flee waypoint after reaching the previous one', () => {
    const sim = snapshot('cowardly');
    const poi = sim.pois.group;
    const movement = prepareGroupMovement(sim);
    const first = groupDestination(poi, sim.activeBattles);
    moveRegionGroups(movement, movement.minutes);
    prepareGroupMovement(sim);
    expect(groupDestination(poi, sim.activeBattles)).not.toEqual(first);
    // prepareGroupMovement назначает следующую цель убегающему POI.
    expect(regionDistance(groupDestination(poi, sim.activeBattles)!, threat)).toBeGreaterThan(
      regionDistance(poi.position, threat),
    );
  });

  it.each(['aggressive', 'cowardly'] as const)(
    'expires %s during absence and matches the active path without successful detection',
    (reaction) => {
      const active = snapshot(reaction);
      // Группа snapshot имеет detection; исключаем броски только активной карты при сравнении.
      active.pois.group.group!.detection = { strength: 1, innerRadius: 1, outerRadius: 1 };
      currentAlert(active.pois.group).until = 2 * 60_000;
      const closed = structuredClone(active);
      configureGameRng({ mode: 'seeded', seed: 91 });
      let remaining = 20;
      while (remaining > 1e-9) remaining -= stepRegion(active, Math.min(0.1, remaining)).minutes;
      const next = gameRng();
      configureGameRng({ mode: 'seeded', seed: 91 });
      catchUpGroups(testRegionSnapshot(closed.pois, size, 20 * 60_000), 20);
      expect(
        closed.pois.group.group?.awareness.observations[PLAYER_REGION_ACTOR_ID],
      ).toBeUndefined();
      expect(regionDistance(closed.pois.group.position, active.pois.group.position)).toBeLessThan(
        1e-7,
      );
      expect(groupDestination(closed.pois.group, closed.activeBattles)).toEqual(
        groupDestination(active.pois.group, active.activeBattles),
      );
      expect(gameRng()).toBe(next);
    },
  );

  it('preserves the held speaker position and resumes other reactions during a long absence', () => {
    configureGameRng({ mode: 'seeded', seed: 13 });
    const sim = snapshot('cowardly');
    const held = structuredClone(sim.pois.group);
    sim.pois.held = held;
    catchUpGroups(testRegionSnapshot(sim.pois, size, 3 * 24 * 60 * 60_000), 3 * 24 * 60, 'held');
    expect(held.position).toEqual({ x: 600, y: 800 });
    expect(held.group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
    expect(sim.pois.group.group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
    withinMap(sim.pois.group.position);
  });
});

describe('Search limits and threat freshness', () => {
  it('searches inside the corner without seeing the absent player and stops on the original deadline', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const sim = snapshot('aggressive');
    const poi = sim.pois.group;
    // snapshot создаёт одну группу с наблюдением игрока.
    const group = poi.group!;
    const { awareness } = group;
    group.baseWalkSpeed = 96 / MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
    poi.position = { x: 144, y: 0 };
    const record = currentAlert(poi);
    record.lastKnownPosition = { x: 0, y: 0 };
    catchUpGroups(testRegionSnapshot(sim.pois, size, 60000), 1);
    expect(awareness.maneuver).toEqual({
      type: 'pursue',
      task: 'searchArea',
      targetId: PLAYER_REGION_ACTOR_ID,
      until: 9 * 60000,
    });
    expect(gameRng()).toBe(createSeededRng(812)());
    const points = new Set<number>();
    for (let i = 1; i < 80; i++) {
      catchUpGroups(testRegionSnapshot(sim.pois, size, 60000 + i * 6000), 0.1);
      expect(awareness.maneuver).toMatchObject({ task: 'searchArea', until: 9 * 60000 });
      const destination = groupDestination(poi, sim.activeBattles);
      if (destination) {
        withinMap(destination);
        expect(regionDistance(destination, record.lastKnownPosition)).toBeLessThanOrEqual(120);
        points.add(destination.x);
      }
    }
    expect(points.size).toBeGreaterThan(2);
    catchUpGroups(testRegionSnapshot(sim.pois, size, 9 * 60000), 0.1);
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(currentAlert(poi)).toMatchObject({
      action: 'attack',
      lastSeenAt: 0,
      until: 60 * 60000,
    });
  });

  it('intercepts a player crossing a search leg without a new observation', () => {
    const sim = snapshot('aggressive');
    // snapshot создаёт группу, преследующую игрока.
    const { awareness } = sim.pois.group.group!;
    awareness.maneuver = {
      type: 'pursue',
      task: 'searchArea',
      targetId: PLAYER_REGION_ACTOR_ID,
      until: 60000,
      waypoint: { x: 700, y: 800 },
    };
    sim.partyPosition = { x: 630, y: 800 };
    expect(stepRegion(sim, 1).interception).toMatchObject({ poiIds: ['group'], scoutDue: false });
    expect(currentAlert(sim.pois.group).lastSeenAt).toBe(0);
  });

  it('removes each stale threat separately, withdraws on course and ignores stale aggression', () => {
    const sim = snapshot('cowardly');
    const poi = sim.pois.group;
    // snapshot задаёт один мобильный POI, второй служит неподвижной угрозой.
    const { awareness } = poi.group!;
    const b = structuredClone(poi);
    sim.pois.b = b;
    b.position = { x: 350, y: 800 };
    // Копия мобильного POI сохраняет профиль и awareness.
    const other = b.group!;
    delete other.detection;
    other.awareness.observations = {};
    other.awareness.maneuver = { type: 'ordinary' };
    other.baseWalkSpeed = 0;
    other.longTermGoal = { type: 'stationary' };
    currentAlert(poi).lastSeenAt = -60000;
    awareness.observations.b = alert('cowardly', b.position);
    catchUpGroups(testRegionSnapshot(sim.pois, size, 120000), 2);
    expect(awareness.maneuver).toMatchObject({ task: 'evade' });
    expect(groupDestination(poi, sim.activeBattles)).toBeUndefined();
    catchUpGroups(testRegionSnapshot(sim.pois, size, 150000), 0.5);
    const route = groupDestination(poi, sim.activeBattles);
    expect(route?.x).toBeGreaterThan(poi.position.x);
    catchUpGroups(testRegionSnapshot(sim.pois, size, 180000), 0.5);
    expect(awareness.maneuver).toMatchObject({ task: 'withdraw', until: 300000, waypoint: route });
    applyObservations(
      { awareness: awareness, longTermGoal: { type: 'wander' } },
      poi.position,
      {
        [PLAYER_REGION_ACTOR_ID]: testObservation(threat, scriptedDecision('aggressive'), {
          previous: currentAlert(poi),
          time: 180000,
        }),
      },
      24,
      sim,
    );
    expect(awareness.maneuver).toMatchObject({ task: 'withdraw', until: 300000 });
    catchUpGroups(testRegionSnapshot(sim.pois, size, 300000), 2);
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(awareness.observations.b.action).toBe('avoid');
    expect(currentAlert(poi).action).toBe('attack');
  });

  it('does not reschedule a fractional threat deadline after a world clock sync', () => {
    const sim = snapshot('cowardly');
    const poi = sim.pois.group;
    // snapshot создаёт группу с задачей уклонения.
    const { awareness } = poi.group!;
    const record = testObservation(threat, scriptedDecision('cowardly'), { time: 0.032 });
    awareness.observations[PLAYER_REGION_ACTOR_ID] = record;
    expect(record.lastSeenAt).toBe(0);
    sim.currentTime = 180000 - 6000;
    stepRegion(sim, 0.1);
    sim.currentTime = Math.round(sim.currentTime);
    expect(awareness.maneuver).toMatchObject({ task: 'withdraw', until: 300000 });
    expect(stepRegion(sim, 0.1).minutes).toBeCloseTo(0.1);
  });

  it('stops withdrawal at its waypoint or interrupts it on fresh danger', () => {
    const sim = snapshot('cowardly');
    const poi = sim.pois.group;
    // snapshot создаёт группу с задачей уклонения от игрока.
    const group = poi.group!;
    const { awareness } = group;
    group.longTermGoal = { type: 'stationary' };
    awareness.maneuver = { type: 'flee', task: 'evade', waypoint: { x: 556, y: 800 } };
    catchUpGroups(testRegionSnapshot(sim.pois, size, 180000), 3);
    expect(awareness.maneuver).toMatchObject({ task: 'withdraw', until: 300000 });
    const closed = structuredClone(sim);
    catchUpGroups(testRegionSnapshot(closed.pois, size, 210000), 0.5);
    expect(closed.pois.group.position.x).toBeCloseTo(556);
    expect(closed.pois.group.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    applyObservations(
      { awareness: awareness, longTermGoal: { type: 'wander' } },
      poi.position,
      {
        [PLAYER_REGION_ACTOR_ID]: testObservation(threat, scriptedDecision('cowardly'), {
          previous: currentAlert(poi),
          time: 180000,
        }),
      },
      24,
      sim,
    );
    expect(awareness.maneuver).toMatchObject({ task: 'evade' });
    expect(awareness.maneuver).not.toHaveProperty('until');
    expect(groupDestination(poi, sim.activeBattles)).toBeUndefined();
  });
});
