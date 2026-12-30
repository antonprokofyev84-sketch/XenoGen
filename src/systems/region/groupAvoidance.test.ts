import { describe, expect, it } from 'vitest';

import { GROUP_SAFE_DISTANCE } from '@/data/region.rules';
import { avoidanceWaypoint } from '@/systems/region/groupAvoidance';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { applyObservations, forgetObservation } from '@/systems/region/groupManeuver';
import {
  groupDestination,
  groupSpeed,
  moveRegionGroups,
  prepareGroupMovement,
} from '@/systems/region/groupMovement';
import { avoidancePositions } from '@/systems/region/groupReaction';
import { advanceRoutes } from '@/systems/region/groupRoute';
import { advanceGroupStamina } from '@/systems/region/groupStamina';
import { distanceToSegment, regionDistance } from '@/systems/region/movement';
import {
  advanceClosed,
  createTestGroup,
  testObservation,
  testRegionSnapshot,
  testVolunteerOrder,
} from '@/systems/region/testGroup';
import type { GroupAlert, GroupManeuver } from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoint } from '@/types/region.types';

const size = { width: 1200, height: 800 };
const start = { x: 100, y: 400 };
const end = { x: 1100, y: 400 };
const center = { x: 600, y: 400 };
const avoid = (position: RegionPoint): GroupAlert =>
  testObservation(position, {
    intent: 'hostile',
    action: 'avoid',
  });

function mover(maneuver: GroupManeuver = { type: 'ordinary' }) {
  return {
    templateId: 'fixtureCaravan',
    discoveryState: 'revealed',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 0,
    position: start,
    ...createTestGroup({
      longTermGoal: { type: 'wander', waypoint: end },
      awareness: {
        maneuver,
        observations: {
          danger: avoid(center),
          prey: testObservation(end, { intent: 'hostile', action: 'attack' }),
        },
      },
    }),
  } satisfies RegionPoi;
}

