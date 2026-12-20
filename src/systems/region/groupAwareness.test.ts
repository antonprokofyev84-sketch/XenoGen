import { afterEach, describe, expect, it, vi } from 'vitest';

import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import { GAME_MINUTES_PER_REAL_SECOND, PLAYER_REGION_SPEED } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { createRegionActors, resolveActorRelation } from '@/systems/region/actors';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { advanceGroupAwareness, nextGroupAwarenessEvent } from '@/systems/region/groupAwareness';
import { groupDestination } from '@/systems/region/groupMovement';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { GroupAlert } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';

const now = new Date('2069-05-10T08:00:00').getTime();
const player = { x: 100, y: 100 };
const observation = (overrides: Partial<GroupAlert> = {}): GroupAlert => ({
  priorityScore: 0,
  minutesLeft: 2,
  until: now + 60 * 60_000,
  lastSeenAt: now,
  lastKnownPosition: { ...player },
  reaction: 'aggressive',
  ...overrides,
});
function target({
  fighterPower = 1,
  ...overrides
}: Partial<RegionPoi> & { fighterPower?: number } = {}): RegionPoi {
  return {
    position: { ...player },
    discovery: 'hidden',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 25,
    group: createTestGroup({
      faction: 'independents',
      fighterPower,
      baseWalkSpeed: 0,
    }),
    ...overrides,
  };
}
function snapshot(): RegionSimulation {
  return {
    travelMode: 'normal',
    partyBaseSpeed: PLAYER_REGION_SPEED,
    activeBattles: [],
    cellId: '0-0',
    nextPoiSequence: 1,
    groupBattles: [],
    playerProfile: { faction: 'player', power: 1, prosperity: 0 },
    size: { width: 1600, height: 1600 },
    currentTime: now,
    partyPosition: { ...player },
    movementTarget: null,
    members: [],
    camp: null,
    scout: { strength: 50, innerRadius: 180, radius: 240, minutesLeft: 5 },
    pois: {
      patrol: target({
        discovery: 'revealed',
        group: createTestGroup({
          baseWalkSpeed: 0,
          detection: { strength: 50, innerRadius: 180, radius: 320 },
          reputation: -50,
        }),
      }),
    },
  };
}
const group = (poi: RegionPoi) => {
  // Все вызовы используют patrol из snapshot(), имеющий detection и group.
  return poi.group!;
};
function reliableSeed() {
  let seed = 0;
  while (true) {
    const rng = createSeededRng(seed);
    if (Array.from({ length: 10 }, () => rng()).every((value) => value > 0.1)) return seed;
    seed++;
  }
}
function reliable(sim: RegionSimulation) {
  // snapshot() создаёт patrol с автоматическим detector; group() возвращает эту же группу.
  group(sim.pois.patrol).detection!.strength = 1000;
  configureGameRng({ mode: 'seeded', seed: reliableSeed() });
}
function tick(sim: RegionSimulation, minutes: number, position: typeof player | null = player) {
  sim.currentTime += minutes * 60_000;
  return advanceGroupAwareness(
    sim.pois,
    minutes,
    sim.currentTime,
    position
      ? { partyPosition: position, playerProfile: sim.playerProfile, travelMode: sim.travelMode }
      : undefined,
  );
}
afterEach(() => configureGameRng({ mode: 'random' }));

