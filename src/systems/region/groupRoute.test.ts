import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createGroupGoal, releaseGroupTarget } from '@/systems/region/groupGoal';
import { groupDestination, groupSpeed } from '@/systems/region/groupMovement';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { stepRegion } from '@/systems/region/stepRegion';
import {
  advanceClosed,
  createTestGroup,
  testObservation,
  testRegionSimulation,
} from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type {
  RegionMovementTarget,
  RegionPoi,
  RegionRouteStop,
  RegionSimulation,
} from '@/types/region.types';

const origin = { x: 300, y: 800 };
const farm = { type: 'poi', poiId: 'farm' } as const;
const city = { type: 'poi', poiId: 'city' } as const;
const point = (x: number) => ({ type: 'point' as const, position: { x, y: origin.y } });

function place(x: number): RegionPoi {
  return {
    templateId: 'fixtureHub',
    position: { x, y: origin.y },
    discoveryState: 'revealed',
    discoveryDifficulty: 0,
    lifetimeDaysLeft: null,
  };
}

function journey(stops: RegionRouteStop[], finish?: RegionMovementTarget) {
  const goal = createGroupGoal({ behavior: 'route', stops, finish });
  if (goal.type !== 'route') throw new Error('Expected a route');
  const unit = {
    ...place(origin.x),
    templateId: 'fixturePatrol',
    ...createTestGroup({ longTermGoal: goal }),
  };
  const sim = testRegionSimulation({ pois: { unit, farm: place(500), city: place(origin.x) } });
  const hint = () =>
    regionPoiPresentation(sim).medallions.find((entry) => entry.id === 'unit')?.hint;
  return { sim, unit, goal, hint, speed: groupSpeed(unit) };
}

beforeEach(() => configureGameRng({ mode: 'seeded', seed: 9 }));
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Circular routes', () => {
  // При скорости 9.216: 2 минуты на старте, 10 + 10 в пути, 3 на дальнем посту и 20 обратно.
  const posts = [
    { target: point(origin.x), durationMinutes: 2 },
    { target: point(392.16), durationMinutes: 0 },
    { target: point(484.32), durationMinutes: 3 },
  ];
  it('rotates all visits in order and starts a fresh deadline on each lap', () => {
    const { goal, sim, unit } = journey(posts);
    for (let lap = 0; lap < 2; lap++) {
      advanceClosed(sim, 1);
      expect(unit.position).toEqual(origin);
      expect(goal.stops).toEqual(posts);
      expect(goal.arrivedAt).toBe(lap * 45 * 60_000);
      advanceClosed(sim, 2);
      expect(goal.stops).toEqual([posts[1], posts[2], posts[0]]);
      expect(goal.arrivedAt).toBeUndefined();
      advanceClosed(sim, 20);
      expect(goal.stops).toEqual([posts[2], posts[0], posts[1]]);
      expect(goal.arrivedAt).toBe((lap * 45 + 22) * 60_000);
      advanceClosed(sim, 22);
    }
    expect(sim.departedPoiIds).toEqual([]);
  });

  it('continues the same circuit through two days of background travel', () => {
    const { goal, sim, unit } = journey(posts);
    advanceClosed(sim, 2881);
    expect(unit.position).toEqual(origin);
    expect(goal.stops).toEqual(posts);
    expect(goal.arrivedAt).toBe(2880 * 60_000);
    expect(sim.departedPoiIds).toEqual([]);
  });

  it('rests on the only remaining post, returns after a diversion and releases a lost post', () => {
    const { goal, sim, unit } = journey([
      { target: city, durationMinutes: 0 },
      { target: farm, durationMinutes: 0 },
    ]);
    releaseGroupTarget(unit.group, 'farm', unit.position, sim.cellId);
    advanceClosed(sim, 10);
    const post = { ...unit.position };
    expect(Math.hypot(post.x - origin.x, post.y - origin.y)).toBeCloseTo(68);
    expect(groupDestination(unit, sim)).toBeUndefined();
    expect(goal.arrivedAt).toBeUndefined();
    unit.position = { x: 327, y: 800 };
    expect(groupDestination(unit, sim)).toEqual(post);
    advanceClosed(sim, 12);
    expect(unit.position).toEqual(post);
    expect(unit.group.longTermGoal.type).toBe('route');
    releaseGroupTarget(unit.group, 'city', unit.position, sim.cellId);
    expect(unit.group.longTermGoal).toEqual({ type: 'wander' });
  });

  it('keeps time advancing when a zero-duration loop fits inside one movement step', () => {
    const { sim, unit, hint } = journey([
      { target: point(392.16), durationMinutes: 0 },
      { target: point(300 + 9.216 * 10), durationMinutes: 0 },
    ]);
    unit.position = point(392.16).position;
    sim.currentTime = Date.UTC(2069, 4, 10, 8);
    expect(stepRegion(sim, 0.1).minutes).toBe(0.1);
    expect(hint()).toBe('Standing');
  });

  it('recognises coincident positions even when a POI and a point have different identities', () => {
    const { sim, goal } = journey([
      { target: { ...city, position: origin }, durationMinutes: 0 },
      { target: point(origin.x), durationMinutes: 0 },
    ]);
    expect(stepRegion(sim, 0.1).minutes).toBe(0.1);
    expect(sim.currentTime).toBe(6000);
    expect(goal.stops[0].target).toMatchObject(city);
  });

  it('does not skip a wait at the same position as a pass-through', () => {
    const { sim, goal } = journey([
      { target: point(origin.x), durationMinutes: 0 },
      { target: point(origin.x), durationMinutes: 3 },
    ]);
    advanceClosed(sim, 4);
    expect(goal.arrivedAt).toBe(3 * 60_000);
  });
});

