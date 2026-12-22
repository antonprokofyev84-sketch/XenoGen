import { afterEach, describe, expect, it } from 'vitest';

import { battlefieldChance } from '@/systems/region/battlefield';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import {
  createParticipant,
  createRegionBattle,
  resolveBattleTicks,
  resolveRegionBattleTick,
  withdrawBattleGroup,
} from '@/systems/region/groupBattle';
import { groupPower, resolveGroupCharacteristics } from '@/systems/region/groupCharacteristics';
import { battleContact } from '@/systems/region/groupContacts';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionPoi } from '@/types/region.types';

const start = 10 * 60 * 60_000 + 2 * 60_000;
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
  const battle = createRegionBattle(pois, battleContact('a', 'b'), start);
  return { battle, tick: () => resolveRegionBattleTick(pois, battle) };
}

function expectDrawCount(seed: number, count: number) {
  const reference = createSeededRng(seed);
  for (let i = 0; i < count; i++) reference();
  expect(gameRng()).toBe(reference());
}

function squadBattle(seed: number, pois: Record<string, ReturnType<typeof party>>, time = start) {
  configureGameRng({ mode: 'seeded', seed });
  const battle = createRegionBattle(pois, battleContact('a', 'b'), time);
  if (pois.c) battle.sides[0].push(createParticipant('c', pois.c));
  if (pois.d) battle.sides[1].push(createParticipant('d', pois.d));
  const snapshot = testRegionSnapshot(pois, { width: 1600, height: 1600 }, time, [battle]);
  return { battle, snapshot, tick: () => resolveBattleTicks(snapshot, battle.nextTickAt) };
}

afterEach(() => configureGameRng({ mode: 'random' }));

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
    { withdrawn: false, lost: 0 },
    { withdrawn: false, lost: 1 },
    { withdrawn: true, lost: 0 },
    { withdrawn: true, lost: 1 },
  ])(
    'counts only combat losses of an ally (withdrawn $withdrawn, lost $lost)',
    ({ withdrawn, lost }) => {
      const c = party(100, 3);
      const { battle, snapshot, tick } = squadBattle(3, {
        a: party(100, 6, 4),
        b: party(120, 1),
        c,
      });
      // Потери союзника к началу последнего тика.
      c.group.headcount -= lost;
      battle.sides[0][1].damageTaken = lost;
      if (withdrawn) {
        withdrawBattleGroup(snapshot.activeBattles, 'c', c.group.headcount, c.regionLevelOverrides);
        delete snapshot.pois.c;
      }

      expect(tick()).toMatchObject([
        { winnerIds: withdrawn ? ['a'] : ['a', 'c'], loserIds: ['b'] },
      ]);
      // Бросок 0.2633 выше 15% за одного погибшего и ниже 27.75% за двоих.
      const places = Object.values(snapshot.pois).filter((poi) => poi.templateId === 'battlefield');
      expect(places).toHaveLength(lost === 1 ? 1 : 0);
      expectDrawCount(3, 9);
    },
  );
});

