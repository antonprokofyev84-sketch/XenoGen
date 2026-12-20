import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ESCORT_TEMPLATES } from '@/data/initial/fixtures/escort.fixture';
import { VALLEY_WEST_GATE } from '@/data/initial/fixtures/regions.fixture';
import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE, NPC_PACE_SPEED } from '@/data/region.rules';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { advanceGroupAwareness } from '@/systems/region/groupAwareness';
import { observedTarget } from '@/systems/region/groupManeuver';
import { createGroupGoal } from '@/systems/region/groupPatrol';
import { resolveGroupPresentation } from '@/systems/region/groupPresentation';
import { planGroupStep } from '@/systems/region/groupStep';
import { regionDistance } from '@/systems/region/movement';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng } from '@/systems/rolls/rng';
import type { RegionPoi, RegionPoiSnapshot } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
const escort = ESCORT_TEMPLATES.fixturePatrol.movement;
const speed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;

function party(x: number) {
  return {
    position: { x, y: 800 },
    discovery: 'revealed',
    discoveryDifficulty: 0,
    lifetimeDaysLeft: null,
    templateId: 'fixtureCaravan',
    group: createTestGroup({ faction: 'independents' }),
  } satisfies RegionPoi;
}

function guard(x: number) {
  const poi = party(x);
  poi.group.profile = REACTION_PROFILES.peaceful;
  poi.group.longTermGoal = createGroupGoal({ ...escort, targetPoiId: 'b' });
  return poi;
}

function mercenaries(x: number) {
  const poi = guard(x);
  poi.group = {
    ...poi.group,
    faction: 'mercenarys',
    employerFactionId: 'independents',
    profile: REACTION_PROFILES.mercenaries,
  };
  return poi;
}

function pursue(poi: ReturnType<typeof party>, id: string, target: RegionPoi) {
  const { awareness } = poi.group;
  awareness.observations[id] = observedTarget(undefined, target.position, 'aggressive', 0, 0);
  awareness.maneuver = { type: 'pursue', targetId: id, task: 'moveToLastKnown' };
}

function advance(snapshot: RegionPoiSnapshot, minutes: number, held?: string) {
  snapshot.currentTime += minutes * 60_000;
  return catchUpGroups(snapshot, minutes, held);
}

function raid() {
  const a = party(600);
  const b = party(600);
  const c = guard(680);
  const d = mercenaries(800);
  const bait = party(1300);
  pursue(a, 'b', b);
  pursue(d, 'bait', bait);
  const sim = testRegionSnapshot({ a, b, c, d, bait }, size, 0);
  return { a, b, c, d, sim };
}