describe('Safe detours', () => {
  it('keeps only the player as an obstacle after flight from a neutral contact', () => {
    const { awareness } = mover().group;
    const neutral: GroupAlert = {
      ...avoid(center),
      action: 'neutral',
      intent: 'neutral',
      chaseResponse: 'flee',
    };
    awareness.observations = {
      $player: neutral,
      stoppedHunter: { ...neutral, lastKnownPosition: start },
      chasing: { ...avoid(end), threat: 'pursuit' },
      truce: { ...avoid(end), ignoreUntil: 100 },
    };
    expect(avoidancePositions(awareness)).toEqual([center]);
    neutral.chaseResponse = 'stay';
    expect(avoidancePositions(awareness)).toEqual([]);
  });

  it.each([
    [start, end, [center]],
    [
      start,
      end,
      [
        { x: 400, y: 350 },
        { x: 570, y: 490 },
        { x: 780, y: 400 },
      ],
    ],
    [{ x: 0, y: 0 }, { x: 1150, y: 0 }, [{ x: 350, y: 20 }]],
    [
      start,
      end,
      [
        { x: 600, y: 299 },
        { x: 600, y: 501 },
      ],
    ],
  ] as const)('clears every segment and finishes from %o', (from, destination, obstacles) => {
    let point: RegionPoint = from;
    for (let i = 0; i < 20; i++) {
      const next = avoidanceWaypoint(point, destination, obstacles, size) ?? destination;
      expect(regionDistance(point, next)).toBeGreaterThan(1e-7);
      expect(next.x).toBeGreaterThanOrEqual(0);
      expect(next.y).toBeGreaterThanOrEqual(0);
      expect(next.x).toBeLessThanOrEqual(size.width);
      expect(next.y).toBeLessThanOrEqual(size.height);
      for (const threat of obstacles)
        expect(distanceToSegment(threat, point, next)).toBeGreaterThanOrEqual(
          GROUP_SAFE_DISTANCE - 1e-6,
        );
      point = next;
      if (point === destination) break;
    }
    expect(point).toEqual(destination);
  });

  it('skips only the circle containing the destination and heads straight through a closed passage', () => {
    expect(avoidanceWaypoint(start, end, [end], size)).toBeUndefined();
    expect(avoidanceWaypoint(start, end, [end, center], size)).toEqual(
      avoidanceWaypoint(start, end, [center], size),
    );
    const wall = [60, 230, 400, 570, 740].map((y) => ({ x: 610, y }));
    expect(avoidanceWaypoint(start, end, wall, size)).toBeUndefined();
  });

  it.each([
    { type: 'ordinary' },
    { type: 'pursue', targetId: 'prey', task: 'moveToLastKnown' },
    { type: 'pursue', targetId: 'prey', task: 'searchArea', until: 900000, waypoint: end },
    { type: 'assist' },
  ] as const)('keeps task, pace and stamina for %o', (order) => {
    const unit = mover(order.type === 'assist' ? undefined : order);
    const pois = { unit };
    const sim = testRegionSnapshot(pois, size, 0);
    if (order.type === 'assist') {
      sim.pois = { unit, a: { ...mover(), position: end }, b: { ...mover(), position: end } };
      const [battle] = startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], 0);
      orderBattleAssist(sim, 'unit', battle, testVolunteerOrder(1));
    }
    const before = structuredClone(unit.group.awareness.maneuver);
    const goal = structuredClone(unit.group.longTermGoal);
    const speed = groupSpeed(unit);
    const movement = prepareGroupMovement(sim, pois);
    const turn = groupDestination(unit, sim);
    expect(turn).not.toEqual(end);
    expect(groupSpeed(unit)).toBe(speed);
    advanceGroupStamina(movement, 0.1);
    moveRegionGroups(movement, 0.1);
    const runs =
      order.type === 'assist' || (order.type === 'pursue' && order.task === 'moveToLastKnown');
    expect(unit.group.stamina).toBe(runs ? 99.9 : 100);
    const next = prepareGroupMovement(sim, pois, 6_000);
    expect(groupDestination(unit, sim)).toBe(turn);
    const arrivals = moveRegionGroups(next, movement.minutes - 0.1);
    expect(unit.position).toEqual(turn);
    expect(arrivals.size).toBe(0);
    expect(unit.group.awareness.maneuver).toEqual(before);
    expect(unit.group.longTermGoal).toEqual(goal);
  });

  it('keeps stop duration and departure pending through intermediate turns', () => {
    const unit = mover();
    const stop = { target: { type: 'point' as const, position: end }, durationMinutes: 10 };
    unit.group.longTermGoal = {
      type: 'route',
      finish: { type: 'point', position: end },
      stops: [stop],
    };
    const snapshot = testRegionSnapshot({ unit }, size, 0);
    // На пути вокруг центрального препятствия два поворота.
    for (let turn = 0; turn < 2; turn++) {
      const movement = prepareGroupMovement(snapshot);
      moveRegionGroups(movement, movement.minutes);
      snapshot.currentTime += movement.minutes * 60_000;
      expect(advanceRoutes(snapshot.pois, movement, snapshot.currentTime)).toEqual([]);
      expect(unit.group.longTermGoal.arrivedAt).toBeUndefined();
      expect(unit.group.longTermGoal).not.toHaveProperty('waypoint');
      expect(groupDestination(unit, snapshot)).toEqual(end);
    }

    const approach = prepareGroupMovement(snapshot);
    moveRegionGroups(approach, approach.minutes);
    snapshot.currentTime = Math.round(snapshot.currentTime + approach.minutes * 60_000);
    expect(advanceRoutes(snapshot.pois, approach, snapshot.currentTime)).toEqual([]);
    expect(unit.position).toEqual(end);
    expect(groupDestination(unit, snapshot)).toBeUndefined();
    const trade = prepareGroupMovement(snapshot);
    expect(trade.minutes).toBe(10);
    expect(trade.paths.unit.pace).toBe('rest');
    // В этой расстановке выход совпадает с местом стоянки.
    advanceClosed(snapshot, trade.minutes);
    expect(snapshot.departedPoiIds).toEqual(['unit']);
  });

  it('keeps a turn on identical reports and drops it when the obstacle moves or disappears', () => {
    const unit = mover();
    const sim = testRegionSnapshot({ unit }, size, 0);
    prepareGroupMovement(sim);
    const turn = groupDestination(unit, sim);
    applyObservations(unit.group, start, { danger: avoid(center) }, sim);
    expect(groupDestination(unit, sim)).toBe(turn);
    applyObservations(unit.group, start, { danger: avoid({ x: 550, y: 50 }) }, sim);
    prepareGroupMovement(sim);
    expect(groupDestination(unit, sim)).toEqual(end);
    applyObservations(unit.group, start, { danger: avoid(center) }, sim);
    prepareGroupMovement(sim);
    expect(groupDestination(unit, sim)).not.toEqual(end);
    forgetObservation(unit.group.awareness, 'danger', 0);
    expect(groupDestination(unit, sim)).toEqual(end);
  });

  it('discards the pursuit detour as soon as its target disappears', () => {
    const unit = mover();
    const sim = testRegionSnapshot({ unit }, size, 0);
    const { awareness } = unit.group;
    applyObservations(unit.group, start, { prey: awareness.observations.prey }, sim);
    prepareGroupMovement(sim);
    expect(groupDestination(unit, { pois: {}, activeBattles: [] })).not.toEqual(end);
    expect(awareness.detour?.waypoint).toBeDefined();

    forgetObservation(awareness, 'prey', 0);
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(awareness.detour).toBeUndefined();
    expect(groupDestination(unit, { pois: {}, activeBattles: [] })).toBeUndefined();
    expect(avoidancePositions(awareness)).toEqual([center]);
  });
});
