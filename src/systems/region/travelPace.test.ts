import { afterEach, describe, expect, it } from 'vitest';

import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  PLAYER_REGION_SPEED,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { createRegionActors } from '@/systems/region/actors';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { headcountWalkSpeed, scoutProfile } from '@/systems/region/groupCharacteristics';
import { observedTarget } from '@/systems/region/groupManeuver';
import { groupSpeed } from '@/systems/region/groupMovement';
import { approximateGroupTravel } from '@/systems/region/groupStamina';
import { planGroupStep } from '@/systems/region/groupStep';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { npcPace } from '@/systems/region/travelPace';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import type { RegionGroupSimulation } from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation, RegionTravelMode } from '@/types/region.types';

const size = { width: 100000, height: 100000 };
function simulation(mode: RegionTravelMode = 'normal'): RegionSimulation {
  return {
    travelMode: mode,
    partyBaseSpeed: PLAYER_REGION_SPEED,
    playerProfile: { faction: 'player', power: 1, prosperity: 3 },
    activeBattles: [],
    cellId: '0-0',
    nextDynamicPoiSequence: 1,
    groupBattles: [],
    size,
    currentTime: 0,
    partyPosition: { x: 100, y: 100 },
    movementTarget: { type: 'point', position: { x: 10000, y: 100 } },
    pois: {},
    scout: scoutProfile(50),
    members: [
      { id: 'a', name: 'A', stamina: 50, maxStamina: 100 },
      { id: 'b', name: 'B', stamina: 30, maxStamina: 100 },
    ],
    camp: null,
  };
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
      profile: REACTION_PROFILES.fixtureAggressive,
      reputation: -50,
    }),
  };
}
function pursue(poi: ReturnType<typeof group>, targetId = 'b', target = { x: 10000, y: 800 }) {
  poi.group.awareness.observations[targetId] = observedTarget(
    undefined,
    target,
    'aggressive',
    0,
    1,
    10000,
  );
  poi.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId };
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Player travel pace', () => {
  it('subtracts headcount before multipliers, limits the base, and preserves zero NPC speed', () => {
    expect(headcountWalkSpeed(40, 1, 0.5)).toBe(40);
    expect(headcountWalkSpeed(40, 5, 0.5)).toBe(38);
    expect(headcountWalkSpeed(40, 1000, 0.5)).toBe(5);
    expect(headcountWalkSpeed(0, 1000, 0.5)).toBe(0);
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
      expect(sim.scout).toEqual(scoutProfile(50));
      expect(createRegionActors({}, sim).$player.discoveryDifficulty).toBe(difficulty);
      expect(sim.members.map((member) => member.stamina)).toEqual([50, -5]);
    },
  );
  it('does not recover stamina while waiting without rest', () => {
    const sim = simulation();
    sim.movementTarget = null;
    stepRegion(sim, 1);
    expect(sim.members.map((member) => member.stamina)).toEqual([50, 30]);
  });
});