beforeEach(() => configureGameRng({ mode: 'seeded', seed: 13 }));
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Escort orders', () => {
  it('lets mercenaries intercept the employer’s enemy while peaceful guards keep patrolling', () => {
    const b = party(600);
    const c = mercenaries(650);
    const d = guard(650);
    const enemy = party(801);
    enemy.group.faction = 'raiders';
    for (const { group } of [c, d]) {
      group.fighterPower = 2;
      group.detection = { strength: 1000, innerRadius: 300, radius: 300 };
    }
    const pois = { b, c, d, enemy };
    advanceGroupAwareness(pois, 5, 5 * 60_000);
    expect(c.group.awareness.observations.enemy.reaction).toBe('aggressive');
    expect(d.group.awareness.observations.enemy.reaction).toBe('neutral');
    expect(c.group.awareness.maneuver.type).toBe('ordinary');
    enemy.position.x = 800;
    advanceGroupAwareness(pois, 2, 7 * 60_000);
    expect(c.group.awareness.maneuver).toMatchObject({ type: 'pursue', targetId: 'enemy' });
    expect(d.group.awareness.maneuver.type).toBe('ordinary');
    const sim = testRegionSnapshot(pois, size, 7 * 60_000);
    advance(sim, 10);
    expect(sim.activeBattles[0]).toMatchObject({ initiatorId: 'c', pair: ['c', 'enemy'] });
    expect(b.group.awareness.maneuver.type).toBe('ordinary');
  });

  it('joins at the support boundary and recalls a pursuing mercenary at the signal boundary', () => {
    const { sim, d } = raid();
    const step = planGroupStep(sim);
    expect(step.minutes).toBe(0);
    step.finish(0);
    const [battle] = sim.activeBattles;
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'c']);
    expect(d.group.awareness.maneuver).toMatchObject({
      type: 'assist',
      battleId: battle.id,
      side: 1,
      radius: 80,
    });
    advance(sim, 1);
    expect(d.position.x).toBeCloseTo(800 - speed * NPC_PACE_SPEED.run);
    expect(d.group.stamina).toBeCloseTo(99);
    expect(battle.nextTickAt).toBe(5 * 60_000);
  });

  it('adds a late guard on the defending side even when it sorts first', () => {
    const b = party(600);
    const c = guard(710);
    const z = party(600);
    pursue(z, 'b', b);
    const sim = testRegionSnapshot({ z, b, c }, size, 0);
    advance(sim, 3);
    expect(sim.activeBattles[0].sides[0].map(({ poiId }) => poiId)).toEqual(['b', 'c']);
    expect(sim.activeBattles[0].nextTickAt).toBe(300_000);
  });

  it.each([0, 1])(
    'reaches the shared alert and support boundary %i ms after the first volley',
    (delay) => {
      const b = party(600);
      const c = guard(680 + speed * (5 + delay / 60_000));
      c.group.longTermGoal = createGroupGoal({ ...escort, targetPoiId: 'b', alertRadius: 80 });
      const a = party(600);
      pursue(a, 'b', b);
      const sim = testRegionSnapshot({ a, b, c }, size, 0);
      const outcomes = advance(sim, 5);
      expect(outcomes[0].winnerIds).toEqual(delay === 0 ? ['c'] : ['a']);
    },
  );

  it('keeps the pursuit outside the signal until returning into range', () => {
    const { sim, d } = raid();
    d.position.x = 801;
    advance(sim, 1);
    expect(d.group.awareness.maneuver.type).toBe('pursue');
    expect(d.position.x).toBeGreaterThan(801);
    d.group.awareness.maneuver = { type: 'ordinary' };
    advance(sim, 2);
    // Восстановление после погони замедляет возвращение к границе сигнала.
    expect(d.position.x).toBeGreaterThan(800);
    advance(sim, 1);
    expect(d.group.awareness.maneuver.type).toBe('assist');
  });

  it('leaves a guard in its own simultaneous battle and excludes a held speaker', () => {
    const { sim, c, d } = raid();
    const other = party(680);
    pursue(other, 'c', c);
    sim.pois.other = other;
    advance(sim, 0.5, 'd');
    expect(sim.activeBattles.map(({ sides }) => sides.flat().map(({ poiId }) => poiId))).toEqual([
      ['a', 'b'],
      ['c', 'other'],
    ]);
    expect(d.position.x).toBe(800);
    advance(sim, 0.1);
    expect(d.group.awareness.maneuver.type).toBe('assist');
  });

  it('breaks off a distant approach when the caravan dies while the close guard keeps fighting', () => {
    const { sim, a, c, d } = raid();
    a.group.fighterPower = 2;
    const outcomes = advance(sim, 5);
    expect(outcomes[0].loserIds).toEqual(['b']);
    expect(sim.pois.b).toBeUndefined();
    expect(sim.activeBattles[0].sides[1].map(({ poiId }) => poiId)).toEqual(['c']);
    expect(c.group.longTermGoal).toEqual({ type: 'wander' });
    expect(d.group.longTermGoal).toEqual({ type: 'route', stops: [], exit: VALLEY_WEST_GATE });
    expect(d.group.employerFactionId).toBe('independents');
    expect(d.group.awareness.maneuver.type).toBe('ordinary');
  });

  it('finishes the current battle before taking the exit after the employer dies', () => {
    const { sim, a } = raid();
    a.group.fighterPower = 2;
    const hired = mercenaries(680);
    sim.pois.c = hired;
    advance(sim, 5);
    expect(sim.pois.b).toBeUndefined();
    expect(sim.activeBattles[0].sides[1].map(({ poiId }) => poiId)).toEqual(['c']);
    expect(hired.group.longTermGoal).toEqual({ type: 'route', stops: [], exit: VALLEY_WEST_GATE });
    const position = { ...hired.position };
    advance(sim, 1);
    expect(hired.position).toEqual(position);
  });

  it('does not give a caravan in conversation an escape order when a guard is attacked', () => {
    const a = party(600);
    const b = party(675);
    const c = guard(600);
    const d = guard(625);
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advance(sim, 1, 'b');
    expect(sim.activeBattles).toHaveLength(1);
    expect(b.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(b.group.awareness.observations).toEqual({});
    expect(d.group.longTermGoal).not.toHaveProperty('returning');
  });

  it('sends the caravan and second guard away from an attack on the first guard', () => {
    const a = party(600);
    const b = party(675);
    const c = guard(600);
    const d = guard(625);
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advance(sim, 2);
    expect(sim.activeBattles[0].sides.flat().map(({ poiId }) => poiId)).toEqual(['a', 'c']);
    expect(b.group.awareness.maneuver.type).toBe('flee');
    expect(b.group.awareness.observations.a).toMatchObject({
      reaction: 'cowardly',
      lastKnownPosition: sim.activeBattles[0].position,
    });
    expect(b.group.awareness.observations.c).toBeUndefined();
    expect(b.position.x).toBeGreaterThan(675);
    expect(d.position.x).toBeGreaterThan(625);
    expect(d.group.awareness.maneuver.type).toBe('ordinary');
    expect(d.group.longTermGoal).toMatchObject({ type: 'escort', returning: true });
  });

  it('can defend the fleeing caravan only after winning its own fight', () => {
    const a = party(600);
    const b = party(650);
    const c = guard(600);
    const d = guard(650);
    c.group.headcount = 25;
    b.group.headcount = 10;
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c, d }, size, 0);
    advance(sim, 1);
    expect(b.position.x).toBeGreaterThan(650);
    const raiders = party(b.position.x);
    raiders.group.headcount = 10;
    sim.pois.raiders = raiders;
    pursue(raiders, 'b', b);
    advance(sim, 4);
    expect(sim.activeBattles).toHaveLength(1);
    const battle = sim.activeBattles[0];
    expect(battle.sides[0].map(({ poiId }) => poiId)).toEqual(['b', 'd']);
    advance(sim, 0.1);
    expect(battle.sides[0].map(({ poiId }) => poiId)).toEqual(['b', 'd', 'c']);
    expect(battle.nextTickAt).toBe(6 * 60_000);
  });

  it('does not warn a caravan outside the signal and lets the survivor catch up', () => {
    const a = party(600);
    const b = party(820);
    const c = guard(600);
    c.group.fighterPower = 10;
    c.group.headcount = 8;
    pursue(a, 'c', c);
    const sim = testRegionSnapshot({ a, b, c }, size, 0);
    advance(sim, 40);
    expect(sim.activeBattles).toEqual([]);
    expect(b.position.x).toBe(820);
    expect(regionDistance(c.position, b.position)).toBeLessThanOrEqual(escort.followDistance);
    expect(c.group.longTermGoal).not.toHaveProperty('returning');
    const afterReturn = { ...c.position };
    advance(sim, 1);
    expect(c.position).not.toEqual(afterReturn);
  });
});

