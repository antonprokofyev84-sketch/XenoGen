import { afterEach, describe, expect, it } from 'vitest';

import { ESCORT_RULES, NPC_PACE_SPEED, REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { battleKey } from '@/systems/region/battleParticipants';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { groupCourse, groupDestination } from '@/systems/region/groupMovement';
import { regionPoiPresentation } from '@/systems/region/groupPresentation';
import { regionDistance } from '@/systems/region/movement';
import { stepRegion } from '@/systems/region/stepRegion';
import {
  createTestGroup,
  expectBattleQueues,
  testObservation,
  testVolunteerOrder,
} from '@/systems/region/testGroup';
import {
  advance,
  defaultGroupSpeed,
  group,
  observe,
  snapshot,
} from '@/systems/region/testGroupContact';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';

afterEach(() => configureGameRng({ mode: 'random' }));

const runSpeed = defaultGroupSpeed * NPC_PACE_SPEED.run;
function reinforcement(x: number, faction = 'independents') {
  const poi = group(x);
  // group() создаёт мобильный POI с профилем движения.
  poi.group = { ...poi.group!, faction, windows: { help: { max: 100 } } };
  return poi;
}
function withReinforcement(delay: number, seed = 13, time = 0) {
  configureGameRng({ mode: 'seeded', seed });
  const c = reinforcement(600 + REGION_POI_CONTACT_DISTANCE + delay * runSpeed);
  const sim = snapshot({ a: group(600), b: reinforcement(600), c });
  sim.currentTime = time;
  startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], time);
  const [battle] = sim.activeBattles;
  orderBattleAssist(sim, 'c', battle, testVolunteerOrder(1));
  return { sim, battle, c };
}

