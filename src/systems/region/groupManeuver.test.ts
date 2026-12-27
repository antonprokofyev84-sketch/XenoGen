import { afterEach, describe, expect, it } from 'vitest';

import { chooseFleeTarget } from '@/systems/region/fleeSteering';
import { advanceGroupAwareness, expireGroupAlerts } from '@/systems/region/groupAwareness';
import { applyObservations, chooseGroupManeuver } from '@/systems/region/groupManeuver';
import {
  groupDestination,
  moveRegionGroups,
  prepareGroupMovement,
} from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { regionDistance } from '@/systems/region/movement';
import { createTestGroup, testObservation, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type {
  GroupAlert,
  GroupAwareness,
  GroupFleeManeuver,
  GroupReaction,
} from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoint } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const center = { x: 800, y: 800 };
const observe = (point: RegionPoint, reaction: GroupReaction = 'aggressive'): GroupAlert => ({
  priorityScore: 0,
  lastSeenAt: 0,
  lastKnownComposition: { headcount: 1, fighterPower: 1 },
  lastKnownPosition: { ...point },
  ...scriptedDecision(reaction),
  until: 60 * 60_000,
});
const memory = (observations: GroupAwareness['observations']): GroupAwareness => ({
  observations,
  maneuver: { type: 'ordinary' },
});
const hunter = (awareness: GroupAwareness): RegionPoi => {
  prepare(awareness);
  return {
    position: { ...center },
    discoveryState: 'revealed',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 25,
    ...createTestGroup({
      longTermGoal: { type: 'wander' },
      scout: { strength: 1, innerRadius: 131, outerRadius: 1600 },
      awareness,
    }),
  };
};
function prepare(awareness: GroupAwareness, position = center) {
  awareness.maneuver = chooseGroupManeuver(
    { awareness, longTermGoal: { type: 'wander' } },
    position,
    Object.keys(awareness.observations).sort(),
    [],
  );
  return awareness.maneuver;
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Selecting and retaining a pursuit target', () => {
  it('chooses the nearest simultaneously observed target, resolving equal distances by ID', () => {
    const state = memory({
      z: observe({ x: 900, y: 800 }),
      a: observe({ x: 700, y: 800 }),
      far: observe({ x: 1200, y: 800 }),
    });
    expect(prepare(state)).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'a' });
    const nearest = memory({ z: observe({ x: 850, y: 800 }), a: observe({ x: 700, y: 800 }) });
    expect(prepare(nearest)).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'z' });
  });
  it('retains the selected target while another target becomes closer', () => {
    const state = memory({ a: observe({ x: 900, y: 800 }), b: observe({ x: 1200, y: 800 }) });
    prepare(state);
    state.observations.b.lastKnownPosition = { x: 805, y: 800 };
    expect(prepare(state)).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'a' });
    state.observations.a = observe(state.observations.a.lastKnownPosition, 'neutral');
    expect(prepare(state)).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'b' });
  });
  it('checks a reached observation once even when the first step has zero duration', () => {
    const state = memory({ a: observe(center), b: observe({ x: 950, y: 800 }) });
    const poi = hunter(state);
    const a = hunter(memory({}));
    const b = hunter(memory({}));
    a.position = { x: 1000, y: 800 };
    b.position = { x: 1200, y: 800 };
    const pois = { hunter: poi, a, b };
    const snapshot = testRegionSnapshot(pois, size, 0);
    const contact = prepareGroupMovement(snapshot);
    expect(contact.minutes).toBe(0);
    const arrivals = moveRegionGroups(contact, 0);
    advanceGroupAwareness(snapshot, 0, 0, { arrivals });
    expect(state.maneuver).toMatchObject({ type: 'pursue', task: 'searchArea', targetId: 'a' });
    expect(state.observations.a.action).toBe('attack');
    const movement = prepareGroupMovement(snapshot);
    expect(movement.minutes).toBeGreaterThan(0);
    expect(moveRegionGroups(movement, 0).size).toBe(0);
    const search = structuredClone(state.maneuver);
    advanceGroupAwareness(snapshot, 0, 0);
    expect(state.maneuver).toEqual(search);
  });
  it('keeps the original search when a closer target appears and never promotes it from memory', () => {
    const state = memory({ a: observe({ x: 900, y: 800 }) });
    const poi = hunter(state);
    const pois = { hunter: poi, a: hunter(memory({})), b: hunter(memory({})) };
    const search = {
      type: 'pursue',
      task: 'searchArea',
      targetId: 'a',
      until: 480000,
      waypoint: { x: 930, y: 800 },
    } as const;
    state.maneuver = search;
    applyObservations(
      { awareness: state, longTermGoal: { type: 'wander' } },
      center,
      {
        b: testObservation({ x: 810, y: 800 }, scriptedDecision('aggressive'), { time: 60000 }),
      },
      24,
      { activeBattles: [] },
    );
    expect(state.maneuver).toEqual(search);
    expireGroupAlerts(pois, 480000);
    expect(state.maneuver).toEqual({ type: 'ordinary' });
    expect(Object.keys(state.observations)).toEqual(['a', 'b']);
    applyObservations(
      { awareness: state, longTermGoal: { type: 'wander' } },
      center,
      {
        b: testObservation({ x: 810, y: 800 }, scriptedDecision('aggressive'), {
          previous: state.observations.b,
          time: 540000,
        }),
      },
      24,
      { activeBattles: [] },
    );
    expect(state.maneuver).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'b' });
  });

  it.each(['expiry', 'removal'] as const)('abandons only the affected pursuit on %s', (outcome) => {
    const state = memory({ a: observe({ x: 900, y: 800 }), b: observe({ x: 1100, y: 800 }) });
    const poi = hunter(state);
    const pois: Record<string, RegionPoi> = {
      hunter: poi,
      a: hunter(memory({})),
      b: hunter(memory({})),
    };
    prepareGroupMovement(testRegionSnapshot(pois, size, 0));
    if (outcome === 'expiry') state.observations.a.until = 0;
    else delete pois.a;
    expireGroupAlerts(pois, 0);
    prepareGroupMovement(testRegionSnapshot(pois, size, 0));
    expect(state.observations.a).toBeUndefined();
    expect(state.observations.b.action).toBe('attack');
    expect(state.maneuver.type).toBe('ordinary');
  });
  it('gives fleeing priority over pursuit and does not start pursuit from neutral knowledge', () => {
    const state = memory({
      a: observe({ x: 900, y: 800 }),
      danger: observe({ x: 600, y: 800 }, 'cowardly'),
    });
    const poi = hunter(state);
    prepareGroupMovement(testRegionSnapshot({ hunter: poi }, size, 0));
    expect(state.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
    expect(groupDestination(poi, [])?.x).toBeGreaterThan(800);
    applyObservations(
      { awareness: state, longTermGoal: { type: 'wander' } },
      center,
      { danger: observe(center, 'neutral') },
      24,
      { activeBattles: [] },
    );
    prepareGroupMovement(testRegionSnapshot({ hunter: poi }, size, 0));
    expect(state.maneuver).toMatchObject({ type: 'flee', task: 'withdraw' });
    const stationary = hunter(memory({ n: observe({ x: 900, y: 800 }, 'neutral') }));
    // hunter creates a mobile actor.
    stationary.group!.baseWalkSpeed = 24;
    // hunter() создаёт мобильного актора; меняем его собственное базовое занятие.
    stationary.group!.longTermGoal = { type: 'stationary' };
    expect(prepareGroupMovement(testRegionSnapshot({ stationary }, size, 0)).minutes).toBe(
      Infinity,
    );
    expect(groupDestination(stationary, [])).toBeUndefined();
  });
  it('does not follow a hidden actual position after failed observation, then turns after a successful one', () => {
    const state = memory({ target: observe({ x: 600, y: 800 }) });
    const poi = hunter(state);
    const target = hunter(memory({}));
    target.position = { x: 1100, y: 800 };
    const pois = { hunter: poi, target };
    const snapshot = testRegionSnapshot(pois, size, 0);
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot.activeBattles)).toEqual({ x: 600, y: 800 });
    advanceGroupAwareness(snapshot, 2, 2 * 60_000);
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot.activeBattles)).toEqual({ x: 600, y: 800 });
    // hunter() создаёт group с scout; повышаем силу только этого наблюдателя.
    poi.group!.scout = { strength: 1000, innerRadius: 131, outerRadius: 1600 };
    let seed = 0;
    while (createSeededRng(seed)() < 0.9) seed++;
    configureGameRng({ mode: 'seeded', seed });
    advanceGroupAwareness(snapshot, 2, 4 * 60_000);
    prepareGroupMovement(snapshot);
    expect(state.maneuver).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'target' });
    expect(groupDestination(poi, snapshot.activeBattles)).toEqual({ x: 1100, y: 800 });
  });
  it('reopens a completed search after a successful observation of the same target', () => {
    const state = memory({ target: observe({ x: 900, y: 800 }) });
    const poi = hunter(state);
    const target = hunter(memory({}));
    state.maneuver = { type: 'ordinary' };
    target.position = { x: 900, y: 800 };
    const pois = { hunter: poi, target };
    const snapshot = testRegionSnapshot(pois, size, 0);
    prepareGroupMovement(snapshot);
    expect(state.maneuver.type).toBe('ordinary');
    // hunter() создал реагирующую группу с scout.
    poi.group!.scout = { strength: 1000, innerRadius: 131, outerRadius: 1600 };
    let seed = 0;
    while (createSeededRng(seed)() < 0.9) seed++;
    configureGameRng({ mode: 'seeded', seed });
    advanceGroupAwareness(snapshot, 2, 2 * 60_000);
    prepareGroupMovement(snapshot);
    expect(state.maneuver).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'target' });
  });
});