describe('Multiple groups on a battle side', () => {
  it('updates target weights after each hit and lets only survivors reply', () => {
    const a = party(100, 6);
    const b = party(120, 1);
    const d = party(120, 3);
    const { battle, tick } = squadBattle(445, { a, b, d });
    // 0.441 попадает в d при весах 1:3. После потери бойца 0.301 попадает в b при 1:2.
    expect(tick()).toMatchObject([{ time: start + interval, winnerIds: [], loserIds: ['b'] }]);
    expect(battle.sides[1]).toEqual([{ poiId: 'd', initialHeadcount: 3, damageTaken: 1 }]);
    expect(d.group.headcount).toBe(2);
    expectDrawCount(445, 1 + 1 + 6 + 2 + 2);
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
      const { battle, snapshot, tick } = squadBattle(10, { d, c, b, a });
      if (reverse) for (const side of battle.sides) side.reverse();

      expect(tick()).toMatchObject([{ winnerIds: [], loserIds: ['b'] }]);
      expect(snapshot.pois.b).toBeUndefined();
      expect(snapshot.nextDynamicPoiSequence).toBe(1);
      expect(battle.departed).toEqual([
        { poiId: 'b', lost: 1, regionLevels: b.regionLevelOverrides },
      ]);
      expect(battle.nextTickAt).toBe(start + 2 * interval);
      expect(d.group.headcount).toBe(1);
      b.regionLevelOverrides.techLevel = 0;
      expect(tick()).toMatchObject([
        { winnerIds: ['a', 'c'], loserIds: ['d'], time: start + 2 * interval },
      ]);
      expect(snapshot.activeBattles).toEqual([]);
      // Бросок 0.389 проходит за всех четверых, без погибшего в первом тике шанса 38.59% мало.
      expect(snapshot.pois['dynamic:0-0:1'].regionLevelOverrides).toEqual({
        techLevel: 2,
        prosperity: 6,
        threat: 4,
      });
      expectDrawCount(10, 21);
    },
  );

  it('keeps both eliminations across midnight and a full day away', () => {
    const time = new Date('2069-05-10T23:55:00').getTime();
    const { snapshot } = squadBattle(
      8,
      {
        a: party(100, 3),
        b: party(120, 1),
        c: party(100, 2, 2),
        d: party(120, 3),
      },
      time,
    );
    const minutes = 1440 + 10;
    snapshot.currentTime = time + minutes * 60_000;
    expect(catchUpGroups(snapshot, minutes)).toMatchObject([
      { winnerIds: [], loserIds: ['b'], time: time + interval },
      { winnerIds: ['a', 'c'], loserIds: ['d'], time: time + 2 * interval },
    ]);
    expect(snapshot.pois['dynamic:0-0:1'].createdAt).toBe(time + 2 * interval);
    expect(Object.keys(snapshot.pois)).toEqual(['a', 'c', 'dynamic:0-0:1']);
    expectDrawCount(8, 18);
  });

  it('reports casualties from both volleys even when the remaining defenders win', () => {
    const { tick } = squadBattle(4, { a: party(100, 2), b: party(120, 1), d: party(120, 3, 2) });
    expect(tick()).toMatchObject([{ winnerIds: ['d'], loserIds: ['b', 'a'] }]);
    expectDrawCount(4, 9);
  });

  it.each([
    [5.99, 3],
    [6, 2],
    [6.01, 2],
  ])('combines hits of power 4 and %f against 10 before rounding', (power, survivors) => {
    const b = party(120, 3, 10);
    const { battle, tick } = squadBattle(13, { a: party(100, 1, 4), b, c: party(100, 1, power) });
    tick();
    expect(battle.sides[1][0].damageTaken).toBeCloseTo((4 + power) / 10, 10);
    expect(b.group.headcount).toBe(survivors);
  });

  it('counts ten tenths as a casualty across volleys', () => {
    const b = party(120, 3, 10);
    const { battle, tick } = startBattle(13, party(100, 1), b);
    for (let i = 0; i < 9; i++) battle.sides[1][0].damageTaken += 0.1;
    tick();
    expect(b.group.headcount).toBe(2);
  });

  it('keeps combat losses on withdrawal and cancels without a roll when the side empties', () => {
    const b = party(120, 1);
    const d = party(120, 3);
    const { battle, snapshot } = squadBattle(45, { a: party(100, 6), b, d });
    d.group.headcount = 2;
    withdrawBattleGroup(snapshot.activeBattles, 'd', d.group.headcount, d.regionLevelOverrides);
    expect(battle.departed).toEqual([
      { poiId: 'd', lost: 1, regionLevels: d.regionLevelOverrides },
    ]);
    expect(snapshot.activeBattles).toHaveLength(1);
    withdrawBattleGroup(snapshot.activeBattles, 'b', b.group.headcount, b.regionLevelOverrides);
    expect(snapshot.activeBattles).toEqual([]);
    expect(resolveBattleTicks(snapshot, start + interval)).toEqual([]);
    expect(snapshot.nextDynamicPoiSequence).toBe(1);
    expectDrawCount(45, 1);
  });
});