describe('Reinforcements on the way to an active battle', () => {
  it.each([-1, 0, 1])('resolves arrival %i ms relative to the volley', (offset) => {
    const delay = 5 + offset / 60_000;
    const { sim, c } = withReinforcement(delay, 816);
    advance(sim, 5);
    // C успевает выстрелить, принимает урон вместо B и погибает одновременно с A.
    const timely = offset <= 0;
    expect(sim.groupBattles).toMatchObject([
      {
        time: 300_000,
        winnerIds: timely ? ['b'] : ['a'],
        loserIds: timely ? ['a', 'c'] : ['b'],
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
    before.sides[1].push({ poiId: 'c', initialHeadcount: 1 });
    before.queues?.[1].push({ poiId: 'c', damageTaken: 0 });
    expect(battle).toEqual(before);
    expect(battle.nextTickAt).toBe(600_000);
    const expected = createSeededRng(8);
    for (let i = 0; i < 4; i++) expected();
    expect(gameRng()).toBe(expected());
  });

  it('shuffles both arrivals once, keeping the wound on the same fighter regardless of POI order', () => {
    function arrive(reverse: boolean) {
      const { sim, battle, c } = withReinforcement(6, 0);
      // withReinforcement создаёт обе стороны из мобильных групп.
      sim.pois.b.group!.fighterPower = 4;
      // Подходят с разных сторон и не тратят броски на разведку друг друга.
      sim.pois.d = reinforcement(2 * battle.position.x - c.position.x);
      orderBattleAssist(sim, 'd', battle, testVolunteerOrder(1));
      if (reverse) sim.pois = Object.fromEntries(Object.entries(sim.pois).reverse());
      advance(sim, 5);
      expect(battle.queues?.[1]).toEqual([{ poiId: 'b', damageTaken: 1 }]);
      const attackers = battle.queues?.[0];
      advance(sim, 1);
      expectBattleQueues(sim, battle);
      expect(battle.queues?.[0]).toBe(attackers);
      expect(battle.nextTickAt).toBe(600_000);
      // Точность, два d12 первого залпа, две перестановки для трёх бойцов.
      const expected = createSeededRng(0);
      for (let i = 0; i < 5; i++) expected();
      expect(gameRng()).toBe(expected());
      return battle;
    }
    const battle = arrive(false);
    expect(battle.queues?.[1]).toEqual([
      { poiId: 'c', damageTaken: 0 },
      { poiId: 'd', damageTaken: 0 },
      { poiId: 'b', damageTaken: 1 },
    ]);
    expect(arrive(true)).toEqual(battle);
  });

  it.each([false, true])(
    'admits both sides and multiple allies in stable ID order (reverse %s)',
    (reverse) => {
      const { sim, battle, c } = withReinforcement(0);
      sim.pois.d = group(680);
      sim.pois.e = reinforcement(600, 'raiders');
      if (reverse) sim.pois = Object.fromEntries(Object.entries(sim.pois).reverse());
      // Все прибывают до первого залпа. У D осталось двое бойцов.
      expect(battle.queues).toBeNull();
      sim.pois.d = { ...sim.pois.d, ...createTestGroup({ headcount: 2 }) };
      orderBattleAssist(sim, 'e', battle, testVolunteerOrder(0));
      orderBattleAssist(sim, 'd', battle, { type: 'escort', side: 0 });
      orderBattleAssist(sim, 'a', battle, testVolunteerOrder(1));
      expect(battle.consideredBy).toEqual({ c: true, e: true, d: true });
      expect(c.group?.awareness.maneuver).toMatchObject({ order: testVolunteerOrder(1) });
      expect(sim.pois.e.group?.awareness.maneuver).toMatchObject({ order: testVolunteerOrder(0) });
      expect(sim.pois.d.group?.awareness.maneuver).toMatchObject({
        order: { type: 'escort', side: 0 },
      });
      expect(sim.pois.a.group?.awareness.maneuver).toEqual({ type: 'ordinary' });
      expect(stepRegion(sim, 0.1).minutes).toBe(0);
      expect(battle.sides).toEqual([
        [
          { poiId: 'a', initialHeadcount: 1 },
          { poiId: 'd', initialHeadcount: 2 },
          { poiId: 'e', initialHeadcount: 1 },
        ],
        [
          { poiId: 'b', initialHeadcount: 1 },
          { poiId: 'c', initialHeadcount: 1 },
        ],
      ]);
      expect(battle.queues).toBeNull();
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
    expect(battle.consideredBy).toEqual({ c: true });
    expect(c.group?.stamina).toBeCloseTo(100 - time);
    expect(c.group?.awareness.maneuver.type).toBe('ordinary');
  });

  it('waits for an arriving reinforcement while keeping unrelated observations', () => {
    const { sim } = withReinforcement(1);
    sim.pois.d = group(1200);
    observe(sim.pois, 'd', 'c');
    observe(sim.pois, 'd', 'a', 'neutral');
    advance(sim, 1);
    expect(sim.pois.d.group?.awareness).toMatchObject({
      maneuver: {
        type: 'waitForBattle',
        targetId: 'c',
      },
      observations: { a: { action: 'neutral' } },
    });
  });

  it('updates memory on the way without replacing the assist with a pursuit', () => {
    const { sim, c, battle } = withReinforcement(2, 13, 4 * 60_000);
    // withReinforcement создаёт C с разведкой. В 00:05 он проходит рядом с D.
    const escort = c.group!;
    escort.faction = 'traders';
    escort.windows = { attack: { max: 100 } };
    sim.pois.d = group(c.position.x - runSpeed, 1, 0);
    advance(sim, 1);
    expect(escort.awareness.observations.d.action).toBe('attack');
    expect(escort.awareness.maneuver.type).toBe('assist');
    advance(sim, 1);
    expect(battle.sides[1]).toHaveLength(2);
    expect(escort.awareness.observations.d.action).toBe('attack');
    expect(escort.awareness.maneuver.type).toBe('ordinary');
  });

  it.each([8, 34])(
    'resolves arrival and volley at midnight before the world day tick in both modes (seed %i)',
    (seed) => {
      const start = new Date('2069-05-10T23:55:00').getTime();
      const { sim, c } = withReinforcement(5, seed, start);
      const closed = structuredClone(sim);
      advance(sim, 5);
      const next = gameRng();

      configureGameRng({ mode: 'seeded', seed });
      gameRng(); // Условия уже зафиксированы в копии активного боя.
      closed.currentTime = start + 300_000;
      catchUpGroups(closed, 5);
      expect(closed.groupBattles).toEqual(sim.groupBattles);
      expect(closed.activeBattles).toEqual(sim.activeBattles);
      expect(closed.pois.c).toEqual(c);
      expect(gameRng()).toBe(next);
      expect(sim.activeBattles).toHaveLength(seed === 8 ? 1 : 0);
      expect(c.group?.headcount).toBe(1);
      expect(c.group?.stamina).toBeCloseTo(95);
    },
  );

  it.each([
    { seed: 3, attackers: 6, winner: 'a' },
    { seed: 34, attackers: 1, winner: 'c' },
  ])(
    'stops travel when the target joins on the final volley (winner $winner)',
    ({ seed, attackers, winner }) => {
      configureGameRng({ mode: 'seeded', seed });
      const a = { ...group(600), ...createTestGroup({ headcount: attackers }) };
      const c = reinforcement(600 + REGION_POI_CONTACT_DISTANCE + 5 * runSpeed);
      const sim = snapshot({ a, b: reinforcement(600), c });
      startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], 0);
      orderBattleAssist(sim, 'c', sim.activeBattles[0], testVolunteerOrder(1));
      sim.movementTarget = { type: 'poi', poiId: 'c' };
      expect(stepRegion(sim, 5).pauseReason).toEqual({ type: 'targetLost' });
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
    catchUpGroups(sim, 2, 'c');
    expect(sim.groupBattles).toEqual([]);
    expect(c.position).toEqual(position);
    expect(c.group?.awareness.maneuver.type).toBe('assist');
    expect(battle.sides[1]).toHaveLength(1);
    advance(sim, 1);
    expect(battle.sides[1]).toHaveLength(2);
    expect(c.group?.stamina).toBeCloseTo(100 - delay);
  });

  it.each([
    { order: testVolunteerOrder(1), radius: REGION_POI_CONTACT_DISTANCE },
    { order: { type: 'escort', side: 1 } as const, radius: ESCORT_RULES.supportRadius },
  ])('times a detour to the $radius radius identically on and off the map', ({ order, radius }) => {
    const { sim, battle, c } = withReinforcement((90 - REGION_POI_CONTACT_DISTANCE) / runSpeed);
    // withReinforcement создаёт мобильное подкрепление C.
    const helper = c.group!;
    if (order.type === 'escort') {
      helper.longTermGoal = { type: 'escort', targetPoiId: 'b', followDistance: 74 };
      orderBattleAssist(sim, 'c', battle, order);
    }
    helper.awareness.observations.$player = testObservation(
      { x: 650, y: 705 },
      { intent: 'hostile', action: 'avoid' },
    );
    c.discoveryState = 'revealed';
    const closed = structuredClone(sim);
    const direct = (90 - radius) / runSpeed;
    advance(sim, direct);
    expect(regionDistance(c.position, battle.position)).toBeGreaterThan(radius);
    expect(helper.awareness.maneuver).toEqual({
      type: 'assist',
      battleId: battleKey(battle),
      order,
    });
    expect(helper.stamina).toBeCloseTo(100 - direct);
    closed.currentTime = direct * 60_000;
    catchUpGroups(closed, direct);
    expect(closed.pois.c.position.x).toBeCloseTo(c.position.x, 8);
    expect(closed.pois.c.position.y).toBeCloseTo(c.position.y, 8);
    expect(closed.activeBattles[0].sides[1]).toHaveLength(1);
    advance(sim, 0.25);
    closed.currentTime += 15_000;
    catchUpGroups(closed, 0.25);
    expect(battle.sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'c']);
    expect(closed.activeBattles[0].sides).toEqual(battle.sides);
    expect(closed.pois.c.position).toEqual(battle.position);
    // После вступления расход прекращается. Остаток даёт точное время прибытия.
    expect(closed.pois.c.group?.stamina).toBeCloseTo(helper.stamina, 8);
  });

  it('resolves a hidden battle by ID without drawing a new course or exposing its center', () => {
    const { sim, c, battle } = withReinforcement(2);
    sim.pois.d = group(1000);
    sim.pois.e = group(1000);
    startGroupBattles(sim.pois, sim.activeBattles, [battleContact('d', 'e')], 0);
    sim.activeBattles.reverse();
    c.discoveryState = 'revealed';
    const initial = structuredClone(sim);
    configureGameRng({ mode: 'seeded', seed: 56 });
    for (let i = 0; i < 3; i++) {
      expect(groupDestination(c, sim.activeBattles)).toEqual(battle.position);
      expect(groupCourse(c, sim.activeBattles).velocity.x).toBeCloseTo(-runSpeed);
      const marker = regionPoiPresentation(sim.pois, sim.activeBattles).medallions[0];
      expect(marker).toMatchObject({ pace: 'run', maneuver: 'assist' });
      expect(marker).not.toHaveProperty('destination');
    }
    expect(sim).toEqual(initial);
    expect(gameRng()).toBe(createSeededRng(56)());
  });

  it('reports the task only for identified groups without revealing the target', () => {
    const { sim, c } = withReinforcement(1);
    const display = () => regionPoiPresentation(sim.pois, sim.activeBattles);
    c.discoveryState = 'unknown';
    expect(display().medallions[0]).not.toHaveProperty('maneuver');
    c.discoveryState = 'revealed';
    expect(display().medallions[0]).toMatchObject({
      maneuver: 'assist',
      activity: 'Moving to assist',
      pace: 'run',
    });
    expect(display().battles).toEqual([]);
  });
});
