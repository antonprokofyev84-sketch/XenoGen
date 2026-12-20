import { afterEach, describe, expect, it } from 'vitest';

import { REACTION_PROFILES } from '@/data/initial/reactionProfiles';
import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  NPC_PACE_SPEED,
  PLAYER_BASE_SPEED,
  PLAYER_REGION_SPEED,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import {
  battleContact,
  nextGroupContacts,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { GroupReaction } from '@/types/groupReaction.types';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';

const defaultGroupSpeed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
const size = { width: 1600, height: 1600 };
function group(x: number, power = 1, speed = 24): RegionPoi {
  return {
    position: { x, y: 800 },
    discovery: 'hidden',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 100,
    group: createTestGroup({
      fighterPower: power,
      baseWalkSpeed: speed,
      detection: { strength: 1000, innerRadius: 1, radius: 1 },
    }),
  };
}
function observe(
  pois: Record<string, RegionPoi>,
  from: string,
  to: string,
  reaction: GroupReaction = 'aggressive',
) {
  // group() initializes awareness for each test participant.
  const group = pois[from].group!;
  group.awareness.observations[to] = {
    priorityScore: 0,
    lastSeenAt: 0,
    lastKnownPosition: { ...pois[to].position },
    reaction,
    until: 60 * 60000,
    minutesLeft: 2,
  };
  if (reaction === 'aggressive') {
    // Эти сценарии геометрии контакта используют обычный ход после порога погони.
    group.stamina = group.maxStamina * 0.2;
    group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: to };
  }
  if (reaction === 'cowardly') group.awareness.maneuver = { type: 'flee', task: 'evade' };
}
function snapshot(pois: Record<string, RegionPoi>): RegionSimulation {
  return {
    travelMode: 'normal',
    partyBaseSpeed: PLAYER_REGION_SPEED,
    size,
    pois,
    activeBattles: [],
    cellId: '0-0',
    nextPoiSequence: 1,
    groupBattles: [],
    playerProfile: { faction: 'player', power: 1, prosperity: 0 },
    currentTime: 0,
    partyPosition: { x: 50, y: 50 },
    movementTarget: null,
    camp: null,
    members: [],
    scout: { strength: 0, innerRadius: 1, radius: 1, minutesLeft: 5 },
  };
}
function advance(sim: RegionSimulation, minutes: number) {
  let remaining = minutes;
  while (remaining > 1e-9) {
    let budget = Math.min(0.1, remaining);
    remaining -= budget;
    while (budget > 1e-9) budget -= stepRegion(sim, budget).minutes;
  }
}
afterEach(() => configureGameRng({ mode: 'random' }));

const runSpeed = defaultGroupSpeed * NPC_PACE_SPEED.run;
function withReinforcement(delay: number, seed = 13, time = 0) {
  configureGameRng({ mode: 'seeded', seed });
  const c = group(600 + REGION_POI_CONTACT_DISTANCE + delay * runSpeed);
  const sim = snapshot({ a: group(600), b: group(600), c });
  sim.currentTime = time;
  startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], time);
  const [battle] = sim.activeBattles;
  orderBattleAssist(sim, 'c', battle, 1);
  return { sim, battle, c };
}

