import { afterEach, describe, expect, it } from 'vitest';

import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  PLAYER_REGION_SPEED,
  REGION_EXACT_CATCH_UP_MINUTES,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { createRegionActors } from '@/systems/region/actors';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { headcountWalkSpeed } from '@/systems/region/groupCharacteristics';
import { groupSpeed } from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import { planGroupStep } from '@/systems/region/groupStep';
import { stepRegion } from '@/systems/region/stepRegion';
import {
  createTestGroup,
  testObservation,
  testRegionSimulation,
  testRegionSnapshot,
} from '@/systems/region/testGroup';
import { npcPace } from '@/systems/region/travelPace';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import type { RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation, RegionTravelMode } from '@/types/region.types';

const size = { width: 100000, height: 100000 };
function simulation(mode: RegionTravelMode = 'normal'): RegionSimulation {
  return testRegionSimulation({
    travelMode: mode,
    playerProfile: { faction: 'player', headcount: 1, fighterPower: 1, prosperity: 3 },
    size,
    partyActivity: { type: 'point', position: { x: 10000, y: 100 } },
    scout: { perception: 50, scouting: 50 },
    members: [
      { id: 'a', name: 'A', stamina: 50, maxStamina: 100 },
      { id: 'b', name: 'B', stamina: 30, maxStamina: 100 },
    ],
  });
}
function group(x = 100, speed = 24, stamina = 100): RegionPoi & { group: RegionGroupSimulation } {
  return {
    position: { x, y: 800 },
    discoveryState: 'revealed',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 0,
    ...createTestGroup({
      stamina,
      fighterPower: 3,
      priorityWeights: { advantage: 1, prosperity: 0, hostility: 0 },
      baseWalkSpeed: speed,
      longTermGoal: { type: 'wander', waypoint: { x: 10000, y: 800 } },
      groupReactionRules: { attack: { max: 100 } },
      reputation: -50,
    }),
  };
}
function stationary(x: number, stamina = 100) {
  const poi = group(x, 24, stamina);
  poi.group.longTermGoal = { type: 'stationary' };
  return poi;
}
function pursue(poi: ReturnType<typeof group>, targetId = 'b', target = { x: 10000, y: 800 }) {
  poi.group.awareness.observations[targetId] = testObservation(
    target,
    scriptedDecision('aggressive'),
    { priorityScore: 1, duration: 10000 },
  );
  poi.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId };
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Player travel pace', () => {
  it('subtracts headcount before multipliers and limits the base', () => {
    expect(headcountWalkSpeed(40, 1, 0.5)).toBe(40);
    expect(headcountWalkSpeed(40, 5, 0.5)).toBe(38);
    expect(headcountWalkSpeed(40, 1000, 0.5)).toBe(5);
  });
  it.each([
    { mode: 'normal' as const, speed: 1, difficulty: 25 },
    { mode: 'stealth' as const, speed: 0.65, difficulty: 37.5 },
  ])(
    'moves in $mode without spending stamina or changing scouting',
    ({ mode, speed, difficulty }) => {
      const sim = simulation(mode);
      sim.members[1].stamina = -5;
      expect(stepRegion(sim, 1).minutes).toBe(1);
      expect(sim.partyPosition.x).toBeCloseTo(100 + PLAYER_REGION_SPEED * speed);
      expect(sim.scout).toEqual({ perception: 50, scouting: 50 });
      expect(createRegionActors({}, sim).$player.discoveryDifficulty).toBe(difficulty);
      expect(sim.members.map((member) => member.stamina)).toEqual([50, -5]);
    },
  );
  it('does not recover stamina while waiting without rest', () => {
    const sim = simulation();
    sim.partyActivity = null;
    stepRegion(sim, 1);
    expect(sim.members.map((member) => member.stamina)).toEqual([50, 30]);
  });
});

