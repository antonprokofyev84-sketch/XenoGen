import { afterEach, describe, expect, it, vi } from 'vitest';

import { battleKey, createParticipant } from '@/systems/region/battleParticipants';
import { battleMembers } from '@/systems/region/battleVolunteers';
import { battlefieldChance } from '@/systems/region/battlefield';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import {
  createRegionBattle,
  resolveBattleTicks,
  resolveRegionBattleTick,
  withdrawBattleGroup,
} from '@/systems/region/groupBattle';
import {
  groupComposition,
  groupPower,
  resolveGroupCharacteristics,
} from '@/systems/region/groupCharacteristics';
import * as contacts from '@/systems/region/groupContacts';
import { findEscortDefense } from '@/systems/region/groupEscort';
import { planGroupStep } from '@/systems/region/groupStep';
import {
  advanceClosed,
  createTestGroup,
  expectBattleQueues,
  testRegionSimulation,
  testRegionSnapshot,
} from '@/systems/region/testGroup';
import { advance, observe } from '@/systems/region/testGroupContact';
import { winChance } from '@/systems/region/winChance';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionBattle, RegionPoi } from '@/types/region.types';

const start = 10 * 60 * 60_000;
const interval = 5 * 60_000;

function party(x: number, headcount: number, fighterPower = 1) {
  return {
    position: { x, y: 200 },
    discoveryState: 'revealed',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 10,
    ...createTestGroup({ headcount, fighterPower }),
  } satisfies RegionPoi;
}

function startBattle(seed: number, a: ReturnType<typeof party>, b: ReturnType<typeof party>) {
  configureGameRng({ mode: 'seeded', seed });
  const pois = { a, b };
  const battle = createRegionBattle(pois, contacts.battleContact('a', 'b'), start);
  return { battle, tick: () => resolveRegionBattleTick(pois, battle) };
}

function expectDrawCount(seed: number, count: number) {
  const reference = createSeededRng(seed);
  for (let i = 0; i < count; i++) reference();
  expect(gameRng()).toBe(reference());
}

function squadBattle(seed: number, pois: Record<string, ReturnType<typeof party>>, time = start) {
  configureGameRng({ mode: 'seeded', seed });
  const battle = createRegionBattle(pois, contacts.battleContact('a', 'b'), time);
  if (pois.c) battle.sides[0].push(createParticipant('c', pois.c));
  if (pois.d) battle.sides[1].push(createParticipant('d', pois.d));
  const snapshot = testRegionSnapshot(pois, { width: 1600, height: 1600 }, time, [battle]);
  function tick() {
    snapshot.currentTime += interval;
    const before = snapshot.defeatedPoiIds.length;
    resolveBattleTicks(snapshot, snapshot.currentTime);
    return snapshot.defeatedPoiIds.slice(before);
  }
  return { battle, snapshot, tick };
}

afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Battlefield chance', () => {
  it.each([
    [0, 0],
    [1, 0.15],
    [2, 0.2775],
    [5, 0.5562946875],
    [10, 0.8031255956592773],
  ])('combines the chance for %i casualties', (deaths, expected) => {
    expect(battlefieldChance(deaths)).toBeCloseTo(expected, 12);
  });

  it.each([
    { withdrawn: false, lost: 0, seed: 6 },
    { withdrawn: false, lost: 1, seed: 11 },
    { withdrawn: true, lost: 0, seed: 8 },
    { withdrawn: true, lost: 1, seed: 8 },
  ])(
    'counts only combat losses of an ally (withdrawn $withdrawn, lost $lost)',
    ({ withdrawn, lost, seed }) => {
      const c = party(100, 3);
      // Во всех трёх составах бросок места попадает между 15% и 27,75%.
      const attackers = 6 + (withdrawn ? 0 : 3 - lost);
      const { snapshot, tick } = squadBattle(seed, {
        a: party(100, 6, 4),
        b: party(120, 1),
        c,
      });
      // Потери союзника к началу последнего тика.
      c.group.headcount -= lost;
      if (withdrawn) {
        withdrawBattleGroup(snapshot.activeBattles, 'c', c.group.headcount, c.regionLevelOverrides);
        delete snapshot.pois.c;
      }

      expect(tick()).toEqual(['b']);
      expect(Object.keys(snapshot.pois).filter((id) => snapshot.pois[id].group)).toEqual(
        withdrawn ? ['a'] : ['a', 'c'],
      );
      const places = Object.values(snapshot.pois).filter((poi) => poi.templateId === 'battlefield');
      expect(places).toHaveLength(lost === 1 ? 1 : 0);
      expectDrawCount(seed, 1 + (attackers - 1) + attackers + 1 + 1);
    },
  );
});