describe('Reinforcements on the way to an active battle', () => {
  it.each([-1, 0, 1])('resolves arrival %i ms relative to the volley', (offset) => {
    const delay = 5 + offset / 60_000;
    const { sim, c } = withReinforcement(delay);
    advance(sim, 5);
    // A уничтожает B. Если C успел, его ответный залп уничтожает A.
    const timely = offset <= 0;
    expect(sim.groupBattles).toMatchObject([
      {
        time: 300_000,
        winnerIds: timely ? ['c'] : ['a'],
        loserIds: timely ? ['b', 'a'] : ['b'],
      },
    ]);
    expect(sim.activeBattles).toEqual([]);
    expect(c.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(c.group?.stamina).toBeCloseTo(100 - Math.min(5, delay), 9);
    const expectedX = timely ? 600 : 600 + REGION_POI_CONTACT_DISTANCE + runSpeed / 60_000;
    expect(c.position.x).toBeCloseTo(expectedX, 7);
    advance(sim, 0.1);
    expect(c.position.x).toBeCloseTo(expectedX, 7);
  });

  it('joins after an empty volley without changing its deadline or rolling new conditions', () => {
    const { sim, battle, c } = withReinforcement(5.01, 8);
    advance(sim, 5);
    expect(battle.sides[1]).toHaveLength(1);
    expect(c.group?.awareness.maneuver.type).toBe('assist');
    const before = structuredClone(battle);
    advance(sim, 0.01);
    before.sides[1].push({ poiId: 'c', initialHeadcount: 1, damageTaken: 0 });
    expect(battle).toEqual(before);
    expect(battle.nextTickAt).toBe(600_000);
    const expected = createSeededRng(8);
    for (let i = 0; i < 4; i++) expected();
    expect(gameRng()).toBe(expected());
  });

  it.each([false, true])(
    'admits both sides and multiple allies in stable ID order (reverse %s)',
    (reverse) => {
      const { sim, battle, c } = withReinforcement(0);
      sim.pois.d = group(680);
      sim.pois.e = group(600);
      if (reverse) sim.pois = Object.fromEntries(Object.entries(sim.pois).reverse());
      // На начало подхода у B остался дробный урон, у D из трёх бойцов осталось двое.
      battle.sides[1][0].damageTaken = 0.5;
      sim.pois.d.group = createTestGroup({ headcount: 2, maxHeadcount: 3 });
      orderBattleAssist(sim, 'e', battle, 0);
      orderBattleAssist(sim, 'd', battle, 0, { supportRadius: 80, targetPoiId: 'a' });
      orderBattleAssist(sim, 'a', battle, 1);
      expect(battle.decisions).toEqual({ c: 'assist', e: 'assist', d: 'assist' });
      expect(sim.pois.a.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
      expect(stepRegion(sim, 0.1).minutes).toBe(0);
      expect(battle.sides).toEqual([
        [
          { poiId: 'a', initialHeadcount: 1, damageTaken: 0 },
          { poiId: 'd', initialHeadcount: 2, damageTaken: 0 },
          { poiId: 'e', initialHeadcount: 1, damageTaken: 0 },
        ],
        [
          { poiId: 'b', initialHeadcount: 1, damageTaken: 0.5 },
          { poiId: 'c', initialHeadcount: 1, damageTaken: 0 },
        ],
      ]);
      expect(c.position).toEqual(battle.position);
      expect(sim.pois.d.position).toEqual(battle.position);
      expect(stepRegion(sim, 0.1).minutes).toBe(0.1);
      expect(battle.sides.flat()).toHaveLength(5);
      const expected = createSeededRng(13);
      expected();
      expect(gameRng()).toBe(expected());
    },
  );

  it.each([1, 2])('prioritizes interception after %i minutes over joining at minute 2', (time) => {
    const { sim, battle, c } = withReinforcement(2);
    sim.pois.d = group(
      c.position.x - REGION_POI_CONTACT_DISTANCE - time * (runSpeed + defaultGroupSpeed),
    );
    observe(sim.pois, 'd', 'c');
    advance(sim, 2);
    expect(sim.activeBattles).toHaveLength(2);
    expect(battle.sides[1]).toHaveLength(1);
    expect(sim.activeBattles[1]).toMatchObject({
      initiatorId: 'd',
      nextTickAt: (time + 5) * 60_000,
      sides: [[{ poiId: 'c' }], [{ poiId: 'd' }]],
    });
    expect(c.group?.stamina).toBeCloseTo(100 - time);
    expect(c.group?.awareness.maneuver.type).toBe('ordinary');
  });

  it('stops pursuit of an arriving reinforcement while keeping unrelated observations', () => {
    const { sim } = withReinforcement(1);
    sim.pois.d = group(1200);
    observe(sim.pois, 'd', 'c');
    observe(sim.pois, 'd', 'a', 'neutral');
    advance(sim, 1);
    expect(sim.pois.d.group?.awareness).toMatchObject({
      maneuver: { type: 'ordinary' },
      observations: { a: { reaction: 'neutral' } },
    });
  });

  it('updates memory on the way without replacing the assist with a pursuit', () => {
    const { sim, c, battle } = withReinforcement(2);
    // У C плановая разведка через минуту, когда он проходит рядом с D.
    const escort = c.group!;
    escort.awareness.searchMinutesLeft = 1;
    escort.profile = REACTION_PROFILES.fixtureAggressive;
    sim.pois.d = group(c.position.x - runSpeed, 1, 0);
    advance(sim, 1);
    expect(escort.awareness.observations.d.reaction).toBe('aggressive');
    expect(escort.awareness.maneuver.type).toBe('assist');
    advance(sim, 1);
    expect(battle.sides[1]).toHaveLength(2);
    expect(escort.awareness.observations.d.reaction).toBe('aggressive');
    expect(escort.awareness.maneuver.type).toBe('ordinary');
  });

  it.each([8, 13])(
    'resolves arrival, volley and reinforcement at midnight in both modes (seed %i)',
    (seed) => {
      const start = new Date('2069-05-10T23:55:00').getTime();
      const { sim, c } = withReinforcement(5, seed, start);
      // C создан в withReinforcement как мобильный POI с одним бойцом.
      c.group = { ...c.group!, maxHeadcount: 2 };
      const closed = structuredClone(sim);
      advance(sim, 5);
      const next = gameRng();

      configureGameRng({ mode: 'seeded', seed });
      gameRng(); // Условия уже зафиксированы в копии активного боя.
      closed.currentTime = start + 300_000;
      expect(catchUpGroups(closed, 5)).toEqual(sim.groupBattles);
      expect(closed.activeBattles).toEqual(sim.activeBattles);
      expect(closed.pois.c).toEqual(c);
      expect(gameRng()).toBe(next);
      // С seed 8 бой продолжается, с seed 13 C победил и успел получить пополнение.
      expect(c.group.headcount).toBe(seed === 8 ? 1 : 2);
      expect(c.group.stamina).toBeCloseTo(95);
    },
  );

  it.each([
    { seed: 3, attackers: 6, winner: 'a' },
    { seed: 13, attackers: 1, winner: 'c' },
  ])(
    'stops travel when the target joins on the final volley (winner $winner)',
    ({ seed, attackers, winner }) => {
      configureGameRng({ mode: 'seeded', seed });
      const a = { ...group(600), group: createTestGroup({ headcount: attackers }) };
      const c = group(600 + REGION_POI_CONTACT_DISTANCE + 5 * runSpeed);
      const sim = snapshot({ a, b: group(600), c });
      startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], 0);
      orderBattleAssist(sim, 'c', sim.activeBattles[0], 1);
      sim.movementTarget = { type: 'poi', poiId: 'c' };
      expect(stepRegion(sim, 5).event).toEqual({ type: 'targetLost', poiId: 'c' });
      expect(sim.movementTarget).toBeNull();
      expect(sim.groupBattles).toMatchObject([{ winnerIds: [winner] }]);
      expect(sim.activeBattles).toEqual([]);
      expect(sim.pois.c !== undefined).toBe(winner === 'c');
    },
  );

  it.each([0, 1])('keeps a speaker out of battle even with %i minutes left to arrival', (delay) => {
    const { sim, c, battle } = withReinforcement(delay);
    const position = { ...c.position };
    sim.currentTime = 2 * 60_000;
    expect(catchUpGroups(sim, 2, 'c')).toEqual([]);
    expect(c.position).toEqual(position);
    expect(c.group?.awareness.maneuver.type).toBe('assist');
    expect(battle.sides[1]).toHaveLength(1);
    advance(sim, 1);
    expect(battle.sides[1]).toHaveLength(2);
    expect(c.group?.stamina).toBeCloseTo(100 - delay);
  });

  it('reports the task only for identified groups without revealing the target', () => {
    const { sim, c } = withReinforcement(1);
    const display = () => regionPoiPresentation(sim.pois, sim.activeBattles);
    c.discovery = 'unknown';
    expect(display().medallions[0]).not.toHaveProperty('maneuver');
    c.discovery = 'revealed';
    expect(display().medallions[0]).toMatchObject({
      maneuver: 'assist',
      activity: 'Moving to assist',
      pace: 'run',
    });
    expect(display().battles).toEqual([]);
  });
});