describe('Common mobile actors', () => {
  it('uses each employer on both sides of directed relations, including two mercenary groups', () => {
    const hired = (employerFactionId: string) =>
      target({ group: createTestGroup({ faction: 'mercenarys', employerFactionId }) });
    const { west, east, raiders } = createRegionActors({
      west: hired('scavengers'),
      east: hired('raiders'),
      raiders: target({ group: createTestGroup({ faction: 'raiders' }) }),
    });
    expect(resolveActorRelation(west, east, 0)).toBe(-70);
    expect(resolveActorRelation(east, west, 0)).toBe(-60);
    expect(resolveActorRelation(raiders, west, 0)).toBe(-60);
    expect(resolveActorRelation(east, raiders, 0)).toBe(100);
  });

  it('derives player and every mobile target without copying positions or including static places', () => {
    const sim = snapshot();
    sim.pois.caravan = target();
    sim.pois.hub = {
      templateId: 'fixtureHub',
      lifetimeDaysLeft: null,
      position: { x: 20, y: 20 },
      discovery: 'revealed',
      discoveryDifficulty: 0,
    };
    const actors = createRegionActors(sim.pois, sim);
    expect(Object.keys(actors).sort()).toEqual([PLAYER_REGION_ACTOR_ID, 'caravan', 'patrol']);
    expect(actors[PLAYER_REGION_ACTOR_ID]).toEqual({
      id: PLAYER_REGION_ACTOR_ID,
      faction: 'player',
      power: 1,
      prosperity: 0,
      position: player,
      discoveryDifficulty: 25,
    });
    expect(actors.caravan.position).toBe(sim.pois.caravan.position);
    expect(actors[PLAYER_REGION_ACTOR_ID].position).toBe(sim.partyPosition);
    expect(createRegionActors(sim.pois)[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
  });
  it('uses the player reputation only for the player actor and directed faction relations for NPCs', () => {
    const sim = snapshot();
    const actors = createRegionActors(sim.pois, sim);
    const npc = { ...actors.patrol, id: 'caravan', faction: 'independents' };
    expect(resolveActorRelation(actors.patrol, actors[PLAYER_REGION_ACTOR_ID], 75)).toBe(75);
    expect(resolveActorRelation(actors.patrol, npc, 75)).toBe(-100);
    expect(resolveActorRelation(actors.patrol, { ...npc, faction: 'scavengers' }, 75)).toBe(-60);
    expect(resolveActorRelation({ ...npc, faction: 'scavengers' }, actors.patrol, 75)).toBe(-70);
  });
});

describe('Pairwise observation and independent intervals', () => {
  it('keeps the complete movement, player scouting and NPC observation step deterministic across source order', () => {
    const a = snapshot();
    group(a.pois.patrol).baseWalkSpeed = 24;
    group(a.pois.patrol).longTermGoal = { type: 'wander' };
    a.pois.second = structuredClone(a.pois.patrol);
    a.pois.second.position = { x: 120, y: 120 };
    a.pois.target = target({ discoveryDifficulty: 15 });
    const b = structuredClone(a);
    b.pois = Object.fromEntries(Object.entries(b.pois).reverse());
    const run = (sim: RegionSimulation) => {
      configureGameRng({ mode: 'seeded', seed: 812 });
      for (let i = 0; i < 70; i++) stepRegion(sim, 0.1);
      return gameRng();
    };
    const next = run(a);
    expect(run(b)).toBe(next);
    expect(b).toEqual(a);
  });
  it('refreshes only the visible pair while an out-of-range pair retains its old observation', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.npc = target();
    tick(sim, 5);
    const awareness = group(sim.pois.patrol).awareness;
    const npcMemory = structuredClone(awareness.observations.npc);
    sim.pois.npc.position = { x: 1000, y: 1000 };
    tick(sim, 2, { x: 110, y: 100 });
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID].until).toBe(now + 67 * 60_000);
    expect(awareness.observations.npc).toEqual(npcMemory);
  });
  it('waits five active minutes, then observes the known player every two minutes without pausing', () => {
    const sim = snapshot();
    reliable(sim);
    const synchronize = vi.fn((value) => ({ simulation: structuredClone(value) }));
    const instance = new RegionController(sim, synchronize);
    instance.advance(100);
    expect(group(sim.pois.patrol).awareness.searchMinutesLeft).toBe(5);
    instance.togglePause();
    instance.advance(4.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(group(instance.getSimulation().pois.patrol).awareness.observations).toEqual({});
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    const first = group(instance.getSimulation().pois.patrol).awareness.observations[
      PLAYER_REGION_ACTOR_ID
    ];
    expect(first.until).toBe(now + 65 * 60_000);
    expect(group(instance.getSimulation().pois.patrol).awareness.maneuver).toEqual({
      type: 'ordinary',
    });
    instance.advance(1.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(
      group(instance.getSimulation().pois.patrol).awareness.observations[PLAYER_REGION_ACTOR_ID]
        .until,
    ).toBe(now + 65 * 60_000);
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(
      group(instance.getSimulation().pois.patrol).awareness.observations[PLAYER_REGION_ACTOR_ID]
        .until,
    ).toBe(now + 67 * 60_000);
    expect(instance.hud.getState().paused).toBe(false);
    instance.pause();
    expect(synchronize).not.toHaveBeenCalled();
  });
  it('creates independent reactions to the player and an NPC using relation and power axes', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.caravan = target();
    const observer = group(sim.pois.patrol);
    observer.reputation = 100;
    observer.profile = {
      powerLogPoints: [0],
      rows: [
        { reputation: -100, chances: [{ aggression: 100, flee: 0 }] },
        { reputation: 100, chances: [{ aggression: 0, flee: 100 }] },
      ],
    };
    tick(sim, 5);
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID].reaction).toBe('cowardly');
    expect(observer.awareness.observations.caravan.reaction).toBe('aggressive');
    expect(sim.pois.caravan.discovery).toBe('hidden');
    const powerSim = snapshot();
    reliable(powerSim);
    powerSim.pois.weak = target({ fighterPower: 0.5 });
    powerSim.pois.strong = target({ fighterPower: 2 });
    group(powerSim.pois.patrol).profile = {
      powerLogPoints: [-1, 1],
      rows: [
        {
          reputation: 0,
          chances: [
            { aggression: 0, flee: 100 },
            { aggression: 100, flee: 0 },
          ],
        },
      ],
    };
    tick(powerSim, 5, null);
    expect(group(powerSim.pois.patrol).awareness.observations.weak.reaction).toBe('aggressive');
    expect(group(powerSim.pois.patrol).awareness.observations.strong.reaction).toBe('cowardly');
  });
  it('does not accelerate discovery of unknown B after noticing A', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.a = target();
    sim.pois.b = target({ discoveryDifficulty: 10000 });
    const seed = reliableSeed();
    const reference = createSeededRng(seed);
    tick(sim, 5, null);
    const awareness = group(sim.pois.patrol).awareness;
    expect(Object.keys(awareness.observations)).toEqual(['a']);
    expect(awareness.searchMinutesLeft).toBe(5);
    tick(sim, 2, null);
    expect(awareness.searchMinutesLeft).toBe(3);
    expect(awareness.observations.a.until).toBe(now + 67 * 60_000);
    expect(awareness.observations.b).toBeUndefined();
    // В 05: обнаружение A, реакция A, неудача B; в 07: только повторное обнаружение A.
    for (let i = 0; i < 4; i++) reference();
    expect(gameRng()).toBe(reference());
  });
  it('does not double-check a known target when search and observation coincide', () => {
    const sim = snapshot();
    reliable(sim);
    const awareness = group(sim.pois.patrol).awareness;
    awareness.searchMinutesLeft = 2;
    awareness.observations[PLAYER_REGION_ACTOR_ID] = observation();
    const reference = createSeededRng(reliableSeed());
    reference();
    tick(sim, 2);
    expect(gameRng()).toBe(reference());
    expect(awareness.searchMinutesLeft).toBe(5);
  });
  it('keeps observations and deadlines after failure and resets only the due observation timer', () => {
    const sim = snapshot();
    reliable(sim);
    tick(sim, 5);
    const awareness = group(sim.pois.patrol).awareness;
    const previous = structuredClone(awareness.observations[PLAYER_REGION_ACTOR_ID]);
    // reliable() настроил detector патруля, созданного snapshot().
    group(sim.pois.patrol).detection!.strength = 1;
    tick(sim, 2, { x: 120, y: 100 });
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID]).toEqual(previous);
    expect(awareness.searchMinutesLeft).toBe(3);
  });
  it('refreshes advantage from both live headcounts only on successful observation', () => {
    const sim = snapshot();
    reliable(sim);
    const observer = group(sim.pois.patrol);
    observer.priorityWeights = { advantage: 1, prosperity: 0, hostility: 0 };
    observer.headcount = 2;
    const caravan = createTestGroup({ headcount: 2 });
    sim.pois.caravan = target({ group: caravan });
    const score = () => observer.awareness.observations.caravan.priorityScore;
    tick(sim, 5, null);
    expect(score()).toBe(0.5);
    caravan.headcount = 1;
    expect(score()).toBe(0.5);
    tick(sim, 2, null);
    expect(score()).toBe(0.75);
    observer.headcount = 1;
    tick(sim, 2, null);
    expect(score()).toBe(0.5);
  });
  it('extends one pair without rerolling despite changed reputation, power and profile', () => {
    const sim = snapshot();
    reliable(sim);
    tick(sim, 5);
    const observer = group(sim.pois.patrol);
    const reaction = observer.awareness.observations[PLAYER_REGION_ACTOR_ID].reaction;
    observer.reputation = 100;
    observer.profile = REACTION_PROFILES.peaceful;
    observer.headcount = 100;
    tick(sim, 2, { x: 110, y: 100 });
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID]).toMatchObject({
      reaction,
      until: now + 67 * 60_000,
      lastKnownPosition: { x: 110, y: 100 },
    });
  });
  it('ends the old pair before a successful observation at the same deadline and rerolls once', () => {
    const sim = snapshot();
    reliable(sim);
    const observer = group(sim.pois.patrol);
    observer.awareness.observations[PLAYER_REGION_ACTOR_ID] = observation({
      until: now + 2 * 60_000,
    });
    observer.profile = REACTION_PROFILES.peaceful;
    const reference = createSeededRng(reliableSeed());
    reference();
    reference();
    tick(sim, 2);
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID].reaction).toBe('neutral');
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID].until).toBe(now + 62 * 60_000);
    expect(gameRng()).toBe(reference());
  });
  it('expires and deletes only the affected pairs while preserving unrelated memory and movement', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.a = target();
    sim.pois.b = target();
    sim.pois.c = target();
    const awareness = group(sim.pois.patrol).awareness;
    awareness.observations.a = observation({ until: now + 60_000 });
    awareness.observations.b = observation();
    awareness.observations.c = observation();
    group(sim.pois.patrol).longTermGoal = { type: 'wander', waypoint: { x: 400, y: 100 } };
    delete sim.pois.b;
    tick(sim, 1, null);
    expect(Object.keys(awareness.observations)).toEqual(['c']);
    expect(awareness.observations.c.minutesLeft).toBe(1);
    expect(groupDestination(sim.pois.patrol)).toEqual({ x: 400, y: 100 });
    expect(nextGroupAwarenessEvent(sim.pois, sim.currentTime)).toBe(1);
  });
  it('sorts observers and targets by ID independently of source object insertion order', () => {
    const a = snapshot();
    reliable(a);
    a.pois.z = target();
    a.pois.b = structuredClone(a.pois.patrol);
    const b = structuredClone(a);
    b.pois = Object.fromEntries(Object.entries(b.pois).reverse());
    configureGameRng({ mode: 'seeded', seed: 812 });
    tick(a, 5);
    const next = gameRng();
    configureGameRng({ mode: 'seeded', seed: 812 });
    tick(b, 5);
    expect(b.pois).toEqual(a.pois);
    expect(gameRng()).toBe(next);
    expect(group(a.pois.patrol).awareness.observations.patrol).toBeUndefined();
  });
  it.each([49, 50, 51])(
    'uses target difficulty %i in the binary roll at the center',
    (difficulty) => {
      const sim = snapshot();
      sim.pois.npc = target({ discoveryDifficulty: difficulty });
      configureGameRng({ mode: 'seeded', seed: 33 });
      const roll = 50;
      tick(sim, 5, null);
      expect(group(sim.pois.patrol).awareness.observations.npc !== undefined).toBe(
        roll >= difficulty,
      );
    },
  );
  it.each([320, 321])(
    'uses the radius boundary at distance %i and draws nothing outside',
    (distance) => {
      const sim = snapshot();
      sim.partyPosition = { x: 100 + distance, y: 100 };
      configureGameRng({ mode: 'seeded', seed: 44 });
      const reference = createSeededRng(44);
      tick(sim, 5, sim.partyPosition);
      expect(group(sim.pois.patrol).awareness.observations).toEqual({});
      if (distance === 320) reference();
      expect(gameRng()).toBe(reference());
    },
  );
  it('does not inspect static places or observe itself, and leaves no hidden knowledge in player discovery', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.hub = {
      templateId: 'fixtureHub',
      lifetimeDaysLeft: null,
      position: { ...player },
      discovery: 'hidden',
      discoveryDifficulty: 0,
    };
    tick(sim, 5, null);
    expect(group(sim.pois.patrol).awareness.observations).toEqual({});
    expect(sim.pois.hub.discovery).toBe('hidden');
    expect(gameRng()).toBe(createSeededRng(reliableSeed())());
  });
  it.each([3, 60, 3 * 24 * 60])(
    'advances %i minutes of absence without perception rolls',
    (minutes) => {
      const sim = snapshot();
      const awareness = group(sim.pois.patrol).awareness;
      awareness.observations[PLAYER_REGION_ACTOR_ID] = observation();
      configureGameRng({ mode: 'seeded', seed: 44 });
      catchUpGroups(
        testRegionSnapshot(sim.pois, sim.size, now + minutes * 60_000),
        minutes,
        'patrol',
      );
      expect(awareness.observations[PLAYER_REGION_ACTOR_ID] === undefined).toBe(minutes >= 60);
      expect(awareness.searchMinutesLeft).toBeCloseTo(minutes === 3 ? 2 : 5);
      if (minutes === 3)
        expect(awareness.observations[PLAYER_REGION_ACTOR_ID].minutesLeft).toBeCloseTo(1);
      expect(gameRng()).toBe(createSeededRng(44)());
    },
  );
  it('updates independent positions only after a new successful observation', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.npc = target();
    tick(sim, 5, null);
    sim.pois.npc.position = { x: 120, y: 100 };
    // reliable() настроил detector патруля из snapshot().
    group(sim.pois.patrol).detection!.strength = 1;
    tick(sim, 2, null);
    expect(group(sim.pois.patrol).awareness.observations.npc.lastKnownPosition).toEqual(player);
    // Тот же detector не удалялся во время неудачного наблюдения.
    group(sim.pois.patrol).detection!.strength = 1000;
    tick(sim, 2, null);
    expect(group(sim.pois.patrol).awareness.observations.npc.lastKnownPosition).toEqual({
      x: 120,
      y: 100,
    });
  });
  it('uses an NPC observation as the current pursuit without inventing player awareness', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.npc = target({ position: { x: 200, y: 100 } });
    group(sim.pois.patrol).baseWalkSpeed = 24;
    group(sim.pois.patrol).longTermGoal = { type: 'wander', waypoint: { x: 1000, y: 100 } };
    tick(sim, 5, null);
    expect(group(sim.pois.patrol).awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
    stepRegion(sim, 0.1);
    expect(groupDestination(sim.pois.patrol)).toEqual({ x: 200, y: 100 });
  });
});