describe('Multiple groups on a battle side', () => {
  it('carries surplus damage across groups and retains the wound on the middle fighter', () => {
    const b = party(120, 2);
    const d = party(120, 1, 4);
    const { battle, tick } = squadBattle(3, { a: party(100, 1, 3), b, d });
    // Первая очередь B, D, B. В двух раундах A наносит по 3 единицы урона.
    expect(battle.queues).toBeNull();
    expect(tick()).toEqual([]);
    expect(battle.queues?.[1]).toEqual([
      { poiId: 'd', damageTaken: 2 },
      { poiId: 'b', damageTaken: 0 },
    ]);
    expect([b.group.headcount, d.group.headcount]).toEqual([1, 1]);
    expect(tick()).toEqual(['b', 'd']);
    expect([b.group.headcount, d.group.headcount]).toEqual([0, 0]);
    expectDrawCount(3, 1 + 2 + 4 + 3 + 1);
  });

  it('uses only living nominal composition regardless of accuracy, wounds and queue order', () => {
    const { snapshot, battle, tick } = squadBattle(3, {
      a: party(100, 1, 3),
      b: party(120, 2),
      d: party(120, 1, 4),
    });
    const forecast = (current: RegionBattle) => winChance(...battleMembers(snapshot.pois, current));
    const opening = forecast(battle);
    tick();
    const current = forecast(battle);
    expect(current).not.toBe(opening);
    expect(battleMembers(snapshot.pois, battle)[1].map(groupComposition)).toEqual([
      { headcount: 1, fighterPower: 1 },
      { headcount: 1, fighterPower: 4 },
    ]);
    const [us, enemy] = battle.sides;
    for (const advantage of [0, 1, null] as const) {
      const changed = { ...battle, advantage, queues: null };
      expect(forecast({ ...changed, sides: [us, enemy.slice().reverse()] })).toBeCloseTo(
        current,
        12,
      );
    }
    expectDrawCount(3, 1 + 2 + 4);
  });

  it.each([false, true])(
    'orders both sides by ID and keeps all winners (reverse %s)',
    (reverse) => {
      const a = party(100, 3);
      const b = party(120, 1);
      const c = party(100, 2, 2);
      const d = party(120, 3);
      b.regionLevelOverrides = { techLevel: 8, prosperity: 0, threat: 9, contamination: 5 };
      d.regionLevelOverrides = { techLevel: 0, prosperity: 8, threat: 7, contamination: 4 };
      const { battle, snapshot, tick } = squadBattle(9861, { d, c, b, a });
      if (reverse) for (const side of battle.sides) side.reverse();

      expect(tick()).toEqual(['b']);
      expect(snapshot.activeBattles).toHaveLength(1);
      expect(snapshot.pois.b).toBeUndefined();
      expect(snapshot.nextDynamicPoiSequence).toBe(1);
      expect(battle.departed).toEqual([
        {
          lost: 1,
          techLevel: b.regionLevelOverrides.techLevel,
          prosperity: b.regionLevelOverrides.prosperity,
          threat: b.regionLevelOverrides.threat,
        },
      ]);
      expect(d.group.headcount).toBe(1);
      b.regionLevelOverrides.techLevel = 0;
      expect(tick()).toEqual(['d']);
      expect(snapshot.currentTime).toBe(start + 2 * interval);
      expect(battle.sides[0].map((p) => p.poiId)).toEqual(['a', 'c']);
      expect(snapshot.activeBattles).toEqual([]);
      // Бросок 0.453 проходит за всех четверых, без погибшего в первом тике шанса 38.59% мало.
      expect(snapshot.pois['dynamic:0-0:1'].regionLevelOverrides).toEqual({
        techLevel: 2,
        prosperity: 6,
        threat: 4,
      });
      expectDrawCount(9861, 24);
    },
  );

  it('preserves the original sides and stops waiting when the initiator dies mid-battle', () => {
    configureGameRng({ mode: 'seeded', seed: 9861 });
    const pois = {
      a: party(100, 3),
      b: party(120, 1),
      c: party(100, 2, 2),
      d: party(120, 3),
      watcher: party(300, 1),
    };
    observe(pois, 'watcher', 'b');
    const snapshot = testRegionSnapshot(pois, { width: 1600, height: 1600 }, 0);
    const [battle] = contacts.startGroupBattles(
      pois,
      snapshot.activeBattles,
      [contacts.battleContact('b', 'a')],
      0,
    );
    battle.sides[0].push(createParticipant('c', pois.c));
    battle.sides[1].push(createParticipant('d', pois.d));
    const { awareness } = pois.watcher.group;
    expect(awareness.maneuver).toEqual({ type: 'waitForBattle', targetId: 'b' });

    const step = planGroupStep(snapshot);
    expect(step.minutes).toBe(5);
    // Пока бой продолжается, гибель цели снимает ожидание без второго обхода свободных групп.
    const resume = vi.spyOn(contacts, 'resumeWaitingGroups');
    step.finish(step.minutes);
    expect(snapshot.defeatedPoiIds).toEqual(['b']);
    expect(resume).not.toHaveBeenCalled();
    expect(awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(awareness.observations.b).toBeUndefined();
    expect(battle).toMatchObject({ pair: ['a', 'b'], initiatorId: 'b' });
    const defense = findEscortDefense(snapshot.activeBattles, {
      type: 'escort',
      escortTargetId: 'a',
      followDistance: 74,
    });
    expect(defense).toEqual({ battle, side: 0 });
    expectBattleQueues(snapshot, battle);
  });

  it('reassesses only the freed target when simultaneous losses end one battle', () => {
    configureGameRng({ mode: 'seeded', seed: 9 });
    const pois = {
      a: party(100, 1),
      b: party(100, 1),
      c: party(900, 1),
      d: party(900, 1),
      e: party(900, 1),
      x: party(300, 1),
      y: party(700, 1),
    };
    observe(pois, 'x', 'a');
    observe(pois, 'y', 'd');
    const snapshot = testRegionSnapshot(pois, { width: 1600, height: 1600 }, 0);
    const [, second] = contacts.startGroupBattles(
      pois,
      snapshot.activeBattles,
      [contacts.battleContact('a', 'b'), contacts.battleContact('d', 'c')],
      0,
    );
    second.sides[0].push(createParticipant('e', pois.e));

    const step = planGroupStep(snapshot);
    step.finish(step.minutes);
    expect(snapshot.defeatedPoiIds).toEqual(['b', 'c']);
    expect(snapshot.activeBattles).toEqual([second]);
    expect(pois.x.group.awareness.observations.a).toMatchObject({
      lastSeenAt: interval,
      intent: 'hostile',
    });
    expect(pois.y.group.awareness.maneuver).toEqual({ type: 'waitForBattle', targetId: 'd' });
    expectBattleQueues(snapshot, second);
    // Два преимущества, пять выстрелов, одно место битвы, одна перестановка и одно действие.
    expectDrawCount(9, 10);
  });

  it('keeps both eliminations across midnight and a full day away', () => {
    const time = new Date('2069-05-10T23:55:00').getTime();
    const { snapshot } = squadBattle(
      9861,
      {
        a: party(100, 3),
        b: party(120, 1),
        c: party(100, 2, 2),
        d: party(120, 3),
      },
      time,
    );
    snapshot.currentTime = time + interval;
    catchUpGroups(snapshot, 5);
    expect(snapshot.defeatedPoiIds).toEqual(['b']);
    expect(snapshot.activeBattles).toHaveLength(1);
    expect(snapshot.pois['dynamic:0-0:1']).toBeUndefined();
    snapshot.currentTime += interval;
    catchUpGroups(snapshot, 5, undefined, time);
    expect(snapshot.defeatedPoiIds).toEqual(['b', 'd']);
    expect(snapshot.activeBattles).toEqual([]);
    expect(snapshot.pois['dynamic:0-0:1'].templateId).toBe('battlefield');
    snapshot.currentTime += 1440 * 60000;
    catchUpGroups(snapshot, 1440, undefined, time);
    expect(snapshot.defeatedPoiIds).toEqual(['b', 'd']);
    expect(Object.keys(snapshot.pois)).toEqual(['a', 'c', 'dynamic:0-0:1']);
    expectDrawCount(9861, 24);
  });

  it('reports casualties from both volleys even when the remaining defenders win', () => {
    const { tick, battle } = squadBattle(208, {
      a: party(100, 2),
      b: party(120, 1),
      d: party(120, 3, 2),
    });
    expect(tick()).toEqual(['a', 'b']);
    expect(battle.sides[1].map((p) => p.poiId)).toEqual(['d']);
    expectDrawCount(208, 12);
  });

  it.each([
    [5.99, 3],
    [6, 2],
    [6.01, 2],
  ])('combines hits of power 4 and %f against 10 before rounding', (power, survivors) => {
    const b = party(120, 3, 10);
    const { battle, tick } = squadBattle(12, { a: party(100, 1, 4), b, c: party(100, 1, power) });
    tick();
    expect(battle.queues?.[1][0].damageTaken).toBeCloseTo(4 + power - (3 - survivors) * 10, 10);
    expect(b.group.headcount).toBe(survivors);
  });

  it('does not leave a fourth survivor at the fractional power boundary', () => {
    const power = (threat: number, techLevel: number) =>
      resolveGroupCharacteristics('caravan', { threat, techLevel, prosperity: 0, contamination: 0 })
        .fighterPower;
    const b = party(120, 6, power(6, 0));
    const { battle, tick } = startBattle(4, party(100, 1, power(9, 6)), b);
    tick();
    expect(b.group.headcount).toBe(2);
    expect(battle.queues?.[1]).toEqual([
      { poiId: 'b', damageTaken: 0 },
      { poiId: 'b', damageTaken: 0 },
    ]);
  });

  it('clears 112 fighters without a rounding survivor or a wound on the next fighter', () => {
    // У сильного отряда 28 попаданий. Каждое снимает ровно четыре полных здоровья.
    const b = party(120, 115, 4 ** (4 / 9));
    const { battle, tick } = startBattle(23, party(100, 100, 4 ** (13 / 9)), b);
    tick();
    expect(b.group.headcount).toBe(3);
    expect(battle.queues?.[1]).toEqual([
      { poiId: 'b', damageTaken: 0 },
      { poiId: 'b', damageTaken: 0 },
      { poiId: 'b', damageTaken: 0 },
    ]);
  });

  it('keeps wounded survivors in order when another group is withdrawn after a volley', () => {
    const b = party(120, 2);
    const d = party(120, 1, 4);
    const { battle, snapshot, tick } = squadBattle(3, { a: party(100, 1, 3), b, d });
    tick();
    expectBattleQueues(snapshot, battle);
    withdrawBattleGroup(snapshot.activeBattles, 'b', b.group.headcount, b.regionLevelOverrides);
    expectBattleQueues(snapshot, battle);
    expect(battle.queues?.[1]).toEqual([{ poiId: 'd', damageTaken: 2 }]);
    expect(battle.startedAt).toBe(start);
    expect(battle.departed).toMatchObject([{ lost: 1 }]);
    expectDrawCount(3, 7);
  });

  it('keeps combat losses on withdrawal and cancels without a roll when the side empties', () => {
    const b = party(120, 1);
    const d = party(120, 3);
    const { battle, snapshot } = squadBattle(45, { a: party(100, 6), b, d });
    d.group.headcount = 2;
    withdrawBattleGroup(snapshot.activeBattles, 'd', d.group.headcount, d.regionLevelOverrides);
    expect(battle.departed).toEqual([
      {
        lost: 1,
        techLevel: d.regionLevelOverrides.techLevel,
        prosperity: d.regionLevelOverrides.prosperity,
        threat: d.regionLevelOverrides.threat,
      },
    ]);
    expect(snapshot.activeBattles).toHaveLength(1);
    withdrawBattleGroup(snapshot.activeBattles, 'b', b.group.headcount, b.regionLevelOverrides);
    expect(snapshot.activeBattles).toEqual([]);
    resolveBattleTicks(snapshot, start + interval);
    expect(snapshot.defeatedPoiIds).toEqual([]);
    expect(snapshot.nextDynamicPoiSequence).toBe(1);
    expectDrawCount(45, 1);
  });
});

describe('Regional NPC battle', () => {
  it('gives each battle a full interval before joining the shared volley schedule', () => {
    configureGameRng({ mode: 'seeded', seed: 812 });
    const pois = {
      a: party(100, 10),
      b: party(100, 10),
      c: party(500, 10),
      d: party(500, 10),
      e: party(900, 10),
      f: party(900, 10),
    };
    const first = createRegionBattle(pois, contacts.battleContact('a', 'b'), 0);
    const second = createRegionBattle(pois, contacts.battleContact('c', 'd'), 1);
    const third = createRegionBattle(pois, contacts.battleContact('e', 'f'), interval - 1);
    const sim = testRegionSimulation({
      pois,
      currentTime: interval - 1,
      activeBattles: [first, second, third],
    });
    const closed = structuredClone(sim);
    const oneMs = 1 / 60_000;
    configureGameRng({ mode: 'seeded', seed: 1 });
    // В 00:05 второму бою не хватает одной миллисекунды, третий только начался.
    advance(sim, oneMs);
    expectBattleQueues(sim, first);
    advance(sim, 5 - oneMs);
    expect([second.queues, third.queues]).toEqual([null, null]);
    advance(sim, oneMs);
    expectBattleQueues(sim, second);
    expectBattleQueues(sim, third);
    const next = gameRng();

    configureGameRng({ mode: 'seeded', seed: 1 });
    advanceClosed(closed, 5 + oneMs);
    expect(closed.activeBattles).toEqual(sim.activeBattles);
    expect(closed.pois).toEqual(sim.pois);
    expect(gameRng()).toBe(next);
  });

  it.each([0, 1440])('resumes an off-grid battle after %i minutes away', (elapsed) => {
    const origin = elapsed * 60_000;
    const { snapshot, battle } = squadBattle(
      27,
      { a: party(100, 1), b: party(120, 1) },
      origin + 2 * 60_000,
    );
    snapshot.currentTime = origin + interval;
    catchUpGroups(snapshot, 3, undefined, 0);
    expect(battle.queues).toBeNull();
    const resumed = structuredClone(snapshot);
    resumed.currentTime += interval;
    catchUpGroups(resumed, 5, undefined, 0);
    expect(resumed.activeBattles).toEqual([]);
    expect(resumed.defeatedPoiIds).toEqual(['a', 'b']);
    expect(resumed.currentTime).toBe(origin + 2 * interval);
    expect(resumed.pois['dynamic:0-0:1'].templateId).toBe('battlefield');
    expectDrawCount(27, 4);
  });

  it.each([
    { seed: 27, places: 1 },
    { seed: 278, places: 0 },
  ])('closes mutual destruction and rolls once for two deaths (seed $seed)', ({ seed, places }) => {
    const { snapshot, battle, tick } = squadBattle(seed, { a: party(100, 1), b: party(120, 1) });
    expect(tick()).toEqual(['a', 'b']);
    expect(snapshot.currentTime).toBe(start + interval);
    expect(snapshot.activeBattles).toEqual([]);
    expect(battle.queues).toEqual([[], []]);
    expect(tick()).toEqual([]);
    expect(Object.values(snapshot.pois).map((poi) => poi.templateId)).toEqual(
      Array(places).fill('battlefield'),
    );
    expectDrawCount(seed, 4);
  });

  it('weights the battlefield by actual casualties and keeps the levels after later losses', () => {
    const a = party(100, 6, 2);
    const b = party(120, 10);
    a.regionLevelOverrides = { techLevel: 5, prosperity: 9, threat: 9, contamination: 5 };
    b.regionLevelOverrides = { techLevel: 2, prosperity: 0, threat: 2, contamination: 7 };
    const { battle } = startBattle(38, a, b);
    battle.discoveryState = 'unknown';
    const snapshot = testRegionSnapshot({ a, b }, { width: 1600, height: 1600 }, start, [battle]);
    for (let tick = 1; tick <= 7; tick++) {
      snapshot.currentTime = start + tick * interval;
      resolveBattleTicks(snapshot, snapshot.currentTime);
      if (tick < 7) expect(snapshot.pois['dynamic:0-0:1']).toBeUndefined();
    }

    expectDrawCount(38, 90);
    expect(a.group.headcount).toBe(3);
    expect(b.group.headcount).toBe(0);
    expect(snapshot.pois.b).toBeUndefined();
    const site = snapshot.pois['dynamic:0-0:1'];
    expect(site).toMatchObject({
      templateId: 'battlefield',
      discoveryState: 'revealed',
      position: { x: 110, y: 200 },
    });
    // Потери 3 и 10. Уровни равны round(35 / 13), round(27 / 13) и round(11 / 2).
    const regionLevels = { techLevel: 3, prosperity: 2, threat: 6 };
    expect(site.regionLevelOverrides).toEqual(regionLevels);
    a.group.headcount = 1;
    a.position.x = 700;
    expect(site.regionLevelOverrides).toEqual(regionLevels);
    expect(site.position).toEqual({ x: 110, y: 200 });
  });

  it.each([14, 0])(
    'rolls once after victory and leaves uninjured fighters out of the loot weights (seed %i)',
    (seed) => {
      const a = party(100, 6, 4);
      const b = party(120, 1);
      a.regionLevelOverrides = { techLevel: 5, prosperity: 9, threat: 9, contamination: 5 };
      b.regionLevelOverrides = { techLevel: 2, prosperity: 0, threat: 2, contamination: 7 };
      const { battle } = startBattle(seed, a, b);
      battle.discoveryState = 'hidden';
      const snapshot = testRegionSnapshot(
        { a, b },
        { width: 1600, height: 1600 },
        start + interval,
        [battle],
      );
      resolveBattleTicks(snapshot, snapshot.currentTime);
      expect(snapshot.defeatedPoiIds).toEqual(['b']);
      resolveBattleTicks(snapshot, snapshot.currentTime);
      expect(snapshot.defeatedPoiIds).toEqual(['b']);
      // Условия, пять перестановок, семь выстрелов, одна проверка места.
      expectDrawCount(seed, 14);
      expect(a.group.headcount).toBe(6);
      expect(snapshot.pois.b).toBeUndefined();
      if (seed === 14) {
        const site = snapshot.pois['dynamic:0-0:1'];
        expect(site.discoveryState).toBe('hidden');
        expect(site.regionLevelOverrides).toEqual({ techLevel: 2, prosperity: 0, threat: 6 });
      } else {
        expect(Object.keys(snapshot.pois)).toEqual(['a']);
        expect(snapshot.nextDynamicPoiSequence).toBe(1);
      }
    },
  );

  it('fixes the center, order and initial numbers for a full interval after contact', () => {
    const a = party(100, 2);
    const b = party(120, 4);
    b.position.y = 210;
    const { battle } = startBattle(45, a, b);
    expect(battle).toMatchObject({
      initiatorId: 'a',
      position: { x: 110, y: 205 },
      discoveryState: 'revealed',
      startedAt: start,
      queues: null,
      sides: [[{ poiId: 'a', initialHeadcount: 2 }], [{ poiId: 'b', initialHeadcount: 4 }]],
    });
    expectDrawCount(45, 1);
    configureGameRng({ mode: 'seeded', seed: 45 });
    expect(createRegionBattle({ b, a }, contacts.battleContact('b', 'a'), start)).toEqual({
      ...battle,
      initiatorId: 'b',
    });
    const unknown = { ...a, discoveryState: 'unknown' } as const;
    expect(
      createRegionBattle({ a: unknown, b }, contacts.battleContact('a', 'b'), start).discoveryState,
    ).toBe('hidden');
    a.position.x = 0;
    expect(battle.position.x).toBe(110);
  });

  it.each([
    // У каждой стороны выпадают и порог попадания, и следующее за ним число.
    { seed: 191, advantage: 0 }, // A: 4, 4, 3, 6. B: 1, 2, 2, 11.
    { seed: 701, advantage: null }, // A: 3, 11, 6, 2. B: 9, 2, 10, 3.
    { seed: 3705, advantage: 1 }, // A: 2, 1, 7, 6. B: 3, 4, 6, 5.
  ])('uses the inclusive d12 thresholds for advantage $advantage', ({ seed, advantage }) => {
    const a = party(100, 4);
    const b = party(120, 4);
    const { battle, tick } = startBattle(seed, a, b);
    expect(battle.advantage).toBe(advantage);
    expect(tick()).toEqual([]);
    expect(battle.queues?.map((q) => q.length)).toEqual([3, 3]);
    expect([a.group.headcount, b.group.headcount]).toEqual([3, 3]);
    expectDrawCount(seed, 1 + 6 + 4 + 4);
  });

  it('advances an empty tick, then ends the duel on the next simultaneous volley', () => {
    const a = party(100, 1);
    const b = party(120, 1);
    const { battle, tick } = startBattle(87, a, b);
    expect(tick()).toEqual([]);
    expect(battle.queues?.flat().map(({ damageTaken }) => damageTaken)).toEqual([0, 0]);
    expect(tick()).toEqual(['a']);
    expect([a.group.headcount, b.group.headcount]).toEqual([0, 1]);
    expect(battle.advantage).toBe(0);
    expectDrawCount(87, 1 + 2 + 2);
  });

  it('allows all five mortally hit fighters to fire at full strength', () => {
    const a = party(100, 3, 16);
    const b = party(120, 5);
    const { battle, tick } = startBattle(3, a, b);
    expect(tick()).toEqual(['b']);
    expect(battle.sides[1]).toEqual([]);
    expect(battle.departed).toEqual([
      {
        lost: 5,
        techLevel: b.regionLevelOverrides.techLevel,
        prosperity: b.regionLevelOverrides.prosperity,
        threat: b.regionLevelOverrides.threat,
      },
    ]);
    expect([a.group.headcount, b.group.headcount]).toEqual([3, 0]);
    expect(battle.queues?.[0][0].damageTaken).toBe(1);
    expectDrawCount(3, 1 + 6 + 3 + 5);
  });

  it('moves the remaining two damage to the next fighter and rolls all four defenders', () => {
    const a = party(100, 2, 10);
    const b = party(120, 4, 4);
    const { battle, tick } = startBattle(12, a, b);
    expect(tick()).toEqual([]);
    expect(battle.queues?.[1][0].damageTaken).toBe(2);
    expect(b.group.headcount).toBe(2);
    expectDrawCount(12, 1 + 4 + 2 + 4);
  });

  it('accumulates hits of power 4 against 10 without deducting earlier losses twice', () => {
    const b = party(120, 5, 10);
    const { battle, tick } = startBattle(553, party(100, 7, 4), b);
    for (const [hits, survivors] of [
      [1, 5],
      [2, 5],
      [3, 4],
      [5, 3],
    ]) {
      expect(tick()).toEqual([]);
      expect(battle.queues?.[1][0].damageTaken).toBe((hits * 4) % 10);
      expect(b.group.headcount).toBe(survivors);
      expect(groupPower(b.group)).toBe(survivors * 10);
    }
    expect(battle.startedAt).toBe(start);
  });

  it('leaves three of ten defenders after seven hits with equal fractional fighter power', () => {
    const { fighterPower } = resolveGroupCharacteristics('caravan', {
      threat: 1,
      techLevel: 2,
      prosperity: 3,
      contamination: 0,
    });
    const b = party(120, 10, fighterPower);
    const { battle, tick } = startBattle(10, party(100, 18, fighterPower), b);
    expect(tick()).toEqual([]);
    expect(battle.queues?.[1]).toHaveLength(3);
    expect(battle.queues?.[1][0].damageTaken).toBe(0);
    expect(b.group.headcount).toBe(3);
  });

  it('carries survivors into a new battle without carrying partial damage', () => {
    const b = party(120, 5, 10);
    const { battle, tick } = startBattle(8070, party(100, 3, 4), b);
    expect(tick()).toEqual(['a']);
    expect(battle.queues?.[1][0].damageTaken).toBe(2);
    expect(b.group.headcount).toBe(4);
    const next = createRegionBattle(
      { b, c: party(100, 3, 4) },
      contacts.battleContact('b', 'c'),
      start + interval,
    );
    expect(battleKey(next)).not.toBe(battleKey(battle));
    expect(next.sides[0][0]).toEqual({ poiId: 'b', initialHeadcount: 4 });
    expect(next.queues).toBeNull();
    expect(next.startedAt).toBe(start + interval);
  });
});