describe('NPC contact and active battles', () => {
  it.each([0, 0.05])(
    'counts the approach up to combat even with a pause at %s minutes',
    (pause) => {
      configureGameRng({ mode: 'seeded', seed: 812 });
      const sim = snapshot({
        a: group(600, 2),
        b: group(600 + REGION_POI_CONTACT_DISTANCE + defaultGroupSpeed * 0.1, 1, 0),
      });
      observe(sim.pois, 'a', 'b');
      advance(sim, pause);
      advance(sim, 0.1 - pause);
      expect(sim.activeBattles).toHaveLength(1);
      advance(sim, 1);
      expect(sim.pois.a.group?.awareness.searchMinutesLeft).toBeCloseTo(4.9);
      expect(sim.pois.b.group?.awareness.searchMinutesLeft).toBeCloseTo(4.9);
      expect(sim.pois.a.group?.awareness.observations.b.minutesLeft).toBeCloseTo(1.9);
    },
  );

  it('defers a search due at contact until the winner is free', () => {
    configureGameRng({ mode: 'seeded', seed: 13 });
    const sim = snapshot({
      a: group(600, 3),
      b: group(600 + REGION_POI_CONTACT_DISTANCE + defaultGroupSpeed * 0.1, 1, 0),
    });
    observe(sim.pois, 'a', 'b');
    // group() создаёт наблюдателя с автоматическим обнаружением.
    const { awareness } = sim.pois.a.group!;
    awareness.searchMinutesLeft = 0.1;
    advance(sim, 0.1);
    expect(sim.activeBattles).toHaveLength(1);
    expect(awareness.searchMinutesLeft).toBeCloseTo(0);
    advance(sim, 5);
    expect(sim.groupBattles).toMatchObject([{ winnerIds: ['a'] }]);
    expect(awareness.searchMinutesLeft).toBeCloseTo(0);
    advance(sim, 0.1);
    expect(awareness.searchMinutesLeft).toBeCloseTo(4.9);
  });

  it('preserves a simultaneous recheck and expiry for bystanders to a battle', () => {
    const run = (fight: boolean) => {
      configureGameRng({ mode: 'seeded', seed: 812 });
      const sim = snapshot({
        a: group(600, 2),
        b: group(600 + REGION_POI_CONTACT_DISTANCE + defaultGroupSpeed * 0.1, 1, 0),
        c: group(1100),
        d: group(1100, 1, 0),
      });
      observe(sim.pois, 'c', 'd', 'neutral');
      // group() initializes a detector for every actor.
      const observer = sim.pois.c.group!;
      observer.awareness.observations.d.until = 6000;
      observer.awareness.observations.d.minutesLeft = 0.1;
      sim.pois.d.discoveryDifficulty = 0;
      if (fight) observe(sim.pois, 'a', 'b');
      else gameRng(); // В контрольном прогоне пропускаем бросок условий боя.
      stepRegion(sim, 0.1);
      expect(sim.activeBattles).toHaveLength(fight ? 1 : 0);
      return [observer.awareness.observations.d, gameRng()];
    };
    const control = run(false);
    expect(control[0]).toBeDefined();
    expect(run(true)).toEqual(control);
  });
  it('starts once at zero distance and keeps both participants until the first due tick', () => {
    configureGameRng({ mode: 'seeded', seed: 13 });
    const sim = snapshot({ a: group(600, 3), b: group(600, 1, 0) });
    observe(sim.pois, 'a', 'b');
    expect(stepRegion(sim, 0.1).minutes).toBe(0);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois.b).toBeDefined();
    expect(stepRegion(sim, 4.9).minutes).toBeCloseTo(4.9);
    expect(sim.groupBattles).toEqual([]);
    expect(stepRegion(sim, 1).minutes).toBeCloseTo(0.1);
    expect(sim.activeBattles).toEqual([]);
    expect(sim.groupBattles).toEqual([
      { winnerIds: ['a'], loserIds: ['b'], time: 300000, position: { x: 600, y: 800 } },
    ]);
    expect(sim.pois.b).toBeUndefined();
    expect(sim.pois.a.discovery).toBe('hidden');
    advance(sim, 1);
    expect(sim.groupBattles).toHaveLength(1);
  });
  it.each([
    ['a', 'b'],
    ['b', 'a'],
  ])('keeps %s as initiator when pursuing %s regardless of POI insertion order', (from, to) => {
    const run = (pois: Record<string, RegionPoi>) => {
      configureGameRng({ mode: 'seeded', seed: 812 });
      const sim = snapshot(pois);
      observe(sim.pois, from, to);
      stepRegion(sim, 0.1);
      return sim.activeBattles;
    };
    const battles = run({ a: group(600), b: group(610) });
    expect(battles).toMatchObject([
      { id: '["a","b"]', initiatorId: from, sides: [[{ poiId: 'a' }], [{ poiId: 'b' }]] },
    ]);
    expect(run({ b: group(610), a: group(600) })).toEqual(battles);
  });
  it.each([0, 1])('uses one conditions roll for mutual aggression with seed %i', (seed) => {
    configureGameRng({ mode: 'seeded', seed });
    const sim = snapshot({ b: group(700), a: group(600) });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'b', 'a');
    const reference = createSeededRng(seed);
    reference();
    advance(sim, 5);
    expect(sim.activeBattles).toMatchObject([
      {
        position: { x: 650, y: 800 },
        initiatorId: null,
        sides: [[{ poiId: 'a' }], [{ poiId: 'b' }]],
      },
    ]);
    expect(sim.pois.a.position).toEqual(sim.pois.b.position);
    expect(sim.groupBattles).toEqual([]);
    expect(gameRng()).toBe(reference());
  });
  it.each([1, 4] as const)('detects a crossing at speed ×%i without stopping the map', (speed) => {
    configureGameRng({ mode: 'seeded', seed: 26 });
    const sim = snapshot({ a: group(600, 2, 100), b: group(700, 1, 100) });
    observe(sim.pois, 'a', 'b');
    // group() initializes the mobile actor.
    sim.pois.b.group!.longTermGoal = { type: 'wander', waypoint: { x: 100, y: 800 } };
    const controller = new RegionController(sim, (value) => ({
      simulation: structuredClone(value),
    }));
    controller.setSpeed(speed);
    controller.advance(0.4 / speed);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois.b.position.x).toBeCloseTo(650);
    expect(sim.pois.a.position).toEqual(sim.pois.b.position);
    expect(controller.hud.getState().paused).toBe(false);
    const contactMs =
      ((100 - REGION_POI_CONTACT_DISTANCE) / (200 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE)) *
      60000;
    // Время контакта для тика округляется до миллисекунды.
    expect(Math.abs(sim.activeBattles[0].nextTickAt - 300000 - contactMs)).toBeLessThan(1);
  });
  it.each(['neutral', 'unseen'] as const)('leaves %s crossing groups alive', (reaction) => {
    const sim = snapshot({ a: group(600, 2, 100), b: group(700, 1, 100) });
    if (reaction === 'neutral') observe(sim.pois, 'a', 'b', reaction);
    // group() initializes the mobile actor.
    sim.pois.a.group!.longTermGoal = { type: 'wander', waypoint: { x: 1200, y: 800 } };
    // group() initializes the mobile actor.
    sim.pois.b.group!.longTermGoal = { type: 'wander', waypoint: { x: 100, y: 800 } };
    advance(sim, 1);
    expect(Object.keys(sim.pois)).toEqual(['a', 'b']);
    expect(sim.activeBattles).toEqual([]);
    expect(sim.groupBattles).toEqual([]);
  });
  it.each([
    { survivors: 3, winnerIds: ['a'] },
    { survivors: 1, winnerIds: ['b'] },
  ])(
    'uses the current strength of $survivors survivors before sync',
    ({ survivors, winnerIds }) => {
      configureGameRng({ mode: 'seeded', seed: 0 });
      const sim = snapshot({ a: group(600), b: group(600, 2) });
      // group() создаёт мобильного участника контакта.
      const first = sim.pois.a.group!;
      first.headcount = 4;
      observe(sim.pois, 'a', 'b');
      first.headcount = survivors;
      advance(sim, 20);
      expect(sim.groupBattles).toMatchObject([{ winnerIds }]);
    },
  );
  it('orders simultaneous pursuits by both IDs regardless of who initiated them', () => {
    const pois = { z: group(600), c: group(600), a: group(600), b: group(600) };
    observe(pois, 'z', 'a');
    observe(pois, 'a', 'c');
    observe(pois, 'c', 'a');
    observe(pois, 'b', 'a');
    expect(nextGroupContacts(pois)).toEqual({
      minutes: 0,
      contacts: [
        { pair: ['a', 'b'], initiatorId: 'b' },
        { pair: ['a', 'c'], initiatorId: null },
        { pair: ['a', 'z'], initiatorId: 'z' },
      ],
    });
    expect(nextGroupContacts(pois, 'a')).toEqual({ minutes: Infinity, contacts: [] });
  });

  it('locks only the first eligible pair when three groups meet, preserving other memories', () => {
    configureGameRng({ mode: 'seeded', seed: 13 });
    const sim = snapshot({ c: group(720), b: group(700, 1, 0), a: group(680, 3), d: group(1100) });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'c', 'b');
    observe(sim.pois, 'c', 'd', 'neutral');
    // Свободная группа видит обе позиции, но не должна атаковать участников.
    const observer = sim.pois.c.group!;
    observer.detection = { strength: 100, innerRadius: 100, radius: 100 };
    observer.profile = REACTION_PROFILES.fixtureAggressive;
    observer.awareness.searchMinutesLeft = 1;
    sim.pois.a.discoveryDifficulty = 0;
    sim.pois.b.discoveryDifficulty = 0;
    expect(nextGroupContacts(sim.pois).contacts).toEqual([
      { pair: ['a', 'b'], initiatorId: 'a' },
      { pair: ['b', 'c'], initiatorId: 'c' },
    ]);
    advance(sim, 4);
    expect(sim.activeBattles).toMatchObject([{ sides: [[{ poiId: 'a' }], [{ poiId: 'b' }]] }]);
    expect(observer.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(observer.awareness.observations.a).toBeUndefined();
    expect(observer.awareness.observations.b.lastSeenAt).toBe(0);
    expect(observer.awareness.observations.d.reaction).toBe('neutral');
    advance(sim, 1);
    expect(sim.pois.b).toBeUndefined();
    expect(observer.awareness.observations.b).toBeUndefined();
    expect(observer.awareness.observations.d.reaction).toBe('neutral');
  });
  it('freezes participants between ticks while absolute memory deadlines keep running', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const sim = snapshot({ a: group(600), b: group(610), c: group(750, 1, 0) });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'a', 'c', 'neutral');
    // group() создаёт память атакующего и запас выносливости.
    const attacker = sim.pois.a.group!;
    const { awareness, stamina } = attacker;
    awareness.observations.c.until = 2 * 60000;
    awareness.observations.$player = {
      ...awareness.observations.c,
      until: 20 * 60000,
      ignoreUntil: 15 * 60000,
    };
    awareness.searchMinutesLeft = 1;
    sim.partyPosition = { x: 605, y: 800 };
    sim.scout = { strength: 200, innerRadius: 100, radius: 100, minutesLeft: 1 };
    stepRegion(sim, 0.1);
    advance(sim, 4);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois.a.position).toEqual({ x: 605, y: 800 });
    expect(attacker.stamina).toBe(stamina);
    expect(awareness.searchMinutesLeft).toBe(1);
    expect(awareness.observations.c).toBeUndefined();
    expect(awareness.observations.$player.ignoreUntil).toBe(15 * 60000);
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(sim.activeBattles[0].discovery).toBe('revealed');
    expect(sim.pois.a.discovery).toBe('hidden');
    expect(sim.pois.b.discovery).toBe('hidden');
    const reference = createSeededRng(812);
    reference(); // Условия сражения.
    reference(); // Разведка центра боя, без проверок отдельных участников.
    expect(gameRng()).toBe(reference());
  });
  it('runs two independent pairs in stable ID order at the same instant', () => {
    configureGameRng({ mode: 'seeded', seed: 175 });
    const sim = snapshot({ d: group(910), c: group(900), b: group(610), a: group(600) });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'd', 'c');
    stepRegion(sim, 0.1);
    expect(
      sim.activeBattles.map((battle) => battle.sides.flat().map(({ poiId }) => poiId)),
    ).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    advance(sim, 5);
    expect(sim.groupBattles).toMatchObject([
      { time: 300000, winnerIds: ['a'], loserIds: ['b'] },
      { time: 300000, winnerIds: ['d'], loserIds: ['c'] },
    ]);
    expect(sim.activeBattles).toEqual([]);
    expect(Object.keys(sim.pois).sort()).toEqual(['a', 'd', 'dynamic:0-0:1']);
    expect(sim.pois['dynamic:0-0:1']).toMatchObject({
      templateId: 'battlefield',
      position: { x: 605, y: 800 },
      createdAt: 300000,
    });
  });
  it('resumes patrol with survivors and starts a second battle from the new strength', () => {
    configureGameRng({ mode: 'seeded', seed: 13 });
    const sim = snapshot({ a: group(600, 4), b: group(600, 10), c: group(655, 1, 0) });
    // Все участники размещены функцией group().
    const attacker = sim.pois.a.group!;
    // Вторая сторона — патруль с пятью бойцами.
    const patrol = sim.pois.b.group!;
    attacker.headcount = 3;
    patrol.headcount = 5;
    patrol.longTermGoal = {
      type: 'patrol',
      anchor: { type: 'point', position: { x: 900, y: 800 } },
      radius: 0,
    };
    patrol.detection = { strength: 100, innerRadius: 100, radius: 100 };
    patrol.profile = REACTION_PROFILES.fixtureAggressive;
    sim.pois.c.discoveryDifficulty = 0;
    observe(sim.pois, 'a', 'b');
    advance(sim, 5);
    expect(sim.groupBattles).toMatchObject([{ winnerIds: ['b'], loserIds: ['a'] }]);
    expect(patrol.headcount).toBe(4);
    expect(patrol.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(patrol.awareness.searchMinutesLeft).toBe(5);
    expect(patrol.longTermGoal.type).toBe('patrol');
    expect(sim.pois.b.position.x).toBe(600);
    advance(sim, 4);
    expect(sim.pois.b.position.x).toBeCloseTo(
      600 + 4 * 22.5 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
    );
    advance(sim, 1.1);
    expect(sim.activeBattles).toMatchObject([
      {
        sides: [
          [{ poiId: 'b', initialHeadcount: 4, damageTaken: 0 }],
          [{ poiId: 'c', initialHeadcount: 1, damageTaken: 0 }],
        ],
      },
    ]);
    expect(sim.groupBattles).toHaveLength(1);
  });
  it('loses the player-selected target before offering entry at a simultaneous contact', () => {
    configureGameRng({ mode: 'seeded', seed: 42 });
    const sim = snapshot({ a: group(600, 3), b: group(700, 1, 0) });
    observe(sim.pois, 'a', 'b');
    sim.pois.b.discovery = 'revealed';
    sim.partyPosition = { ...sim.pois.a.position };
    // Use the same approach speed so both contacts occur together.
    // group() initializes the mobile actor.
    sim.pois.a.group!.baseWalkSpeed = PLAYER_BASE_SPEED;
    const controller = new RegionController(sim, (value) => ({
      simulation: structuredClone(value),
    }));
    controller.moveToPoi('b');
    controller.advance(10);
    expect(controller.hud.getState()).toMatchObject({
      paused: true,
      arrivedPoiId: null,
      targetLost: true,
      target: null,
    });
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.groupBattles).toEqual([]);
    controller.moveToPoi('b');
    expect(controller.hud.getState()).toMatchObject({
      paused: true,
      arrivedPoiId: null,
      target: null,
    });
  });
});