describe('NPC stamina and pace boundaries', () => {
  it('splits pursuit at 20% and keeps normal pace stable without recovery', () => {
    const poi = group(100, 24, 20.5);
    pursue(poi);
    const pois = { a: poi, b: group(10000, 0) };
    const first = planGroupStep(testRegionSnapshot(pois, size, 0));
    expect(first.minutes).toBeCloseTo(0.5);
    first.finish(0.5);
    expect(poi.group.stamina).toBe(20);
    expect(npcPace(poi.group, true)).toBe('normal');
    for (let i = 0; i < 10; i++)
      planGroupStep(testRegionSnapshot(pois, size, (0.5 + i) * 60000)).finish(1);
    expect(poi.group.stamina).toBe(20);
    expect(poi.position.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (0.5 * 1.5 + 10),
    );
  });
  it('runs evasion to zero, then walks without negative NPC stamina', () => {
    const poi = group(100, 24, 0.5);
    poi.group.awareness.observations.b = observedTarget(
      undefined,
      { x: 0, y: 800 },
      'cowardly',
      0,
      0,
    );
    poi.group.awareness.maneuver = { type: 'flee', task: 'evade', waypoint: { x: 10000, y: 800 } };
    const pois = { a: poi, b: group(0, 0) };
    expect(planGroupStep(testRegionSnapshot(pois, size, 0)).minutes).toBeCloseTo(0.5);
    planGroupStep(testRegionSnapshot(pois, size, 0)).finish(0.5);
    expect(poi.group.stamina).toBe(0);
    planGroupStep(testRegionSnapshot(pois, size, 30000)).finish(1);
    expect(poi.group.stamina).toBe(0);
    expect(poi.position.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (0.5 * 1.5 + 1),
    );
  });
  it('recovers in slow movement to full, then stays at full while walking', () => {
    const poi = group(100, 24, 99.75),
      pois = { a: poi };
    expect(planGroupStep(testRegionSnapshot(pois, size, 0)).minutes).toBeCloseTo(0.5);
    planGroupStep(testRegionSnapshot(pois, size, 0)).finish(0.5);
    expect(poi.group.stamina).toBe(100);
    planGroupStep(testRegionSnapshot(pois, size, 30000)).finish(1);
    expect(poi.group.stamina).toBe(100);
    expect(poi.position.x).toBeCloseTo(
      100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (0.5 * 0.65 + 1),
    );
  });
  it('uses the starting pace for the last section before arrival clears its waypoint', () => {
    const poi = group(100, 24, 99);
    poi.group.longTermGoal = {
      type: 'wander',
      waypoint: { x: 100 + 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 0.65 * 0.5, y: 800 },
    };
    planGroupStep(testRegionSnapshot({ a: poi }, size, 0)).finish(0.5);
    expect(poi.group.stamina).toBe(99.25);
  });
  it.each([false, true])('recovers stationary or held groups without moving (held=%s)', (held) => {
    const poi = group(100, held ? 24 : 0, 50),
      pois = { a: poi };
    const step = planGroupStep(testRegionSnapshot(pois, size, 0), held ? 'a' : undefined);
    step.finish(1);
    expect(poi.position.x).toBe(100);
    expect(poi.group.stamina).toBe(51);
  });
  it('recomputes a crossing contact after the run-to-walk threshold on both maps', () => {
    const a = group(100, 10 / MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE, 20.5),
      b = group(100 + 25 + REGION_POI_CONTACT_DISTANCE, 0);
    b.group.fighterPower = 1;
    pursue(a, 'b', b.position);
    const sim = simulation();
    sim.movementTarget = null;
    sim.pois = { a, b };
    const closed = structuredClone(sim.pois);
    configureGameRng({ mode: 'seeded', seed: 19 });
    let remaining = 3;
    while (remaining > 1e-9) remaining -= stepRegion(sim, Math.min(0.1, remaining)).minutes;
    const next = gameRng();
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.activeBattles[0].nextTickAt).toBe(7.25 * 60000);
    configureGameRng({ mode: 'seeded', seed: 19 });
    const active: RegionSimulation['activeBattles'] = [];
    const battles = catchUpGroups(testRegionSnapshot(closed, size, 180000, active), 3);
    expect(active).toEqual(sim.activeBattles);
    expect(battles).toEqual(sim.groupBattles);
    expect(closed.a.group?.stamina).toBeCloseTo(sim.pois.a.group?.stamina ?? 0);
    expect(gameRng()).toBe(next);
  });
  it('integrates slow recovery and then normal distance in an approximate remainder', () => {
    const poi = group(100, 24, 99);
    expect(approximateGroupTravel(poi.group, 4, true)).toBeCloseTo(
      24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * (2 * 0.65 + 2),
    );
    expect(poi.group.stamina).toBe(100);
    poi.group.stamina = 99;
    expect(approximateGroupTravel(poi.group, 4, false)).toBe(0);
    expect(poi.group.stamina).toBe(100);
    poi.group.baseWalkSpeed = 0;
    expect(groupSpeed(poi)).toBe(0);
  });
});
