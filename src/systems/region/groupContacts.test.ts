import { afterEach, describe, expect, it } from 'vitest';

import {
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  PLAYER_BASE_SPEED,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { battleKey } from '@/systems/region/battleParticipants';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { nextGroupContacts } from '@/systems/region/groupContacts';
import { prepareGroupMovement } from '@/systems/region/groupMovement';
import { regionDistance } from '@/systems/region/movement';
import { stepRegion } from '@/systems/region/stepRegion';
import { testRegionSnapshot } from '@/systems/region/testGroup';
import {
  advance,
  defaultGroupSpeed,
  group,
  observe,
  size,
  snapshot,
} from '@/systems/region/testGroupContact';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';

afterEach(() => configureGameRng({ mode: 'random' }));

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
      expect(sim.activeBattles[0].startedAt).toBe(0.1 * 60_000);
      expect(sim.pois.a.group?.awareness.observations.b.lastSeenAt).toBe(0);
    },
  );

  it('skips searches during combat and waits for the next world mark after victory', () => {
    configureGameRng({ mode: 'seeded', seed: 0 });
    const sim = snapshot({
      a: group(600, 3),
      b: group(600 + REGION_POI_CONTACT_DISTANCE + defaultGroupSpeed * 0.1, 1, 0),
    });
    observe(sim.pois, 'a', 'b');
    // group() создаёт наблюдателя с автоматическим обнаружением.
    const { awareness } = sim.pois.a.group!;
    sim.currentTime = 4.9 * 60_000;
    advance(sim, 0.1);
    expect(sim.activeBattles).toHaveLength(1);
    advance(sim, 5);
    expect(sim.battleTickResults).toMatchObject([{ winnerIds: ['a'] }]);
    sim.pois.c = group(sim.pois.a.position.x, 1, 0);
    sim.pois.c.discoveryDifficulty = 0;
    advance(sim, 4.9);
    expect(awareness.observations.c).toBeUndefined();
    advance(sim, 0.1);
    expect(awareness.observations.c.lastSeenAt).toBe(15 * 60_000);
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
      sim.currentTime = 1.9 * 60_000;
      observer.awareness.observations.d.until = 2 * 60_000;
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
    configureGameRng({ mode: 'seeded', seed: 0 });
    const sim = snapshot({ a: group(600, 3), b: group(600, 1, 0) });
    observe(sim.pois, 'a', 'b');
    expect(stepRegion(sim, 0.1).minutes).toBe(0);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois.b).toBeDefined();
    expect(stepRegion(sim, 4.9).minutes).toBeCloseTo(4.9);
    expect(sim.battleTickResults).toEqual([]);
    expect(stepRegion(sim, 1).minutes).toBeCloseTo(0.1);
    expect(sim.activeBattles).toEqual([]);
    expect(sim.battleTickResults).toEqual([
      {
        winnerIds: ['a'],
        loserIds: ['b'],
        time: 300000,
        position: { x: 600, y: 800 },
      },
    ]);
    expect(sim.pois.b).toBeUndefined();
    expect(sim.pois.a.discoveryState).toBe('hidden');
    advance(sim, 1);
    expect(sim.battleTickResults).toHaveLength(1);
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
      { pair: ['a', 'b'], initiatorId: from, sides: [[{ poiId: 'a' }], [{ poiId: 'b' }]] },
    ]);
    expect(battleKey(battles[0])).toBe('["a","b"]');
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
    expect(sim.battleTickResults).toEqual([]);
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
    expect(Math.abs(sim.activeBattles[0].startedAt - contactMs)).toBeLessThan(1);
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
    expect(sim.battleTickResults).toEqual([]);
  });
  it.each([
    { survivors: 3, winnerIds: ['a'] },
    { survivors: 1, winnerIds: ['b'] },
  ])(
    'uses the current strength of $survivors survivors before sync',
    ({ survivors, winnerIds }) => {
      configureGameRng({ mode: 'seeded', seed: 5 });
      const sim = snapshot({ a: group(600), b: group(600, 2) });
      // group() создаёт мобильного участника контакта.
      const first = sim.pois.a.group!;
      first.headcount = 4;
      observe(sim.pois, 'a', 'b');
      first.headcount = survivors;
      advance(sim, 20);
      expect(sim.battleTickResults).toMatchObject([{ winnerIds }]);
    },
  );
  it('orders simultaneous pursuits by both IDs regardless of who initiated them', () => {
    const pois = { z: group(600), c: group(600), a: group(600), b: group(600) };
    observe(pois, 'z', 'a');
    observe(pois, 'a', 'c');
    observe(pois, 'c', 'a');
    observe(pois, 'b', 'a');
    const sim = snapshot(pois);
    expect(nextGroupContacts(prepareGroupMovement(sim))).toEqual({
      minutes: 0,
      contacts: [
        { pair: ['a', 'b'], initiatorId: 'b' },
        { pair: ['a', 'c'], initiatorId: null },
        { pair: ['a', 'z'], initiatorId: 'z' },
      ],
    });
    expect(nextGroupContacts(prepareGroupMovement(sim, pois, sim.currentTime, 'a'))).toEqual({
      minutes: Infinity,
      contacts: [],
    });
  });

  it('locks only the first eligible pair when three groups meet, preserving other memories', () => {
    configureGameRng({ mode: 'seeded', seed: 1 });
    const sim = snapshot({ c: group(720), b: group(700, 1, 0), a: group(680, 3), d: group(1100) });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'c', 'b');
    observe(sim.pois, 'c', 'd', 'neutral');
    // Свободная группа видит обе позиции, но не должна атаковать участников.
    const observer = sim.pois.c.group!;
    observer.scout = { strength: 100, innerRadius: 100, outerRadius: 100 };
    observer.windows = { attack: { max: 100 } };
    sim.currentTime = 4 * 60_000;
    sim.pois.a.discoveryDifficulty = 0;
    sim.pois.b.discoveryDifficulty = 0;
    expect(nextGroupContacts(prepareGroupMovement(sim)).contacts).toEqual([
      { pair: ['a', 'b'], initiatorId: 'a' },
      { pair: ['b', 'c'], initiatorId: 'c' },
    ]);
    advance(sim, 4);
    expect(sim.activeBattles).toMatchObject([{ sides: [[{ poiId: 'a' }], [{ poiId: 'b' }]] }]);
    expect(observer.awareness.maneuver).toEqual({
      type: 'waitForBattle',
      targetId: 'b',
    });
    expect(sim.activeBattles[0].consideredBy.c).toBe(true);
    expect(observer.awareness.observations.a).toBeUndefined();
    expect(observer.awareness.observations.b.lastSeenAt).toBe(0);
    expect(observer.awareness.observations.d.action).toBe('neutral');
    advance(sim, 2);
    expect(sim.pois.b).toBeUndefined();
    expect(observer.awareness.observations.b).toBeUndefined();
    expect(observer.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(observer.awareness.observations.d.action).toBe('neutral');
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
    sim.currentTime = 60_000;
    sim.partyPosition = { x: 605, y: 800 };
    sim.scout = { strength: 200, innerRadius: 100, outerRadius: 100 };
    stepRegion(sim, 0.1);
    advance(sim, 4);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.pois.a.position).toEqual({ x: 605, y: 800 });
    expect(attacker.stamina).toBe(stamina);
    expect(awareness.observations.b.lastSeenAt).toBe(0);
    expect(awareness.observations.c).toBeUndefined();
    expect(awareness.observations.$player.ignoreUntil).toBe(15 * 60000);
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(sim.activeBattles[0].discoveryState).toBe('revealed');
    expect(sim.pois.a.discoveryState).toBe('hidden');
    expect(sim.pois.b.discoveryState).toBe('hidden');
    const reference = createSeededRng(812);
    reference(); // Условия сражения.
    reference(); // Разведка центра боя, без проверок отдельных участников.
    expect(gameRng()).toBe(reference());
  });
  it('runs two independent pairs in stable ID order at the same instant', () => {
    configureGameRng({ mode: 'seeded', seed: 53 });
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
    expect(sim.battleTickResults).toMatchObject([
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
    configureGameRng({ mode: 'seeded', seed: 8070 });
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
    patrol.scout = { strength: 100, innerRadius: 100, outerRadius: 100 };
    patrol.faction = 'traders';
    patrol.windows = { attack: { max: 100 } };
    sim.pois.c.discoveryDifficulty = 0;
    observe(sim.pois, 'a', 'b');
    advance(sim, 5);
    expect(sim.battleTickResults).toMatchObject([{ winnerIds: ['b'], loserIds: ['a'] }]);
    expect(patrol.headcount).toBe(4);
    expect(patrol.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(patrol.awareness.observations.c).toBeUndefined();
    expect(patrol.longTermGoal.type).toBe('patrol');
    expect(sim.pois.b.position.x).toBe(600);
    advance(sim, 4);
    expect(sim.pois.b.position.x).toBeCloseTo(
      600 + 4 * 22.5 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
    );
    advance(sim, 1.1);
    expect(sim.activeBattles).toMatchObject([
      {
        queues: null,
        sides: [[{ poiId: 'b', initialHeadcount: 4 }], [{ poiId: 'c', initialHeadcount: 1 }]],
      },
    ]);
    expect(sim.battleTickResults).toHaveLength(1);
  });
  it('loses the player-selected target before offering entry at a simultaneous contact', () => {
    configureGameRng({ mode: 'seeded', seed: 42 });
    const sim = snapshot({ a: group(600, 3), b: group(700, 1, 0) });
    observe(sim.pois, 'a', 'b');
    sim.pois.b.discoveryState = 'revealed';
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
    expect(sim.battleTickResults).toEqual([]);
    controller.moveToPoi('b');
    expect(controller.hud.getState()).toMatchObject({
      paused: true,
      arrivedPoiId: null,
      target: null,
    });
  });
});

describe('Waiting for a contested target', () => {
  it('steps clear of a simultaneous contact, waits beyond memory and can be intercepted', () => {
    configureGameRng({ mode: 'seeded', seed: 200 });
    const sim = snapshot({ a: group(600), b: group(600), c: group(600) });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'c', 'b');
    // Одинаковая позиция не должна создавать повторный нулевой шаг.
    const c = sim.pois.c;
    // Все участники созданы через group().
    const { awareness } = c.group!;
    advance(sim, 61);
    const [battle] = sim.activeBattles;
    expect(awareness.observations.b).toBeUndefined();
    expect(awareness.maneuver).toEqual({
      type: 'waitForBattle',
      targetId: 'b',
    });
    expect(battle.consideredBy.c).toBe(true);
    expect(regionDistance(c.position, battle.position)).toBeGreaterThan(
      REGION_POI_CONTACT_DISTANCE,
    );
    expect(nextGroupContacts(prepareGroupMovement(sim)).minutes).toBe(Infinity);

    const closed = structuredClone(sim);
    closed.currentTime += 60_000;
    catchUpGroups(closed, 1, undefined, -1440 * 60_000);
    expect(closed.pois.c.position).toEqual(c.position);
    expect(closed.pois.c.group?.awareness.maneuver).toEqual(awareness.maneuver);
    sim.pois.d = group(c.position.x);
    observe(sim.pois, 'd', 'c');
    advance(sim, 0.1);
    expect(sim.activeBattles.map((entry) => entry.pair)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(awareness.maneuver.type).toBe('ordinary');
  });

  it('reassesses both targets only after all simultaneous volleys', () => {
    configureGameRng({ mode: 'seeded', seed: 53 });
    const sim = snapshot({
      y: group(1200),
      x: group(350),
      d: group(910),
      c: group(900),
      b: group(610),
      a: group(600),
    });
    observe(sim.pois, 'a', 'b');
    observe(sim.pois, 'd', 'c');
    observe(sim.pois, 'x', 'a');
    observe(sim.pois, 'y', 'd');
    advance(sim, 5);

    expect(sim.battleTickResults).toMatchObject([
      { time: 300_000, winnerIds: ['a'], loserIds: ['b'] },
      { time: 300_000, winnerIds: ['d'], loserIds: ['c'] },
    ]);
    for (const [id, targetId] of [
      ['x', 'a'],
      ['y', 'd'],
    ]) {
      const awareness = sim.pois[id].group?.awareness;
      expect(awareness?.maneuver.type).not.toBe('waitForBattle');
      expect(awareness?.observations[targetId]).toMatchObject({
        intent: 'hostile',
        lastSeenAt: 300_000,
      });
    }
    const next = createSeededRng(53);
    // Два броска преимущества, четыре выстрела, две проверки места битвы и два действия.
    for (let i = 0; i < 10; i++) next();
    expect(gameRng()).toBe(next());
  });

  it('reassesses the survivor once with current headcounts and no new intent roll', () => {
    function run(wait: boolean) {
      configureGameRng({ mode: 'seeded', seed: 8070 });
      const sim = snapshot({ a: group(600, 4), b: group(600, 10), c: group(800, 10) });
      // Стартовые отряды созданы через group(). При первом залпе B теряет одного из пяти.
      const a = sim.pois.a.group!;
      // B — мобильная цель обеих погонь.
      const b = sim.pois.b.group!;
      // C — второй преследователь.
      const c = sim.pois.c.group!;
      a.headcount = 3;
      b.headcount = 5;
      c.headcount = 4;
      c.priorityWeights = { advantage: 1, prosperity: 0, hostility: 0 };
      c.windows = { attack: { max: 100, from: 40, slope: 10 } };
      observe(sim.pois, 'a', 'b');
      if (wait) observe(sim.pois, 'c', 'b');
      advance(sim, 5.1);
      expect(b.headcount).toBe(4);
      if (!wait) gameRng(); // Единственный дополнительный бросок у ожидающего — действие.
      return { awareness: c.awareness, next: gameRng() };
    }
    const without = run(false);
    const result = run(true);
    expect(result.next).toBe(without.next);
    expect(result.awareness).toMatchObject({
      maneuver: { type: 'pursue', targetId: 'b' },
      observations: {
        b: {
          intent: 'hostile',
          action: 'attack',
          lastSeenAt: 300000,
          lastKnownComposition: { headcount: 4, fighterPower: 10 },
          // После потерь у обеих групп по четыре бойца одинаковой силы.
          priorityScore: 0.5,
        },
      },
    });
  });
});

describe('NPC interactions during absence', () => {
  it('discovers and attacks another NPC without observing the absent player', () => {
    configureGameRng({ mode: 'seeded', seed: 42 });
    const pois = { a: group(600, 3), b: group(680, 1, 0) };
    // group() creates scout; remove distance restriction for successful background sight.
    pois.a.group!.scout = { strength: 1000, innerRadius: 640, outerRadius: 640 };
    // У торговцев и рейдеров гарантированное враждебное намерение.
    Object.assign(pois.a.group!, { faction: 'traders', windows: { attack: { max: 100 } } });
    pois.b.discoveryDifficulty = 0;
    const active: RegionSimulation['activeBattles'] = [];
    const absent = testRegionSnapshot(pois, size, 10 * 60000, active);
    catchUpGroups(absent, 10);
    expect(absent.battleTickResults).toEqual([]);
    const travel = 80 - REGION_POI_CONTACT_DISTANCE;
    expect(active[0].startedAt).toBe(Math.round((5 + travel / (defaultGroupSpeed * 1.5)) * 60000));
    expect(pois.b).toBeDefined();
    expect(pois.a.group?.awareness.observations[PLAYER_REGION_ACTOR_ID]).toBeUndefined();
  });
  it.each([60, 3 * 24 * 60])('keeps linked participants consistent after %i minutes', (minutes) => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const pois = { a: group(600, 3, 48), b: group(680, 1, 24) };
    observe(pois, 'a', 'b');
    observe(pois, 'b', 'a', 'cowardly');
    // Both participants have awareness and follow observed positions throughout the chase.
    pois.a.group!.scout = { strength: 1000, innerRadius: 640, outerRadius: 640 };
    // Same initialization guarantees the second group's scout exists.
    pois.b.group!.scout = { strength: 1000, innerRadius: 640, outerRadius: 640 };
    const absent = testRegionSnapshot(pois, size, minutes * 60000);
    catchUpGroups(absent, minutes);
    const battles = absent.battleTickResults;
    expect(battles).toHaveLength(1);
    expect(battles[0].winnerIds).toEqual(['a']);
    expect(pois.b).toBeUndefined();
    expect(pois.a.position.x).toBeGreaterThanOrEqual(0);
    expect(pois.a.position.x).toBeLessThanOrEqual(1600);
    const saved = structuredClone(pois);
    configureGameRng({ mode: 'seeded', seed: 44 });
    const paused = testRegionSnapshot(pois, size, minutes * 60000);
    catchUpGroups(paused, 0);
    expect(paused.battleTickResults).toEqual([]);
    expect(pois).toEqual(saved);
    expect(gameRng()).toBe(createSeededRng(44)());
  });
  it('holds a visited group and excludes it from both sides of NPC contacts', () => {
    const pois = { a: group(600, 3), b: group(680, 1, 0) };
    observe(pois, 'a', 'b');
    observe(pois, 'b', 'a');
    const before = { ...pois.b.position };
    const absent = testRegionSnapshot(pois, size, 60 * 60000);
    catchUpGroups(absent, 60, 'b');
    expect(absent.battleTickResults).toEqual([]);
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
    closed.currentTime = 10 * 60000;
    catchUpGroups(closed, 10);
    expect(closed.activeBattles).toEqual(active.activeBattles);
    expect(closed.battleTickResults).toEqual(active.battleTickResults);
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
    hunter.scout = { strength: 50, innerRadius: 180, outerRadius: 320 };
    b.discoveryDifficulty = 0;
    delete runner.scout;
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
    expect(sim.activeBattles[0].startedAt).toBe(Math.round(minutes * 60000));
    expect(sim.battleTickResults).toEqual([]);
    configureGameRng({ mode: 'seeded', seed: 812 });
    closed.currentTime = duration * 60000;
    catchUpGroups(closed, duration);
    expect(closed.battleTickResults).toEqual(sim.battleTickResults);
    expect(closed.activeBattles).toEqual(sim.activeBattles);
  });

  it('keeps the initial gap for equal speeds', () => {
    const { sim, hunter } = chase(32, 32);
    advance(sim, 14);
    expect(sim.activeBattles).toEqual([]);
    expect(sim.battleTickResults).toEqual([]);
    expect(hunter.awareness.maneuver).toMatchObject({ task: 'moveToLastKnown', targetId: 'b' });
    expect(sim.pois.b.position.x - sim.pois.a.position.x).toBeCloseTo(96);
  });

  it('merges arrival with both world checks and observes each known target once', () => {
    const { sim, hunter } = chase(48 / MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE, 24);
    const { awareness } = hunter;
    sim.pois.c = group(236, 1, 0);
    sim.pois.c.position.y = 250;
    observe(sim.pois, 'a', 'c', 'neutral');
    sim.currentTime = 9 * 60_000;
    sim.pois.c.discoveryDifficulty = 0;
    awareness.observations.b.lastKnownPosition.x = 168;
    expect(stepRegion(sim, 1).minutes).toBeCloseTo(1);
    expect(awareness.observations.b).toMatchObject({
      lastSeenAt: 10 * 60_000,
      lastKnownPosition: sim.pois.b.position,
    });
    expect(awareness.observations.c.lastSeenAt).toBe(10 * 60_000);
    expect(stepRegion(sim, 0).pauseReason).toBeNull();
    const rng = createSeededRng(812);
    rng();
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
    expect(sim.battleTickResults).toEqual([]);
    observe(sim.pois, 'c', 'a');
    expect(stepRegion(sim, 0.1).minutes).toBe(0);
    expect(sim.activeBattles).toMatchObject([{ sides: [[{ poiId: 'a' }], [{ poiId: 'c' }]] }]);
    expect(hunter.awareness.maneuver).toEqual({ type: 'ordinary' });
    sim.pois.b.position = { x: 160, y: 250 };
    // chase() создал мобильную цель. Она остаётся рядом с местом боя.
    sim.pois.b.group!.baseWalkSpeed = 0;
    advance(sim, 2);
    expect(sim.activeBattles).toHaveLength(1);
    expect(sim.battleTickResults).toEqual([]);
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