describe('Regional NPC battle', () => {
  it('weights the battlefield by actual casualties and keeps the levels after later losses', () => {
    const a = party(100, 6, 2);
    const b = party(120, 10);
    a.regionLevelOverrides = { techLevel: 5, prosperity: 9, threat: 9, contamination: 5 };
    b.regionLevelOverrides = { techLevel: 2, prosperity: 0, threat: 2, contamination: 7 };
    const { battle } = startBattle(11, a, b);
    battle.discoveryState = 'unknown';
    const snapshot = testRegionSnapshot({ a, b }, { width: 1600, height: 1600 }, start, [battle]);
    for (let tick = 1; tick <= 7; tick++) {
      snapshot.currentTime = start + tick * interval;
      resolveBattleTicks(snapshot, snapshot.currentTime);
    }

    expectDrawCount(11, 72);
    expect(a.group.headcount).toBe(3);
    expect(b.group.headcount).toBe(0);
    expect(snapshot.pois.b).toBeUndefined();
    const site = snapshot.pois['dynamic:0-0:1'];
    expect(site).toMatchObject({
      templateId: 'battlefield',
      discoveryState: 'revealed',
      position: { x: 110, y: 200 },
      createdAt: start + 7 * interval,
    });
    // Потери 3 и 10. Уровни равны round(35 / 13), round(27 / 13) и round(11 / 2).
    const regionLevels = { techLevel: 3, prosperity: 2, threat: 6 };
    expect(site.regionLevelOverrides).toEqual(regionLevels);
    a.group.headcount = 1;
    a.position.x = 700;
    expect(site.regionLevelOverrides).toEqual(regionLevels);
    expect(site.position).toEqual({ x: 110, y: 200 });
  });

  it.each([140, 6])(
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
      expect(resolveBattleTicks(snapshot, snapshot.currentTime)).toMatchObject([
        { winnerIds: ['a'], loserIds: ['b'] },
      ]);
      expect(resolveBattleTicks(snapshot, snapshot.currentTime)).toEqual([]);
      // Один бросок условий, инициатива, шесть атак и единственная проверка места.
      expectDrawCount(seed, 9);
      expect(a.group.headcount).toBe(6);
      expect(snapshot.pois.b).toBeUndefined();
      if (seed === 140) {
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
      nextTickAt: start + interval,
      sides: [
        [{ poiId: 'a', initialHeadcount: 2, damageTaken: 0 }],
        [{ poiId: 'b', initialHeadcount: 4, damageTaken: 0 }],
      ],
    });
    expectDrawCount(45, 1);
    configureGameRng({ mode: 'seeded', seed: 45 });
    expect(createRegionBattle({ b, a }, battleContact('b', 'a'), start)).toEqual({
      ...battle,
      initiatorId: 'b',
      defendingSide: 0,
    });
    const unknown = { ...a, discoveryState: 'unknown' } as const;
    expect(
      createRegionBattle({ a: unknown, b }, battleContact('a', 'b'), start).discoveryState,
    ).toBe('hidden');
    a.position.x = 0;
    expect(battle.position.x).toBe(110);
  });

  it.each([
    // У каждой стороны выпадают и порог попадания, и следующее за ним число.
    { seed: 5510, advantage: 0 }, // B: 3, 6, 2, 1. A: 3, 4, 6.
    { seed: 513, advantage: null }, // A: 2, 3, 3, 5. B: 2, 3, 5.
    { seed: 420, advantage: 1 }, // B: 5, 4, 12, 3. A: 2, 1, 5.
  ])('uses the inclusive d12 thresholds for advantage $advantage', ({ seed, advantage }) => {
    const a = party(100, 4);
    const b = party(120, 4);
    const { battle, tick } = startBattle(seed, a, b);
    expect(battle.advantage).toBe(advantage);
    expect(tick()).toBeUndefined();
    expect(battle.sides.flat().map(({ damageTaken }) => damageTaken)).toEqual([1, 1]);
    expect([a.group.headcount, b.group.headcount]).toEqual([3, 3]);
    expectDrawCount(seed, 1 + 1 + 4 + 3);
  });

  it('advances an empty tick, then lets the return volley win the duel', () => {
    const a = party(100, 1);
    const b = party(120, 1);
    const { battle, tick } = startBattle(45, a, b);
    expect(tick()).toBeUndefined();
    expect(battle.sides.flat().map(({ damageTaken }) => damageTaken)).toEqual([0, 0]);
    expect(battle.nextTickAt).toBe(start + 2 * interval);
    expect(tick()).toEqual({ winnerIds: ['b'], loserIds: ['a'] });
    expect([a.group.headcount, b.group.headcount]).toEqual([0, 1]);
    expect(battle.nextTickAt).toBe(start + 2 * interval);
    expect(battle.advantage).toBe(0);
    expectDrawCount(45, 1 + 3 + 3);
  });

  it('rolls the whole opening volley and skips the reply after a lethal hit', () => {
    const a = party(100, 3, 16);
    const b = party(120, 5);
    const { battle, tick } = startBattle(118, a, b);
    expect(tick()).toEqual({ winnerIds: ['a'], loserIds: ['b'] });
    expect(battle.sides[1]).toEqual([]);
    expect(battle.departed).toEqual([
      { poiId: 'b', lost: 5, regionLevels: b.regionLevelOverrides },
    ]);
    expect([a.group.headcount, b.group.headcount]).toEqual([3, 0]);
    expectDrawCount(118, 1 + 1 + 3);
  });

  it('lets only two of four defenders return fire after one hit of power 10 against 4', () => {
    const a = party(100, 2, 10);
    const b = party(120, 4, 4);
    const { battle, tick } = startBattle(0, a, b);
    expect(tick()).toBeUndefined();
    expect(battle.sides[1][0].damageTaken).toBe(2.5);
    expect(b.group.headcount).toBe(2);
    expectDrawCount(0, 1 + 1 + 2 + 2);
  });

  it('accumulates hits of power 4 against 10 without deducting earlier losses twice', () => {
    const b = party(120, 5, 10);
    const { battle, tick } = startBattle(7, party(100, 7, 4), b);
    for (const [hits, survivors] of [
      [1, 5],
      [2, 5],
      [3, 4],
      [5, 3],
    ]) {
      expect(tick()).toBeUndefined();
      expect(battle.sides[1][0].damageTaken).toBeCloseTo(hits * 0.4);
      expect(b.group.headcount).toBe(survivors);
      expect(groupPower(b.group)).toBe(survivors * 10);
    }
    expect(battle.nextTickAt).toBe(start + 5 * interval);
  });

  it('leaves three of ten defenders after seven hits with equal fractional fighter power', () => {
    const { fighterPower } = resolveGroupCharacteristics('caravan', {
      threat: 1,
      techLevel: 2,
      prosperity: 3,
      contamination: 0,
    });
    const b = party(120, 10, fighterPower);
    const { battle, tick } = startBattle(13, party(100, 18, fighterPower), b);
    expect(tick()).toBeUndefined();
    expect(battle.sides[1][0].damageTaken).toBe(7);
    expect(b.group.headcount).toBe(3);
  });

  it('carries survivors into a new battle without carrying partial damage', () => {
    const b = party(120, 5, 10);
    const { battle, tick } = startBattle(13, party(100, 3, 4), b);
    expect(tick()).toEqual({ winnerIds: ['b'], loserIds: ['a'] });
    expect(battle.sides[1][0].damageTaken).toBeCloseTo(1.2);
    expect(b.group.headcount).toBe(4);
    const next = createRegionBattle(
      { b, c: party(100, 3, 4) },
      battleContact('b', 'c'),
      battle.nextTickAt,
    );
    expect(next.id).not.toBe(battle.id);
    expect(next.sides[0][0]).toEqual({ poiId: 'b', initialHeadcount: 4, damageTaken: 0 });
    expect(next.nextTickAt).toBe(start + 2 * interval);
  });
});