describe('NPC interactions during absence', () => {
  it('discovers and attacks another NPC without observing the absent player', () => {
    configureGameRng({ mode: 'seeded', seed: 42 });
    const pois = { a: group(600, 3), b: group(680, 1, 0) };
    // group() creates detection; remove distance restriction for successful background sight.
    pois.a.group!.detection = { strength: 1000, innerRadius: 640, radius: 640 };
    // The test requires an attack regardless of same-faction reputation.
    pois.a.group!.profile = REACTION_PROFILES.fixtureAggressive;
    pois.b.discoveryDifficulty = 0;
    const active: RegionSimulation['activeBattles'] = [];
    expect(catchUpGroups(testRegionSnapshot(pois, size, 10 * 60000, active), 10)).toEqual([]);
    const travel = 80 - REGION_POI_CONTACT_DISTANCE;
    expect(active[0].nextTickAt).toBe(
      Math.round((10 + travel / (defaultGroupSpeed * 1.5)) * 60000),
    );
    expect(pois.b).toBeDefined();
    expect(pois.a.group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
  });
  it.each([60, 3 * 24 * 60])('keeps linked participants consistent after %i minutes', (minutes) => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const pois = { a: group(600, 3, 48), b: group(680, 1, 24) };
    observe(pois, 'a', 'b');
    observe(pois, 'b', 'a', 'cowardly');
    // Both participants have awareness and follow observed positions throughout the chase.
    pois.a.group!.detection = { strength: 1000, innerRadius: 640, radius: 640 };
    // Same initialization guarantees the second group's detection exists.
    pois.b.group!.detection = { strength: 1000, innerRadius: 640, radius: 640 };
    const battles = catchUpGroups(testRegionSnapshot(pois, size, minutes * 60000), minutes);
    expect(battles).toHaveLength(1);
    expect(battles[0].winnerIds).toEqual(['a']);
    expect(pois.b).toBeUndefined();
    expect(pois.a.position.x).toBeGreaterThanOrEqual(0);
    expect(pois.a.position.x).toBeLessThanOrEqual(1600);
    const saved = structuredClone(pois);
    configureGameRng({ mode: 'seeded', seed: 44 });
    expect(catchUpGroups(testRegionSnapshot(pois, size, minutes * 60000), 0)).toEqual([]);
    expect(pois).toEqual(saved);
    expect(gameRng()).toBe(createSeededRng(44)());
  });
  it('holds a visited group and excludes it from both sides of NPC contacts', () => {
    const pois = { a: group(600, 3), b: group(680, 1, 0) };
    observe(pois, 'a', 'b');
    observe(pois, 'b', 'a');
    const before = { ...pois.b.position };
    expect(catchUpGroups(testRegionSnapshot(pois, size, 60 * 60000), 60, 'b')).toEqual([]);
    expect(pois.b.position).toEqual(before);
    expect(pois.a).toBeDefined();
  });
  it('matches active NPC behavior without a visible player over a short absence', () => {
    const active = snapshot({ a: group(600, 3), b: group(700) });
    observe(active.pois, 'a', 'b');
    observe(active.pois, 'b', 'a');
    const closed = structuredClone(active);
    configureGameRng({ mode: 'seeded', seed: 11 });
    advance(active, 10);
    const next = gameRng();
    configureGameRng({ mode: 'seeded', seed: 11 });
    const battles = catchUpGroups(
      testRegionSnapshot(closed.pois, size, 10 * 60000, closed.activeBattles),
      10,
    );
    expect(closed.activeBattles).toEqual(active.activeBattles);
    expect(battles).toEqual(active.groupBattles);
    expect(closed.pois).toEqual(active.pois);
    expect(gameRng()).toBe(next);
  });
});