describe('Multi-threat steering', () => {
  const positions = [
    center,
    { x: 0, y: 800 },
    { x: 1600, y: 800 },
    { x: 800, y: 0 },
    { x: 800, y: 1600 },
    { x: 0, y: 0 },
    { x: 1600, y: 0 },
    { x: 0, y: 1600 },
    { x: 1600, y: 1600 },
  ];
  const inside = (p: RegionPoint) => p.x >= 0 && p.x <= 1600 && p.y >= 0 && p.y <= 1600;
  const nearest = (point: RegionPoint, threats: RegionPoint[]) =>
    Math.min(...threats.map((p) => regionDistance(point, p)));
  for (const count of [1, 2, 3]) {
    it.each(positions)(
      `keeps ${count}-threat escape inside the map from $x,$y without a dangerous approach`,
      (position) => {
        const threats = [
          { x: 600, y: 800 },
          { x: 1000, y: 800 },
          { x: 800, y: 1000 },
        ].slice(0, count);
        const maneuver: GroupFleeManeuver = {
          type: 'flee',
          task: 'evade',
        };
        const selected = chooseFleeTarget(position, size, threats, maneuver);
        expect(inside(selected)).toBe(true);
        expect(regionDistance(position, selected)).toBeGreaterThan(0);
        const possible = Array.from({ length: 64 }, (_, i) => ({
          x: position.x + Math.cos((i * Math.PI) / 32) * 120,
          y: position.y + Math.sin((i * Math.PI) / 32) * 120,
        })).some((p) => inside(p) && nearest(p, threats) > nearest(position, threats) + 1e-7);
        if (possible) {
          const atEdge =
            position.x === 0 || position.x === 1600 || position.y === 0 || position.y === 1600;
          if (atEdge)
            expect(nearest(selected, threats)).toBeGreaterThanOrEqual(
              nearest(position, threats) * 0.95,
            );
          else expect(nearest(selected, threats)).toBeGreaterThan(nearest(position, threats));
        }
      },
    );
  }
  it.each([-1, 1])('escapes opposite threats on the perpendicular matching course %s', (sign) => {
    const state: GroupFleeManeuver = {
      type: 'flee',
      task: 'evade',

      direction: { x: 0, y: sign },
    };
    const threats = [
      { x: 600, y: 800 },
      { x: 1000, y: 800 },
    ];
    const target = chooseFleeTarget(center, size, threats, state);
    expect((target.y - 800) * sign).toBeGreaterThan(100);
    expect(Math.abs(target.x - 800)).toBeLessThan(30);
  });
  it('handles a nearly cancelling sum, coincident threats and a symmetric three-sided trap without NaN or RNG', () => {
    configureGameRng({ mode: 'seeded', seed: 33 });
    const scenarios = [
      [
        { x: 599.99999, y: 800 },
        { x: 1000, y: 800 },
      ],
      [center],
      [center, center, { x: 1000, y: 800 }],
      [
        { x: 1000, y: 800 },
        { x: 700, y: 973.2050807569 },
        { x: 700, y: 626.7949192431 },
      ],
    ];
    for (const threats of scenarios) {
      const state: GroupFleeManeuver = {
        type: 'flee',
        task: 'evade',

        direction: { x: 0, y: 1 },
      };
      const point = chooseFleeTarget(center, size, threats, state);
      expect(inside(point)).toBe(true);
      expect(regionDistance(center, point)).toBeGreaterThan(0);
      expect(Number.isFinite(state.direction?.x)).toBe(true);
      expect(Number.isFinite(state.direction?.y)).toBe(true);
    }
    expect(gameRng()).toBe(createSeededRng(33)());
  });
  it('gives the closest remembered threat greater influence while preserving minimum clearance', () => {
    const threats = [
      { x: 780, y: 800 },
      { x: 1500, y: 800 },
      { x: 1400, y: 1400 },
    ];
    const point = chooseFleeTarget(center, size, threats, {
      type: 'flee',
      task: 'evade',
    });
    expect(point.x).toBeGreaterThan(800);
    expect(nearest(point, threats)).toBeGreaterThan(20);
  });
  it.each(positions.slice(5))(
    'keeps leaving the old corner $x,$y across several multi-threat sections',
    (corner) => {
      const threats = [
        { x: 780, y: 800 },
        { x: 820, y: 800 },
        { x: 800, y: 820 },
      ];
      const state: GroupFleeManeuver = { type: 'flee', task: 'evade' };
      let position = corner;
      for (let i = 0; i < 10; i++) {
        const next = chooseFleeTarget(position, size, threats, state);
        expect(inside(next)).toBe(true);
        expect(regionDistance(next, corner)).toBeGreaterThan(regionDistance(position, corner));
        position = next;
      }
    },
  );
  it('replans on threat appearance and expiry while keeping inertia outside individual observations', () => {
    const state = memory({ a: observe({ x: 600, y: 800 }, 'cowardly') });
    const poi = hunter(state);
    const a = hunter(memory({}));
    const b = hunter(memory({}));
    const pois = { hunter: poi, a, b };
    const snapshot = testRegionSnapshot(pois, size, 0);
    prepareGroupMovement(snapshot);
    const first = groupDestination(poi, snapshot.activeBattles);
    applyObservations(
      { awareness: state, longTermGoal: { type: 'wander' } },
      center,
      { b: observe({ x: 1000, y: 800 }, 'cowardly') },
      24,
      snapshot,
    );
    prepareGroupMovement(snapshot);
    expect(state.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
    expect(groupDestination(poi, snapshot.activeBattles)).not.toEqual(first);
    state.observations.a.until = 0;
    expireGroupAlerts(pois, 0);
    prepareGroupMovement(snapshot);
    expect(state.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
    expect(groupDestination(poi, snapshot.activeBattles)?.x).toBeLessThan(800);
    expect(state.observations.b).not.toHaveProperty('flee');
    state.observations.b.until = 0;
    expireGroupAlerts(pois, 0);
    prepareGroupMovement(snapshot);
    expect(state.maneuver).toMatchObject({ type: 'flee', task: 'withdraw' });
  });
  it('does not replan on a failed or unchanged observation, but changes the section after a new observation', () => {
    const state = memory({ target: observe({ x: 600, y: 800 }, 'cowardly') });
    const poi = hunter(state);
    const target = hunter(memory({}));
    target.position = { x: 1000, y: 800 };
    const pois = { hunter: poi, target };
    const snapshot = testRegionSnapshot(pois, size, 0);
    prepareGroupMovement(snapshot);
    const first = groupDestination(poi, snapshot.activeBattles);
    // prepareGroupMovement выбрал бегство по единственной трусливой записи.
    const flee = state.maneuver as GroupFleeManeuver;
    const direction = { ...flee.direction };
    advanceGroupAwareness(snapshot, 2, 2 * 60_000);
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot.activeBattles)).toEqual(first);
    // hunter() создал group с scout; новый успешный осмотр видит цель с другой стороны.
    poi.group!.scout = { strength: 1000, innerRadius: 131, outerRadius: 1600 };
    let seed = 0;
    while (createSeededRng(seed)() < 0.9) seed++;
    configureGameRng({ mode: 'seeded', seed });
    advanceGroupAwareness(snapshot, 2, 4 * 60_000);
    expect(flee.direction).toEqual(direction);
    expect(groupDestination(poi, snapshot.activeBattles)).toBeUndefined();
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot.activeBattles)?.x).toBeLessThan(800);
    const changed = groupDestination(poi, snapshot.activeBattles);
    advanceGroupAwareness(snapshot, 1, 5 * 60_000); // Общий поиск не перебрасывает известную цель.
    advanceGroupAwareness(snapshot, 1, 6 * 60_000);
    prepareGroupMovement(snapshot);
    expect(groupDestination(poi, snapshot.activeBattles)).toEqual(changed);
  });
});