describe('Escort travel', () => {
  it('finishes a fixed leg before choosing a point around the new position of a moving group', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 800 } };
    const c = guard(550);
    const sim = testRegionSnapshot({ b, c }, size, 0);
    const start = { ...b.position };
    const origin = { ...c.position };
    const goal = c.group.longTermGoal;
    advance(sim, 0.1);
    const first = goal.waypoint;
    if (!first) throw new Error('Expected the first patrol point');
    expect(regionDistance(first, start)).toBeLessThan(escort.followDistance);
    advance(sim, 1);
    expect(b.position).not.toEqual(start);
    expect(goal.waypoint).toEqual(first);
    advance(sim, regionDistance(origin, first) / speed - 1.1);
    expect(c.position).toEqual(first);
    const center = { ...b.position };
    advance(sim, 0.1);
    const second = goal.waypoint;
    if (!second) throw new Error('Expected the next patrol point');
    expect(second).not.toEqual(first);
    expect(regionDistance(second, center)).toBeLessThanOrEqual(escort.followDistance);
  });

  it('discards an outdated patrol point after a conversation and closes the gap', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 800 } };
    const c = guard(550);
    const sim = testRegionSnapshot({ b, c }, size, 0);
    advance(sim, 0.1);
    const original = c.group.longTermGoal.waypoint;
    advance(sim, 25, 'c');
    const center = { ...b.position };
    const gap = regionDistance(c.position, center);
    advance(sim, 0.1);
    const next = c.group.longTermGoal.waypoint;
    if (!next) throw new Error('Expected the guard to catch up');
    expect(next).not.toEqual(original);
    expect(regionDistance(next, center)).toBeCloseTo(escort.followDistance);
    expect(regionDistance(c.position, center)).toBeCloseTo(gap - speed * 0.1);
  });

  it('ignores the caravan and other escorts even with guaranteed flight and aggression', () => {
    const b = party(600);
    const c = guard(650);
    const d = guard(550);
    for (const poi of [b, c, d]) {
      poi.group.detection = { strength: 1000, innerRadius: 300, radius: 300 };
      poi.group.profile =
        poi === b ? REACTION_PROFILES.fixtureCowardly : REACTION_PROFILES.fixtureAggressive;
    }
    advance(testRegionSnapshot({ b, c, d }, size, 0), 15);
    for (const poi of [b, c, d]) expect(poi.group.awareness.observations).toEqual({});
    expect(b.position.x).toBe(600);
  });

  it('interrupts a chase at the moving limit and does not let a fresh sighting restart it', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander', waypoint: { x: 0, y: 800 } };
    const c = guard(899);
    c.group.profile = REACTION_PROFILES.fixtureAggressive;
    c.group.detection = { strength: 1000, innerRadius: 300, radius: 300 };
    const bait = party(1100);
    pursue(c, 'bait', bait);
    const sim = testRegionSnapshot({ b, c, bait }, size, 0);
    const step = planGroupStep(sim);
    expect(step.minutes).toBeCloseTo(1 / (speed * (1 + NPC_PACE_SPEED.run)));
    step.finish(step.minutes);
    sim.currentTime = step.minutes * 60_000;
    expect(c.position.x - b.position.x).toBeCloseTo(300);
    expect(resolveGroupPresentation('revealed', c.group)?.activity).toBe('Returning to formation');
    advance(sim, 3);
    expect(c.group.awareness.observations.bait.lastSeenAt).toBeGreaterThan(0);
    expect(c.group.awareness.maneuver.type).toBe('ordinary');
    expect(c.position.x).toBeLessThan(899);
    // В момент возвращения в строй отряд переходит с бега на восстановление.
    const gap = regionDistance(c.position, b.position) - escort.followDistance;
    advance(sim, gap / (speed * (NPC_PACE_SPEED.run - 1)));
    expect(c.group.longTermGoal).not.toHaveProperty('returning');
    expect(regionDistance(c.position, b.position)).toBeCloseTo(escort.followDistance);
  });

  it('tracks a moving leader in stable ID order through two days of absence', () => {
    const b = party(600);
    b.group.longTermGoal = { type: 'wander' };
    const a = guard(800);
    a.group.baseWalkSpeed = 32;
    const first = testRegionSnapshot({ a, b }, size, 0);
    const second = structuredClone(testRegionSnapshot({ b, a }, size, 0));
    advance(first, 2880);
    configureGameRng({ mode: 'seeded', seed: 13 });
    advance(second, 2880);
    expect(second).toEqual(first);
    expect(regionDistance(a.position, b.position)).toBeLessThanOrEqual(50.00001);
    expect(a.group.longTermGoal).not.toHaveProperty('waypoint');
  });

  it('cannot cover more than its own travel budget after the first day', () => {
    const b = party(15000);
    const a = guard(0);
    const sim = testRegionSnapshot({ a, b }, { width: 16000, height: 1600 }, 0);
    advance(sim, 1441);
    expect(a.position.x).toBeCloseTo(1441 * speed);
  });
});