describe('Pursuit of a moving NPC', () => {
  function chase(speed: number, otherSpeed: number) {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const sim = snapshot({ a: group(120, 3, speed), b: group(216, 1, otherSpeed) });
    sim.partyPosition = { x: 1500, y: 1500 };
    const { a, b } = sim.pois;
    a.position.y = b.position.y = 250;
    // group() создаёт обоих участников с movement, actor и awareness.
    const hunter = a.group!;
    // Второй участник той же fixture движется прямо без ответной разведки.
    const runner = b.group!;
    hunter.detection = { strength: 50, innerRadius: 180, radius: 320 };
    b.discoveryDifficulty = 0;
    delete runner.detection;
    runner.baseWalkSpeed = otherSpeed;
    runner.longTermGoal = { type: 'wander', waypoint: { x: 1599, y: 250 } };
    observe(sim.pois, 'a', 'b');
    return { sim, hunter, runner };
  }

  it.each([
    [32, 24],
    [45, 40],
  ])('catches a %i/%i pair at the same distance on either map', (fast, slow) => {
    const { sim } = chase(fast, slow);
    const closed = structuredClone(sim);
    const minutes =
      (96 - REGION_POI_CONTACT_DISTANCE) /
      ((fast - slow) * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE);
    const duration = Math.ceil(minutes);
    advance(sim, duration);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.activeBattles[0].nextTickAt).toBe(Math.round(minutes * 60000) + 300000);
    expect(sim.groupBattles).toEqual([]);
    configureGameRng({ mode: 'seeded', seed: 812 });
    expect(
      catchUpGroups(
        testRegionSnapshot(closed.pois, size, duration * 60000, closed.activeBattles),
        duration,
      ),
    ).toEqual(sim.groupBattles);
    expect(closed.activeBattles).toEqual(sim.activeBattles);
  });

  it('keeps the initial gap for equal speeds', () => {
    const { sim, hunter } = chase(32, 32);
    advance(sim, 14);
    expect(sim.activeBattles).toEqual([]);
    expect(sim.groupBattles).toEqual([]);
    expect(hunter.awareness.maneuver).toMatchObject({ task: 'moveToLastKnown', targetId: 'b' });
    expect(sim.pois.b.position.x - sim.pois.a.position.x).toBeCloseTo(96);
  });

  it('merges arrival with both clocks, observing once and keeping the third party timer', () => {
    const { sim, hunter } = chase(48 / MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE, 24);
    const { awareness } = hunter;
    sim.pois.c = group(236, 1, 0);
    sim.pois.c.position.y = 250;
    observe(sim.pois, 'a', 'c', 'neutral');
    awareness.searchMinutesLeft = 1;
    awareness.observations.b.minutesLeft = 1;
    awareness.observations.b.lastKnownPosition.x = 168;
    expect(stepRegion(sim, 1).minutes).toBeCloseTo(1);
    expect(awareness.observations.b).toMatchObject({
      lastSeenAt: 60000,
      lastKnownPosition: sim.pois.b.position,
      minutesLeft: 2,
    });
    expect(awareness.observations.c.minutesLeft).toBeCloseTo(1);
    expect(awareness.searchMinutesLeft).toBe(5);
    expect(stepRegion(sim, 0).event).toBeNull();
    const rng = createSeededRng(812);
    rng();
    expect(gameRng()).toBe(rng());
  });

  it('does not attack a bystander in searchArea but allows the bystander to initiate', () => {
    const { sim, hunter } = chase(32, 24);
    const point = { x: 320, y: 250 };
    sim.pois.c = group(125, 1);
    sim.pois.c.position.y = 250;
    observe(sim.pois, 'a', 'c');
    hunter.awareness.maneuver = {
      type: 'pursue',
      targetId: 'b',
      task: 'searchArea',
      until: 8 * 60000,
      waypoint: point,
    };
    expect(stepRegion(sim, 0.1).minutes).toBeCloseTo(0.1);
    expect(sim.groupBattles).toEqual([]);
    observe(sim.pois, 'c', 'a');
    expect(stepRegion(sim, 0.1).minutes).toBe(0);
    expect(sim.activeBattles).toMatchObject([{ sides: [[{ poiId: 'a' }], [{ poiId: 'c' }]] }]);
    expect(hunter.awareness.maneuver).toEqual({ type: 'ordinary' });
    sim.pois.b.position = { x: 160, y: 250 };
    // chase() создал мобильную цель. Она остаётся рядом с местом боя.
    sim.pois.b.group!.baseWalkSpeed = 0;
    advance(sim, 2);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.groupBattles).toEqual([]);
    expect(hunter.awareness.observations.b.lastSeenAt).toBe(0);
    expect(hunter.awareness.maneuver).toEqual({ type: 'ordinary' });
  });

  it('resumes pursuit on rediscovery outside contact after a failed arrival', () => {
    const { sim, hunter, runner } = chase(48 / MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE, 24);
    const { awareness } = hunter;
    awareness.observations.b.lastKnownPosition.x = 168;
    sim.pois.b.discoveryDifficulty = 100;
    stepRegion(sim, 1);
    expect(awareness.maneuver).toEqual({
      type: 'pursue',
      targetId: 'b',
      task: 'searchArea',
      until: 9 * 60000,
    });
    const rng = createSeededRng(812);
    rng();
    expect(gameRng()).toBe(rng());
    expect(awareness.observations.b.lastSeenAt).toBe(0);
    expect(awareness.observations.b.lastKnownPosition.x).toBe(168);
    if (awareness.maneuver.type !== 'pursue' || awareness.maneuver.task !== 'searchArea')
      throw Error('Expected local search');
    awareness.maneuver.waypoint = { x: 60, y: 250 };
    advance(sim, 0.9);
    sim.pois.b.position = { x: 200, y: 250 };
    runner.baseWalkSpeed = 0;
    runner.longTermGoal = { type: 'stationary' };
    runner.awareness.maneuver = { type: 'ordinary' };
    sim.pois.b.discoveryDifficulty = 0;
    advance(sim, 0.1);
    expect(awareness.maneuver).toEqual({ type: 'pursue', task: 'moveToLastKnown', targetId: 'b' });
    expect(hunter.awareness.observations.b.lastSeenAt).toBe(120000);
  });
});