function interceptAtOrigin(sim: RegionSimulation) {
  const attacker = {
    ...place(origin.x),
    templateId: 'fixtureAggressiveGroup',
    ...createTestGroup({ faction: 'traders' }),
  };
  attacker.group.awareness.observations.unit = testObservation(
    origin,
    scriptedDecision('aggressive'),
  );
  attacker.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: 'unit' };
  sim.pois.attacker = attacker;
  stepRegion(sim, 0.1);
  expect(sim.activeBattles).toHaveLength(1);
}

describe('Ordered routes', () => {
  it('resolves an attack at the finish before removing the group', () => {
    const { sim } = journey([], city);
    interceptAtOrigin(sim);
    expect(sim.departedPoiIds).toEqual([]);
    expect(sim.pois.unit).toBeDefined();
  });

  it('starts a visit at contact and expires only that visit while the battle is still active', () => {
    const { sim, goal } = journey(
      [
        { target: point(origin.x), durationMinutes: 1 },
        { target: farm, durationMinutes: 4 },
      ],
      city,
    );
    interceptAtOrigin(sim);
    expect(goal.arrivedAt).toBe(0);
    advanceClosed(sim, 2);
    expect(sim.activeBattles).toHaveLength(1);
    expect(goal.arrivedAt).toBeUndefined();
    expect(goal.stops.map((stop) => stop.target)).toEqual([farm]);
    expect(sim.departedPoiIds).toEqual([]);
  });

  it('shows three hours on arrival even when the last millisecond is fractional', () => {
    const { sim, hint } = journey([{ target: point(origin.x), durationMinutes: 180 }], farm);
    sim.currentTime = 1000.75;
    stepRegion(sim, 0.1);
    expect(hint()).toBe('Stopped · 3 h 0 min left');
  });

  it('applies the same deadline to open and background travel and a hold past midnight', () => {
    const stops = [{ target: point(origin.x), durationMinutes: 2 }];
    const open = journey(stops, farm);
    const closed = journey(stops, farm);
    const start = new Date('2069-05-10T23:59:00').getTime();
    open.sim.currentTime = start;
    closed.sim.currentTime = start;
    for (let i = 0; i < 32 && open.sim.currentTime < start + 3 * 60_000; i++)
      stepRegion(open.sim, 0.1);
    advanceClosed(closed.sim, 3);
    expect(open.sim.currentTime).toBe(closed.sim.currentTime);
    expect(open.goal).toEqual(closed.goal);
    expect(open.unit.position.x).toBeCloseTo(closed.unit.position.x);
    const held = journey(stops, farm);
    held.sim.currentTime = start;
    advanceClosed(held.sim, 0.5);
    advanceClosed(held.sim, 3, 'unit');
    expect(held.unit.position).toEqual(origin);
    expect(groupDestination(held.unit, held.sim)).toEqual(held.sim.pois.farm.position);
  });

  it('travels directly to a static POI without exposing it or removing the place', () => {
    const { sim, unit, hint } = journey([], farm);
    sim.pois.farm.discoveryState = 'unknown';
    expect(hint()).toBe('En route');
    sim.pois.farm.discoveryState = 'revealed';
    expect(hint()).toMatch(/^Heading to /);
    expect(groupDestination(unit, sim)).toEqual(sim.pois.farm.position);
    expect(gameRng()).toBe(createSeededRng(9)());
    advanceClosed(sim, 60);
    expect(unit.position).toEqual(sim.pois.farm.position);
    expect(sim.pois.unit).toBeUndefined();
    expect(sim.departedPoiIds).toEqual(['unit']);
    expect(sim.defeatedPoiIds).toEqual([]);
  });

  it('preserves all three visits, including a return, and keeps queues independent', () => {
    const stops = [
      { target: point(350), durationMinutes: 0 },
      { target: point(500), durationMinutes: 30 },
      { target: point(350), durationMinutes: 0 },
    ];
    const { sim, unit, goal, speed, hint } = journey(stops, city);
    const other = journey(stops, city);
    advanceClosed(sim, 30);
    expect(goal.stops).toHaveLength(2);
    expect(unit.position).toEqual(sim.pois.farm.position);
    expect(goal.arrivedAt).toBe(Math.round((200 / speed) * 60_000));
    expect(hint()).toMatch(/^Stopped/);
    expect(other.goal.stops).toHaveLength(3);
    expect(stops).toHaveLength(3);
    advanceClosed(sim, 30);
    expect(goal.stops).toHaveLength(1);
    expect(groupDestination(unit, sim)).toEqual(point(350).position);
    advanceClosed(sim, 30);
    expect(unit.position).toEqual(origin);
    expect(sim.departedPoiIds).toEqual(['unit']);
  });

  it.each([0, 1])(
    'finishes at the exact end of a coincident stop of %i minutes',
    (durationMinutes) => {
      const { sim } = journey([{ target: point(origin.x), durationMinutes }], city);
      if (durationMinutes === 0) stepRegion(sim, 0.1);
      else advanceClosed(sim, durationMinutes);
      expect(sim.departedPoiIds).toEqual(['unit']);
    },
  );

  it('can pass its starting point and finish at the final stop without another wait', () => {
    const { sim, unit, goal } = journey(
      [
        { target: point(origin.x), durationMinutes: 0 },
        { target: point(500), durationMinutes: 1 },
      ],
      farm,
    );
    stepRegion(sim, 0.1);
    expect(goal.stops).toHaveLength(1);
    expect(goal.arrivedAt).toBeUndefined();
    advanceClosed(sim, 35);
    expect(unit.position).toEqual(sim.pois.farm.position);
    expect(sim.departedPoiIds).toEqual(['unit']);
  });

  it('keeps the active visit when a later place disappears, drops every lost visit and cancels a lost finish', () => {
    const { sim, unit, goal } = journey(
      [
        { target: city, durationMinutes: 30 },
        { target: farm, durationMinutes: 10 },
        { target: city, durationMinutes: 0 },
        { target: farm, durationMinutes: 5 },
      ],
      point(700),
    );
    advanceClosed(sim, 10);
    const arrival = goal.arrivedAt;
    expect(arrival).toBeDefined();
    releaseGroupTarget(unit.group, 'farm', unit.position, sim.cellId);
    expect(goal.stops.map((stop) => stop.target)).toMatchObject([city, city]);
    expect(goal.arrivedAt).toBe(arrival);
    releaseGroupTarget(unit.group, 'city', unit.position, sim.cellId);
    expect(goal.arrivedAt).toBeUndefined();
    expect(groupDestination(unit, sim)).toEqual(point(700).position);
    const other = journey([{ target: city, durationMinutes: 1 }], farm);
    releaseGroupTarget(other.unit.group, 'farm', other.unit.position, other.sim.cellId);
    expect(other.unit.group.longTermGoal).toEqual({ type: 'wander' });
  });
});
