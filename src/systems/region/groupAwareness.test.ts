import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';

import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { createRegionActors, resolveActorRelation } from '@/systems/region/actors';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { advanceGroupAwareness, nextGroupAwarenessEvent } from '@/systems/region/groupAwareness';
import { sendGroupToFinish } from '@/systems/region/groupGoal';
import { groupDestination } from '@/systems/region/groupMovement';
import { observeContact } from '@/systems/region/groupObservation';
import * as reactions from '@/systems/region/groupReaction';
import { stepRegion } from '@/systems/region/stepRegion';
import {
  createTestGroup,
  expectMobilePoi,
  testRegionSimulation,
  testRegionSnapshot,
} from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { GroupAlert, RegionGroupSimulation } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';

const now = new Date('2069-05-10T08:00:00').getTime();
const player = { x: 100, y: 100 };
const observation = (until = now + 60 * 60_000): GroupAlert => ({
  priorityScore: 0,
  until,
  lastSeenAt: now,
  lastKnownComposition: { headcount: 1, fighterPower: 1 },
  lastKnownPosition: { ...player },
  ...reactions.scriptedDecision('aggressive'),
});
function target({
  fighterPower = 1,
  ...overrides
}: Partial<RegionPoi & { group: RegionGroupSimulation }> & {
  fighterPower?: number;
} = {}): RegionPoi {
  return {
    position: { ...player },
    discoveryState: 'hidden',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 25,
    ...createTestGroup({
      faction: 'independents',
      fighterPower,
    }),
    ...overrides,
  };
}
const patrolScout = { perception: 120, scouting: 50 };
function snapshot(): RegionSimulation {
  return testRegionSimulation({
    currentTime: now,
    partyPosition: { ...player },
    pois: {
      patrol: target({
        discoveryState: 'revealed',
        ...createTestGroup({
          scout: patrolScout,
          reputation: -50,
        }),
      }),
    },
  });
}
const group = (poi: RegionPoi) => {
  // Все вызовы используют patrol из snapshot(), имеющий scout и group.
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
  group(sim.pois.patrol).scout = { ...patrolScout, scouting: 1000 };
  configureGameRng({ mode: 'seeded', seed: reliableSeed() });
}
function tick(sim: RegionSimulation, minutes: number, position: typeof player | null = player) {
  sim.currentTime += minutes * 60_000;
  return advanceGroupAwareness(sim, minutes, sim.currentTime, {
    player: position
      ? { partyPosition: position, playerProfile: sim.playerProfile, travelMode: sim.travelMode }
      : undefined,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Common mobile actors', () => {
  it('uses each employer on both sides of directed relations, including two mercenary groups', () => {
    const hired = (employerFactionId: string) =>
      target(createTestGroup({ faction: 'mercenarys', employerFactionId }));
    const { west, east, raiders } = createRegionActors({
      west: hired('scavengers'),
      east: hired('raiders'),
      raiders: target(createTestGroup({ faction: 'raiders' })),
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
      discoveryState: 'revealed',
      discoveryDifficulty: 0,
    };
    const actors = createRegionActors(sim.pois, sim);
    expect(Object.keys(actors).sort()).toEqual([PLAYER_REGION_ACTOR_ID, 'caravan', 'patrol']);
    expect(actors[PLAYER_REGION_ACTOR_ID]).toEqual({
      id: PLAYER_REGION_ACTOR_ID,
      faction: 'player',
      headcount: 1,
      fighterPower: 1,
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

describe('Window decisions in the shared scouting step', () => {
  beforeEach(() => {
    vi.spyOn(reactions, 'rollWindowContact');
  });

  it('finishes detection for all pairs before choosing actions and pursues only the best attack', () => {
    const sim = snapshot();
    const patrol = group(sim.pois.patrol);
    patrol.reputation = -100;
    patrol.groupReactionRules = { attack: { max: 100 } };
    sim.pois.caravan = target(
      createTestGroup({
        faction: 'independents',
        fighterPower: 0.25,
        scout: patrolScout,
        groupReactionRules: { avoid: { max: 100 } },
      }),
    );
    configureGameRng({ mode: 'seeded', seed: 7 });
    tick(sim, 5, { x: 220, y: 100 });
    const caravan = group(sim.pois.caravan).awareness;
    // После четырёх проверок видимости пятый бросок (52%) нейтрален при r = 0.
    expect(caravan.observations.$player).toMatchObject({ intent: 'neutral', action: 'neutral' });
    expect(caravan.observations.patrol).toMatchObject({
      intent: 'hostile',
      action: 'avoid',
      threat: 'pursuit',
    });
    expect(caravan.maneuver).toMatchObject({ type: 'flee', task: 'evade' });
    expect(patrol.awareness.observations).toMatchObject({
      $player: { intent: 'hostile', action: 'attack' },
      caravan: { intent: 'hostile', action: 'attack' },
    });
    expect(patrol.awareness.maneuver).toEqual({
      type: 'pursue',
      targetId: 'caravan',
      task: 'moveToLastKnown',
    });
    const next = createSeededRng(7);
    // Четыре обнаружения, четыре намерения, три враждебных действия.
    for (let i = 0; i < 11; i++) next();
    expect(gameRng()).toBe(next());
  });

  it('keeps only an active truce when a scene changes the decision or renews contact', () => {
    const sim = snapshot();
    const patrol = group(sim.pois.patrol);
    const party = createRegionActors(sim.pois, sim)[PLAYER_REGION_ACTOR_ID];
    const ignoreUntil = now + 15 * 60_000;
    const previous: GroupAlert = {
      ...observation(),
      intent: 'neutral',
      action: 'neutral',
      chaseResponse: 'stay',
      ignoreUntil,
    };
    const before = observeContact(patrol, party, 0, ignoreUntil - 1, previous, {
      reaction: 'aggressive',
    });
    expect(before).toMatchObject({ intent: 'neutral', action: 'attack', ignoreUntil });
    expect(before.chaseResponse).toBeUndefined();
    expect(observeContact(patrol, party, 0, ignoreUntil, before).ignoreUntil).toBeUndefined();
    expect(observeContact(patrol, party, 0, ignoreUntil + 1, before).ignoreUntil).toBeUndefined();
    expect(reactions.rollWindowContact).not.toHaveBeenCalled();
  });

  it('retains the single chase decision across failures and refreshes, then forgets it on expiry', () => {
    const sim = snapshot();
    const patrol = group(sim.pois.patrol);
    patrol.reputation = 0;
    const { observations } = patrol.awareness;
    configureGameRng({ mode: 'seeded', seed: 2 });
    tick(sim, 5, { x: 220, y: 100 });
    const first = observations.$player;
    expect(first.intent).toBe('neutral');
    assert(first.action === 'neutral');
    expect(first.chaseResponse).toBeUndefined();
    first.chaseResponse = 'flee';
    first.threat = 'proximity';
    patrol.reputation = 100;
    sim.playerProfile.fighterPower = 4;
    patrol.scout = { ...patrolScout, scouting: 0 };
    tick(sim, 1);
    expect(observations.$player).toBe(first);
    expect(first.lostSight).toBe(true);
    patrol.scout = { ...patrolScout, scouting: 1000 };
    const moved = { x: 120, y: 120 };
    tick(sim, 2, moved);
    expect(observations.$player.lostSight).toBeUndefined();
    expect(observations.$player).toMatchObject({
      intent: 'neutral',
      action: 'neutral',
      chaseResponse: 'flee',
      threat: 'proximity',
      lastKnownComposition: { headcount: 1, fighterPower: 4 },
      lastKnownPosition: moved,
      lastSeenAt: sim.currentTime,
      until: sim.currentTime + 60 * 60_000,
    });
    expect(observations.$player.priorityScore).not.toBe(first.priorityScore);
    expect(reactions.rollWindowContact).toHaveBeenCalledTimes(1);
    const expiry = observations.$player.until;
    advanceGroupAwareness(sim, 2, expiry, { player: sim });
    advanceGroupAwareness(sim, 0, expiry, { player: sim });
    expect(observations.$player).toMatchObject({
      intent: 'sympathetic',
      action: 'neutral',
    });
    expect(observations.$player.chaseResponse).toBeUndefined();
    expect(observations.$player.threat).toBeUndefined();
    expect(reactions.rollWindowContact).toHaveBeenCalledTimes(2);
    const next = createSeededRng(2);
    // Три проверки видимости до истечения, ещё одна на границе и два намерения.
    for (let i = 0; i < 6; i++) next();
    expect(gameRng()).toBe(next());
  });
});

describe('Pairwise observation and independent intervals', () => {
  it('remembers the last seen composition until a new successful observation', () => {
    const sim = snapshot();
    sim.pois.caravan = target({ ...createTestGroup({ headcount: 3, fighterPower: 2.5 }) });
    reliable(sim);
    tick(sim, 5);
    const seen = group(sim.pois.patrol).awareness.observations;
    expect(seen.$player.lastKnownComposition).toEqual({ headcount: 1, fighterPower: 1 });
    const previous = seen.caravan;
    group(sim.pois.caravan).headcount = 2;
    sim.pois.caravan.discoveryDifficulty = 1001;
    tick(sim, 1);
    expect(seen.caravan).toBe(previous);
    expect(previous.lastKnownComposition).toEqual({ headcount: 3, fighterPower: 2.5 });
    sim.pois.caravan.discoveryDifficulty = 0;
    tick(sim, 2);
    expect(seen.caravan.lastKnownComposition).toEqual({ headcount: 2, fighterPower: 2.5 });
    expect(seen.caravan.action).toBe(previous.action);
  });

  it('can start a new pursuit on the way out without losing the exit', () => {
    const sim = snapshot();
    reliable(sim);
    const patrol = expectMobilePoi(sim, 'patrol');
    const finish = { type: 'point', position: { x: 100, y: 1200 } } as const;
    sendGroupToFinish(patrol.group, finish);
    expect(groupDestination(patrol, sim)).toEqual(finish.position);
    sim.pois.npc = target({ discoveryDifficulty: 0, position: { x: 210, y: 100 } });
    tick(sim, 5, null);
    expect(patrol.group.awareness.maneuver).toMatchObject({ type: 'pursue', targetId: 'npc' });
    expect(groupDestination(patrol, sim)).toEqual(sim.pois.npc.position);
    expect(patrol.group.longTermGoal).toEqual({ type: 'route', stops: [], finish });
  });

  it('matches active and background observations between clock marks', () => {
    const sim = snapshot();
    sim.currentTime = now + 4 * 60_000 + 37_123;
    sim.partyPosition = { x: 1500, y: 1500 };
    sim.pois.npc = target({ discoveryDifficulty: 0, position: { x: 210, y: 100 } });
    const closed = structuredClone(sim);
    reliable(sim);
    const observations = group(sim.pois.patrol).awareness.observations;
    stepRegion(sim, 2);
    expect(observations.npc.lastSeenAt).toBe(now + 5 * 60_000);
    stepRegion(sim, 2);
    expect(observations.npc.lastSeenAt).toBe(now + 6 * 60_000);
    expect(observations.npc.intent).toBe('hostile');
    const next = gameRng();

    reliable(closed);
    catchUpGroups(
      testRegionSnapshot(closed.pois, closed.size, sim.currentTime),
      (sim.currentTime - closed.currentTime) / 60_000,
    );
    expect(group(closed.pois.patrol).awareness.observations).toEqual(observations);
    expect(gameRng()).toBe(next);
  });

  it('keeps the complete movement, player scouting and NPC observation step deterministic across source order', () => {
    const a = snapshot();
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
    tick(sim, 1, { x: 110, y: 100 });
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID].until).toBe(now + 66 * 60_000);
    expect(awareness.observations.npc).toEqual(npcMemory);
  });
  it('searches at 08:05, then rechecks the player at 08:06 without pausing', () => {
    const sim = snapshot();
    sim.partyPosition = { x: 210, y: 100 };
    reliable(sim);
    const synchronize = vi.fn((value) => ({ simulation: structuredClone(value) }));
    const instance = new RegionController(sim, synchronize);
    instance.advance(100);
    expect(instance.getSimulation().currentTime).toBe(now);
    instance.togglePause();
    instance.advance(4.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(group(instance.getSimulation().pois.patrol).awareness.observations).toEqual({});
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    const first = group(instance.getSimulation().pois.patrol).awareness.observations[
      PLAYER_REGION_ACTOR_ID
    ];
    expect(first.until).toBe(now + 65 * 60_000);
    expect(group(instance.getSimulation().pois.patrol).awareness.maneuver).toEqual({
      type: 'pursue',
      targetId: PLAYER_REGION_ACTOR_ID,
      task: 'moveToLastKnown',
    });
    instance.advance(0.9 / GAME_MINUTES_PER_REAL_SECOND);
    expect(
      group(instance.getSimulation().pois.patrol).awareness.observations[PLAYER_REGION_ACTOR_ID]
        .until,
    ).toBe(now + 65 * 60_000);
    instance.advance(0.1 / GAME_MINUTES_PER_REAL_SECOND);
    expect(
      group(instance.getSimulation().pois.patrol).awareness.observations[PLAYER_REGION_ACTOR_ID]
        .until,
    ).toBe(now + 66 * 60_000);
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
    observer.groupReactionRules = { attack: { max: 100 } };
    tick(sim, 5);
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID].action).toBe('neutral');
    expect(observer.awareness.observations.caravan.action).toBe('attack');
    expect(sim.pois.caravan.discoveryState).toBe('hidden');
    const powerSim = snapshot();
    reliable(powerSim);
    powerSim.pois.weak = target({ fighterPower: 0.5 });
    powerSim.pois.strong = target({ fighterPower: 2 });
    group(powerSim.pois.patrol).groupReactionRules = {
      attack: { max: 100, from: 60, slope: 10 },
      avoid: { max: 100, to: 40, slope: 10 },
    };
    tick(powerSim, 5, null);
    expect(group(powerSim.pois.patrol).awareness.observations.weak.action).toBe('attack');
    expect(group(powerSim.pois.patrol).awareness.observations.strong.action).toBe('avoid');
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
    expect(nextGroupAwarenessEvent(sim.pois, sim.currentTime)).toBe(1);
    tick(sim, 1, null);
    expect(nextGroupAwarenessEvent(sim.pois, sim.currentTime)).toBe(2);
    expect(awareness.observations.a.until).toBe(now + 66 * 60_000);
    expect(awareness.observations.b).toBeUndefined();
    // В 08:05 два поиска, намерение и действие по A. В 08:06 проверяем только A.
    for (let i = 0; i < 5; i++) reference();
    expect(gameRng()).toBe(reference());
  });
  it('does not recheck a known target on a search-only mark', () => {
    const sim = snapshot();
    reliable(sim);
    const { observations } = group(sim.pois.patrol).awareness;
    observations[PLAYER_REGION_ACTOR_ID] = observation();
    sim.currentTime = now + 4 * 60_000;
    tick(sim, 1);
    expect(observations[PLAYER_REGION_ACTOR_ID].lastSeenAt).toBe(now);
    expect(gameRng()).toBe(createSeededRng(reliableSeed())());
  });
  it('does not double-check a known target when search and observation coincide', () => {
    const sim = snapshot();
    reliable(sim);
    const awareness = group(sim.pois.patrol).awareness;
    sim.currentTime = now + 8 * 60_000;
    awareness.observations[PLAYER_REGION_ACTOR_ID] = observation();
    const reference = createSeededRng(reliableSeed());
    reference();
    tick(sim, 2);
    expect(gameRng()).toBe(reference());
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID].lastSeenAt).toBe(now + 10 * 60_000);
  });
  it('keeps observations and deadlines after failure until the next even minute', () => {
    const sim = snapshot();
    reliable(sim);
    tick(sim, 5);
    const awareness = group(sim.pois.patrol).awareness;
    const previous = structuredClone(awareness.observations[PLAYER_REGION_ACTOR_ID]);
    group(sim.pois.patrol).scout = { ...patrolScout, scouting: 1 };
    tick(sim, 1, { x: 120, y: 100 });
    expect(awareness.observations[PLAYER_REGION_ACTOR_ID]).toEqual({
      ...previous,
      lostSight: true,
    });
    expect(nextGroupAwarenessEvent(sim.pois, sim.currentTime)).toBe(2);
  });
  it('refreshes advantage from both live headcounts only on successful observation', () => {
    const sim = snapshot();
    reliable(sim);
    const observer = group(sim.pois.patrol);
    observer.priorityWeights = { advantage: 1, prosperity: 0, hostility: 0 };
    observer.headcount = 2;
    const caravan = createTestGroup({ headcount: 2 });
    sim.pois.caravan = target(caravan);
    const score = () => observer.awareness.observations.caravan.priorityScore;
    tick(sim, 5, null);
    expect(score()).toBe(0.5);
    caravan.group.headcount = 1;
    expect(score()).toBe(0.5);
    tick(sim, 1, null);
    expect(score()).toBe(0.75);
    observer.headcount = 1;
    tick(sim, 2, null);
    expect(score()).toBe(0.5);
  });
  it('keeps the original decision when reputation, power or reaction rules change', () => {
    const sim = snapshot();
    reliable(sim);
    tick(sim, 5);
    const observer = group(sim.pois.patrol);
    const action = observer.awareness.observations[PLAYER_REGION_ACTOR_ID].action;
    observer.reputation = 100;
    observer.groupReactionRules = {};
    observer.headcount = 100;
    tick(sim, 1, { x: 110, y: 100 });
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID]).toMatchObject({
      action,
      until: now + 66 * 60_000,
      lastKnownComposition: { headcount: 1, fighterPower: 1 },
      lastKnownPosition: { x: 110, y: 100 },
    });
  });
  it('ends the old pair before a successful observation at the same deadline and rerolls once', () => {
    const sim = snapshot();
    reliable(sim);
    const observer = group(sim.pois.patrol);
    observer.awareness.observations[PLAYER_REGION_ACTOR_ID] = observation(now + 2 * 60_000);
    observer.groupReactionRules = {};
    observer.reputation = 100;
    const reference = createSeededRng(reliableSeed());
    reference();
    reference();
    tick(sim, 2);
    expect(observer.awareness.observations[PLAYER_REGION_ACTOR_ID].action).toBe('neutral');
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
    awareness.observations.a = observation(now + 60_000);
    awareness.observations.b = observation();
    awareness.observations.c = observation();
    group(sim.pois.patrol).longTermGoal = { type: 'wander', waypoint: { x: 400, y: 100 } };
    delete sim.pois.b;
    tick(sim, 1, null);
    expect(Object.keys(awareness.observations)).toEqual(['c']);
    expect(awareness.observations.c).toEqual(observation());
    expect(groupDestination(expectMobilePoi(sim, 'patrol'), sim)).toEqual({
      x: 400,
      y: 100,
    });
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
  it.each([310, 311])(
    'uses the radius boundary at distance %i and draws nothing outside',
    (distance) => {
      const sim = snapshot();
      sim.partyPosition = { x: 100 + distance, y: 100 };
      configureGameRng({ mode: 'seeded', seed: 44 });
      const reference = createSeededRng(44);
      tick(sim, 5, sim.partyPosition);
      expect(group(sim.pois.patrol).awareness.observations).toEqual({});
      if (distance === 310) reference();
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
      discoveryState: 'hidden',
      discoveryDifficulty: 0,
    };
    tick(sim, 5, null);
    expect(group(sim.pois.patrol).awareness.observations).toEqual({});
    expect(sim.pois.hub.discoveryState).toBe('hidden');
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
      if (minutes === 3)
        expect(awareness.observations[PLAYER_REGION_ACTOR_ID].lastSeenAt).toBe(now);
      expect(gameRng()).toBe(createSeededRng(44)());
    },
  );
  it('updates independent positions only after a new successful observation', () => {
    const sim = snapshot();
    reliable(sim);
    sim.pois.npc = target();
    tick(sim, 5, null);
    sim.pois.npc.position = { x: 120, y: 100 };
    group(sim.pois.patrol).scout = { ...patrolScout, scouting: 1 };
    tick(sim, 1, null);
    expect(group(sim.pois.patrol).awareness.observations.npc.lastKnownPosition).toEqual(player);
    group(sim.pois.patrol).scout = { ...patrolScout, scouting: 1000 };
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
    group(sim.pois.patrol).longTermGoal = { type: 'wander', waypoint: { x: 1000, y: 100 } };
    tick(sim, 5, null);
    expect(group(sim.pois.patrol).awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
    stepRegion(sim, 0.1);
    expect(groupDestination(expectMobilePoi(sim, 'patrol'), sim)).toEqual({
      x: 200,
      y: 100,
    });
  });
});