describe('NPC stamina and pace boundaries', () => {
  it('finishes the running tick at 20% and walks from the next tick without recovery', () => {
    const poi = group(100, 24, 20.05);
    pursue(poi);
    const sim = testRegionSimulation({ pois: { a: poi, b: stationary(10000) }, size });
    expect(stepRegion(sim, 0.1).minutes).toBe(0.1);
    expect(poi.group.stamina).toBe(20);
    expect(npcPace(poi.group)).toBe('normal');
    for (let i = 0; i < 10; i++) stepRegion(sim, 0.1);
    expect(poi.group.stamina).toBe(20);
    expect(poi.position.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (0.1 * 1.5 + 1),
    );
  });
  it('runs evasion to zero, then walks without negative NPC stamina', () => {
    const poi = group(100, 24, 0.05);
    poi.group.awareness.observations.b = testObservation(
      { x: 0, y: 800 },
      scriptedDecision('cowardly'),
    );
    poi.group.awareness.maneuver = { type: 'flee', task: 'evade', waypoint: { x: 10000, y: 800 } };
    const sim = testRegionSimulation({ pois: { a: poi, b: stationary(0) }, size });
    expect(stepRegion(sim, 0.1).minutes).toBe(0.1);
    expect(poi.group.stamina).toBe(0);
    stepRegion(sim, 0.1);
    expect(poi.group.stamina).toBe(0);
    expect(poi.position.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (0.1 * 1.5 + 0.1),
    );
  });
  it('recovers in slow movement to full, then stays at full while walking', () => {
    const poi = group(100, 24, 99.975);
    const sim = testRegionSimulation({ pois: { a: poi }, size });
    expect(stepRegion(sim, 0.1).minutes).toBe(0.1);
    expect(poi.group.stamina).toBe(100);
    stepRegion(sim, 0.1);
    expect(poi.group.stamina).toBe(100);
    expect(poi.position.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (0.1 * 0.65 + 0.1),
    );
  });
  it('uses the starting pace for the last section before arrival clears its waypoint', () => {
    const poi = group(100, 24, 99);
    poi.group.longTermGoal = {
      type: 'wander',
      waypoint: { x: 100 + groupSpeed(poi) * 0.05, y: 800 },
    };
    const sim = testRegionSimulation({ pois: { a: poi }, size });
    expect(stepRegion(sim, 0.1).minutes).toBeCloseTo(0.05);
    expect(poi.group.stamina).toBeCloseTo(99.025, 9);
  });
  it.each([false, true])('recovers stationary or held groups without moving (held=%s)', (held) => {
    const poi = held ? group(100, 24, 50) : stationary(100, 50),
      pois = { a: poi };
    const step = planGroupStep(testRegionSnapshot(pois, size, 0), held ? 'a' : undefined);
    step.finish(1);
    expect(poi.position.x).toBe(100);
    expect(poi.group.stamina).toBe(51);
  });
  it('recomputes a crossing contact after the run-to-walk threshold on both maps', () => {
    const a = group(100, 10 / MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE, 20.45),
      b = stationary(100 + 25 + REGION_POI_CONTACT_DISTANCE);
    b.group.fighterPower = 1;
    pursue(a, 'b', b.position);
    const sim = simulation();
    sim.partyActivity = null;
    sim.pois = { a, b };
    const closed = structuredClone(sim.pois);
    configureGameRng({ mode: 'seeded', seed: 19 });
    let remaining = 3;
    while (remaining > 1e-9) remaining -= stepRegion(sim, Math.min(0.1, remaining)).minutes;
    const next = gameRng();
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.activeBattles[0].startedAt).toBe(2.25 * 60000);
    configureGameRng({ mode: 'seeded', seed: 19 });
    const active: RegionSimulation['activeBattles'] = [];
    const absent = testRegionSnapshot(closed, size, 180000, active);
    catchUpGroups(absent, 3);
    const battles = absent.defeatedPoiIds;
    expect(active).toEqual(sim.activeBattles);
    expect(battles).toEqual(sim.defeatedPoiIds);
    expect(closed.a.group?.stamina).toBeCloseTo(sim.pois.a.group?.stamina ?? 0);
    expect(gameRng()).toBe(next);
  });
  it('refills all groups past one day and resumes stamina costs on the open map', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const route = group(100, 24, 40);
    route.group.maxStamina = 83.5;
    route.group.longTermGoal = {
      type: 'route',
      stops: [],
      finish: { type: 'point', position: { x: 10000, y: 800 } },
    };
    const held = group(500, 24, 15);
    const post = stationary(800, 30);
    const sim = testRegionSimulation({
      pois: { route, held, post },
      size,
      currentTime: REGION_EXACT_CATCH_UP_MINUTES * 60_000,
    });
    catchUpGroups(sim, 0.1, 'held', 0);
    expect(route.group.stamina).toBeCloseTo(40.05);
    expect(held.group.stamina).toBeCloseTo(15.1);
    expect(post.group.stamina).toBeCloseTo(30.1);

    const start = route.position.x;
    sim.currentTime += 1;
    catchUpGroups(sim, 1 / 60_000, 'held', 0);
    for (const { group } of [route, held, post]) expect(group.stamina).toBe(group.maxStamina);
    expect(route.position.x).toBeCloseTo(start + groupSpeed(route, 'normal') / 60_000, 9);
    expect(held.position.x).toBe(500);
    expect(post.position.x).toBe(800);

    pursue(route, 'post', post.position);
    stepRegion(sim, 0.1);
    expect(route.group.stamina).toBeCloseTo(83.4);
  });
});
