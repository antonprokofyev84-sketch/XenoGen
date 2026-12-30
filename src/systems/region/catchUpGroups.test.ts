import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ESCORT_RULES,
  GAME_MINUTES_PER_REAL_SECOND,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  MIN_GROUP_WALK_SPEED,
  NPC_PACE_SPEED,
  REGION_POI_CONTACT_DISTANCE,
  REGION_STEP_GAME_MINUTES,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { withdrawBattleGroup } from '@/systems/region/groupBattle';
import {
  battleContact,
  orderBattleAssist,
  startGroupBattles,
} from '@/systems/region/groupContacts';
import { groupSpeed } from '@/systems/region/groupMovement';
import { scriptedDecision } from '@/systems/region/groupReaction';
import * as groupStep from '@/systems/region/groupStep';
import { regionDistance } from '@/systems/region/movement';
import {
  createTestGroup,
  testObservation,
  testRegionSimulation,
  testRegionSnapshot,
  testVolunteerOrder,
} from '@/systems/region/testGroup';
import { configureGameRng, createSeededRng, gameRng } from '@/systems/rolls/rng';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';

const size = { width: 1600, height: 1600 };
function group(x: number, speed = 24): RegionPoi & { group: NonNullable<RegionPoi['group']> } {
  return {
    position: { x, y: 800 },
    discoveryState: 'unknown',
    templateId: 'fixtureAggressiveGroup',
    lifetimeDaysLeft: null,
    discoveryDifficulty: 0,
    ...createTestGroup({
      faction: 'independents',
      baseWalkSpeed: speed,
      longTermGoal: { type: 'wander' },
      scout: { perception: 2000, scouting: 1000 },
      groupReactionRules: {},
    }),
  };
}
function activeRun(pois: RegionSimulation['pois'], minutes: number) {
  // Игрок за пределами радиусов всех наблюдателей, разведка не расходует RNG.
  const simulation: RegionSimulation = testRegionSimulation({
    size,
    pois,
    partyPosition: { x: 10_000, y: 10_000 },
  });
  const controller = new RegionController(simulation, (value) => ({ simulation: value }));
  controller.togglePause();
  controller.advance(minutes / GAME_MINUTES_PER_REAL_SECOND);
  expect(simulation.currentTime).toBeCloseTo(minutes * 60_000);
  return simulation.defeatedPoiIds;
}
function expectSameGroups(
  actual: Record<string, ReturnType<typeof group>>,
  expected: Record<string, ReturnType<typeof group>>,
) {
  const approximate = (value: unknown): unknown => {
    if (typeof value === 'number') return expect.closeTo(value, 6);
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, approximate(child)]),
      );
    return value;
  };
  expect(Object.keys(actual)).toEqual(Object.keys(expected));
  for (const id of Object.keys(actual)) {
    expect(regionDistance(actual[id].position, expected[id].position)).toBeLessThan(1e-6);
    const a = actual[id].group;
    const b = expected[id].group;
    expect(a.stamina).toBeCloseTo(b.stamina, 6);
    expect(a.longTermGoal).toEqual(approximate(b.longTermGoal));
    expect(a.awareness.maneuver).toEqual(approximate(b.awareness.maneuver));
    const observations = a.awareness.observations;
    const reference = b.awareness.observations;
    expect(Object.keys(observations)).toEqual(Object.keys(reference));
    for (const [target, record] of Object.entries(observations)) {
      const { lastKnownPosition, ...rest } = reference[target];
      expect(record).toMatchObject(rest);
      expect(regionDistance(record.lastKnownPosition, lastKnownPosition)).toBeLessThan(1e-6);
    }
  }
}
afterEach(() => {
  vi.restoreAllMocks();
  configureGameRng({ mode: 'random' });
});

describe('Bounded exact catch-up', () => {
  it.each([1440, 1442, 1443, 1445, 1446])(
    'carries a scripted approach across the exact day and releases both winners (%i minutes)',
    (minutes) => {
      const start = new Date('2069-05-10T08:00:00').getTime();
      const contact = start + 1439 * 60000;
      const speed = 24 * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
      const run = speed * NPC_PACE_SPEED.run;
      const a = group(600);
      const b = group(600);
      const c = group(600 + REGION_POI_CONTACT_DISTANCE + 4 * run);
      a.group.faction = 'raiders';
      c.group.groupReactionRules = { help: { max: 100 } };
      for (const poi of [a, b, c]) {
        poi.group.longTermGoal = { type: 'stationary' };
        delete poi.group.scout;
      }
      const sim = testRegionSnapshot({ a, b, c }, size, start + minutes * 60000);
      // Сценарий выдаёт приказ за минуту до границы. Дальше работает обычный пересчёт.
      const plan = groupStep.planGroupStep;
      vi.spyOn(groupStep, 'planGroupStep').mockImplementation((snapshot, held, time) => {
        if (time === contact) {
          startGroupBattles(snapshot.pois, snapshot.activeBattles, [battleContact('a', 'b')], time);
          for (const poi of [b, c]) {
            poi.group.longTermGoal = {
              type: 'patrol',
              anchor: { type: 'point', position: { x: 900, y: 800 } },
              radius: 0,
            };
          }
          // На границе суток отряд добегает до резерва. Дальше он снова может бежать.
          c.group.stamina = 21;
          orderBattleAssist(snapshot, 'c', snapshot.activeBattles[0], testVolunteerOrder(1));
        }
        return plan(snapshot, held, time);
      });
      configureGameRng({ mode: 'seeded', seed: 5 });
      catchUpGroups(sim, minutes);
      const events = sim.defeatedPoiIds;
      const expected = createSeededRng(5);
      expect(c.group.stamina).toBe(minutes === 1440 ? 20 : c.group.maxStamina);
      if (minutes < 1443) {
        expect(events).toEqual([]);
        expect(c.group.awareness.maneuver.type).toBe('assist');
        const remaining = (1443 - minutes) * run;
        expect(c.position.x).toBeCloseTo(600 + REGION_POI_CONTACT_DISTANCE + remaining, 6);
        expected();
      } else if (minutes === 1443) {
        // Подкрепление уже в бою. До первого общего залпа осталось две минуты.
        expect(events).toEqual([]);
        expect(sim.activeBattles[0].sides[1].map(({ poiId }) => poiId)).toEqual(['b', 'c']);
        expect(sim.activeBattles[0].queues).toBeNull();
        expected();
      } else {
        expect(events).toEqual(['a']);
        expect(sim.activeBattles).toEqual([]);
        expect(sim.pois.b).toBeDefined();
        expect(sim.pois.c).toBeDefined();
        const free = minutes - 1445;
        expect(c.group.awareness.maneuver.type).toBe('ordinary');
        expect(b.position.x).toBeCloseTo(600 + speed * free);
        expect(c.position.x).toBeCloseTo(600 + speed * free);
        for (let i = 0; i < 6; i++) expected();
      }
      expect(gameRng()).toBe(expected());
    },
  );

  it('uses the detour before timing an escort arrival after the first day', () => {
    const start = 1440 * 60_000;
    const a = group(600),
      b = group(600),
      guard = group(690);
    guard.group.longTermGoal = { type: 'escort', escortTargetId: 'b', followDistance: 60 };
    guard.group.awareness.observations.$player = testObservation(
      { x: 650, y: 705 },
      { intent: 'hostile', action: 'avoid' },
      { time: start },
    );
    const sim = testRegionSnapshot({ a, b, guard }, size, start);
    configureGameRng({ mode: 'seeded', seed: 82 });
    const [battle] = startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('a', 'b')],
      start,
    );
    orderBattleAssist(sim, 'guard', battle, { type: 'escort', side: 1 });
    // По прямой охрана уже прошла бы границу поддержки. Поворот уводит её в сторону.
    const direct = regionDistance(guard.position, battle.position) - ESCORT_RULES.supportRadius;
    const duration = (direct + 0.1) / groupSpeed(guard);
    sim.currentTime += duration * 60_000;
    catchUpGroups(sim, duration, undefined, 0);
    expect(regionDistance(guard.position, battle.position)).toBeGreaterThan(
      ESCORT_RULES.supportRadius,
    );
    expect(guard.group.awareness.maneuver.type).toBe('assist');
    expect(battle.sides[1]).toHaveLength(1);
    sim.currentTime += 60_000;
    catchUpGroups(sim, 1, undefined, 0);
    expect(battle.sides[1].map((p) => p.poiId)).toEqual(['b', 'guard']);
  });

  it.each([-1, 0, 1, 60_000, 179_999, 180_000])(
    'ends a guard detour at the memory deadline before the next volley (offset %i ms)',
    (offset) => {
      const minute = 60_000;
      const start = 1439.9 * minute;
      const deadline = 1442 * minute;
      const end = deadline + offset;
      function run(split: boolean) {
        configureGameRng({ mode: 'seeded', seed: 3 });
        const a = group(600);
        const b = group(600);
        const guard = group(769, 31.5);
        guard.group.longTermGoal = { type: 'escort', escortTargetId: 'b', followDistance: 50 };
        guard.group.awareness.observations.a = testObservation(
          { x: 690, y: 880 },
          { intent: 'hostile', action: 'avoid' },
          { time: 1382 * minute },
        );
        const sim = testRegionSnapshot({ a, b, guard }, size, start);
        startGroupBattles(sim.pois, sim.activeBattles, [battleContact('a', 'b')], start);
        for (const time of split ? [deadline, end] : [end]) {
          const minutes = (time - sim.currentTime) / minute;
          sim.currentTime = time;
          catchUpGroups(sim, minutes, undefined, 0);
        }
        return { sim, guard, next: gameRng() };
      }

      const result = run(false);
      const { awareness } = result.guard.group;
      if (offset < 0) {
        expect(awareness.detour?.waypoint).toBeDefined();
        expect(awareness.observations.a).toBeDefined();
      } else {
        expect(awareness.detour).toBeUndefined();
        expect(awareness.observations.a).toBeUndefined();
      }
      if (offset > 0) expect(result).toEqual(run(true));
      if (offset === 179_999)
        expect(result.sim.activeBattles[0].sides[1].map(({ poiId }) => poiId)).toEqual([
          'b',
          'guard',
        ]);
    },
  );

  it('keeps waiting after a day and resolves cancellation before the next background segment', () => {
    const minute = 60_000;
    const a = group(600),
      b = group(600),
      c = group(680);
    for (const poi of [a, b, c]) poi.group.longTermGoal = { type: 'stationary' };
    b.group.faction = 'raiders';
    c.group.awareness.maneuver = { type: 'pursue', targetId: 'b', task: 'moveToLastKnown' };
    const sim = testRegionSnapshot({ a, b, c }, size, 1443 * minute);
    configureGameRng({ mode: 'seeded', seed: 82 });
    const [battle] = startGroupBattles(
      sim.pois,
      sim.activeBattles,
      [battleContact('a', 'b')],
      1440 * minute,
    );
    expect(battle.startedAt).toBe(1440 * minute);
    const expected = createSeededRng(82);
    expected(); // Условия боя.
    catchUpGroups(sim, 3, undefined, 0);
    expect(c.group.awareness.maneuver).toMatchObject({ type: 'waitForBattle', targetId: 'b' });
    expect(gameRng()).toBe(expected());
    // Между двумя пересчётами мировое событие удалило соперника выжившей цели.
    withdrawBattleGroup(sim.activeBattles, 'a', a.group.headcount, a.regionLevelOverrides);
    delete sim.pois.a;
    sim.currentTime += minute;
    catchUpGroups(sim, 1, undefined, 0);
    expect(c.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(c.group.awareness.observations.b).toMatchObject({
      intent: 'hostile',
      action: 'neutral',
      lastSeenAt: 1443 * minute,
    });
    expected(); // Только выбор действия с прежним намерением, без общего поиска.
    expect(gameRng()).toBe(expected());
  });

  it.each([60, 1439, 1440])(
    'matches the active controller path and next RNG after %i minutes with continuous mutual observation',
    (minutes) => {
      const fixed = { a: group(600), b: group(900) };
      const closed = structuredClone(fixed);
      configureGameRng({ mode: 'seeded', seed: 71 });
      const expectedBattles = activeRun(fixed, minutes);
      const next = gameRng();
      configureGameRng({ mode: 'seeded', seed: 71 });
      const absent = testRegionSnapshot(closed, size, minutes * 60000);
      catchUpGroups(absent, minutes);
      expect(absent.defeatedPoiIds).toEqual(expectedBattles);
      expectSameGroups(closed, fixed);
      expect(gameRng()).toBe(next);
      expect(closed.a.group.awareness.observations.b.lastSeenAt).toBeGreaterThan(
        (minutes - 5) * 60000,
      );
    },
  );

  it.each([13, 71, 812])(
    'matches active pursuit and evasion through a day with seed %i',
    (seed) => {
      const a = group(600, 12);
      const b = group(900, 24);
      a.group.groupReactionRules = { attack: { max: 100 } };
      b.group.groupReactionRules = { avoid: { max: 100 } };
      const fixed = { a, b };
      const closed = structuredClone(fixed);
      configureGameRng({ mode: 'seeded', seed });
      const expected = activeRun(fixed, 1440);
      const next = gameRng();
      configureGameRng({ mode: 'seeded', seed });
      const absent = testRegionSnapshot(closed, size, 1440 * 60000);
      catchUpGroups(absent, 1440);
      expect(absent.defeatedPoiIds).toEqual(expected);
      expectSameGroups(closed, fixed);
      expect(gameRng()).toBe(next);
    },
  );

  it.each([44, 45, 1440, 1441, 4320])(
    'keeps an early NPC battle in a %i-minute absence',
    (minutes) => {
      const a = group(600, 100);
      const b = group(700);
      b.group.longTermGoal = { type: 'stationary' };
      a.group.fighterPower = 3;
      a.group.awareness.observations.b = testObservation(
        b.position,
        scriptedDecision('aggressive'),
      );
      a.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: 'b' };
      configureGameRng({ mode: 'seeded', seed: 11 });
      const pois: Record<string, RegionPoi> = { a, b };
      const absent = testRegionSnapshot(pois, size, minutes * 60000);
      catchUpGroups(absent, minutes);
      // Контакт между 0 и 5 минутами. Восьмой залп проходит на 45-й минуте.
      if (minutes < 45) {
        expect(absent.activeBattles).toHaveLength(1);
        expect(absent.defeatedPoiIds).toEqual([]);
        expect(pois.b).toBeDefined();
      } else {
        expect(absent.defeatedPoiIds).toEqual(['b']);
        expect(absent.activeBattles).toEqual([]);
        expect(pois.a).toBeDefined();
        expect(pois.b).toBeUndefined();
      }
    },
  );

  it.each([1440, 1441, 1445, 1450, 1451, 4320])(
    'carries a battle starting on the exact day boundary through a %i-minute absence',
    (minutes) => {
      // Два попадания по сильному бойцу. Первый тик не даёт потерь.
      const seed = 169;
      configureGameRng({ mode: 'seeded', seed });
      const start = new Date('2069-05-10T08:00:00').getTime();
      const a = group(600, MIN_GROUP_WALK_SPEED);
      a.group.stamina = 20; // Обычный ход после порога погони на всём линейном участке.
      a.group.longTermGoal = {
        type: 'patrol',
        anchor: { type: 'point', position: { x: 10000, y: 800 } },
        radius: 0,
      };
      const b = group(
        600 +
          REGION_POI_CONTACT_DISTANCE +
          MIN_GROUP_WALK_SPEED * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 1440,
      );
      b.group.longTermGoal = { type: 'stationary' };
      const center = b.position.x - REGION_POI_CONTACT_DISTANCE / 2;
      b.group.fighterPower = 2;
      a.group.awareness.observations.b = testObservation(
        b.position,
        scriptedDecision('aggressive'),
        { time: start, duration: 2000 },
      );
      a.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: 'b' };
      delete a.group.scout;
      delete b.group.scout;
      const pois: Record<string, RegionPoi> = { a, b };
      const active: RegionSimulation['activeBattles'] = [];
      const absent = testRegionSnapshot(
        pois,
        { width: 12000, height: 1600 },
        start + minutes * 60000,
        active,
      );
      catchUpGroups(absent, minutes);
      const battles = absent.defeatedPoiIds;
      const expectedRng = createSeededRng(seed);
      const ticks = Math.min(2, Math.floor((minutes - 1440) / 5));
      // Условия при контакте, затем по одному броску обоих бойцов за тик.
      for (let i = 0; i < 1 + 2 * ticks; i++) expectedRng();
      if (ticks === 2) expect(expectedRng()).toBeLessThan(0.15);
      expect(gameRng()).toBe(expectedRng());
      if (ticks < 2) {
        expect(battles).toEqual([]);
        expect(Object.keys(pois)).toEqual(['a', 'b']);
        expect(active).toMatchObject([
          {
            startedAt: start + 1440 * 60000,
            queues: ticks === 0 ? null : [[{ damageTaken: 0 }], [{ damageTaken: 1 }]],
          },
        ]);
        expect(pois.b.group?.headcount).toBe(1);
        expect(pois.b.position.x).toBeCloseTo(center);
        expect(a.group.awareness.observations.b.until).toBe(start + 2000 * 60000);
      } else {
        expect(active).toEqual([]);
        expect(battles).toEqual(['b']);
        expect(pois.a).toBeDefined();
        expect(pois.b).toBeUndefined();
        expect(pois['dynamic:0-0:1']).toMatchObject({
          templateId: 'battlefield',
          position: { x: expect.closeTo(center), y: 800 },
          discoveryState: 'hidden',
        });
        expect(a.group.awareness.observations.b).toBeUndefined();
      }
      const distance =
        MIN_GROUP_WALK_SPEED *
        MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE *
        Math.max(0, minutes - 1450);
      expect(pois.a.position.x).toBeCloseTo(center + distance);
      expect(a.group.stamina).toBe(minutes === 1440 ? 20 : a.group.maxStamina);
    },
  );

  it('does not resolve a contact after the exact day even when the pursuit memory is still live', () => {
    const a = group(100, MIN_GROUP_WALK_SPEED);
    a.group.stamina = 20; // Контакт рассчитывается по обычному ходу, без начального бега.
    const b = group(
      100 +
        REGION_POI_CONTACT_DISTANCE +
        MIN_GROUP_WALK_SPEED * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 1442,
    );
    a.group.longTermGoal = { type: 'stationary' };
    b.group.longTermGoal = { type: 'stationary' };
    a.group.awareness.observations.b = testObservation(b.position, scriptedDecision('aggressive'), {
      duration: 5000,
    });
    a.group.awareness.maneuver = { type: 'pursue', task: 'moveToLastKnown', targetId: 'b' };
    delete a.group.scout;
    delete b.group.scout;
    const pois = { a, b };
    const absent = testRegionSnapshot(pois, { width: 4000, height: 1600 }, 4320 * 60000);
    catchUpGroups(absent, 4320);
    expect(absent.defeatedPoiIds).toEqual([]);
    expect(Object.keys(pois)).toEqual(['a', 'b']);
    expect(a.position.x).toBeCloseTo(
      100 + MIN_GROUP_WALK_SPEED * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * 1440,
    );
    expect(a.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(a.group.awareness.observations).toEqual({});
  });

  it('shares the first 1440 exact minutes across midnight and subsequent catch-ups', () => {
    const planner = vi.spyOn(groupStep, 'planGroupStep');
    const start = new Date('2069-05-10T18:00:00').getTime();
    const end = start + 1440 * 60_000;
    const snapshot = testRegionSnapshot({ a: group(600) }, size, start + 360 * 60_000);
    configureGameRng({ mode: 'seeded', seed: 812 });
    catchUpGroups(snapshot, 360, undefined, start);
    expect(planner.mock.calls[0][2]).toBe(start);
    planner.mockClear();
    snapshot.currentTime += 1440 * 60_000;
    catchUpGroups(snapshot, 1440, undefined, start);
    expect(planner.mock.calls[0][2]).toBe(start + 360 * 60_000);
    expect(planner.mock.calls.at(-1)?.[2]).toBe(end - REGION_STEP_GAME_MINUTES * 60_000);
    planner.mockClear();
    snapshot.currentTime += 60 * 60_000;
    catchUpGroups(snapshot, 60, undefined, start);
    expect(planner).not.toHaveBeenCalled();
  });

  it.each([1441, 4320])(
    'uses the same exact first day and only the remaining %i-minute distance, with no later battles',
    (minutes) => {
      const initial = { a: group(600, MIN_GROUP_WALK_SPEED), b: group(900) };
      initial.b.group.longTermGoal = { type: 'stationary' };
      const day = structuredClone(initial);
      const full = structuredClone(initial);
      const planner = vi.spyOn(groupStep, 'planGroupStep');
      configureGameRng({ mode: 'seeded', seed: 92 });
      const absent = testRegionSnapshot(day, size, 1440 * 60000);
      catchUpGroups(absent, 1440);
      const battles = absent.defeatedPoiIds;
      const exactCalls = planner.mock.calls.length;
      // Пропускаем два броска размещения, чтобы проверить отсутствие любых других бросков остатка.
      gameRng();
      gameRng();
      const next = gameRng();
      planner.mockClear();
      configureGameRng({ mode: 'seeded', seed: 92 });
      const entireAbsence = testRegionSnapshot(full, size, minutes * 60000);
      catchUpGroups(entireAbsence, minutes);
      expect(entireAbsence.defeatedPoiIds).toEqual(battles);
      expect(planner).toHaveBeenCalledTimes(exactCalls);
      expect(planner.mock.calls.at(-1)?.[2]).toBeLessThan(1440 * 60000);
      expect(gameRng()).toBe(next);
      expect(regionDistance(full.a.position, day.a.position)).toBeLessThanOrEqual(
        groupSpeed(full.a) * (minutes - 1440) + 1e-9,
      );
      expect(full.b.position).toEqual(day.b.position);
      expect(full.a.group.awareness.maneuver).toEqual({ type: 'ordinary' });
      expect(full.a.discoveryState).toBe('unknown');
    },
  );

  it('clears stale tactics, keeps active agreements and never relocates the held speaker', () => {
    const a = group(600);
    a.group.longTermGoal = { type: 'stationary' };
    const held = group(900);
    a.group.awareness.maneuver = {
      type: 'flee',
      task: 'evade',
      followingEdge: true,
      direction: { x: 1, y: 0 },
    };
    a.group.awareness.observations.$player = {
      ...testObservation({ x: 600, y: 100 }, scriptedDecision('aggressive'), { duration: 5000 }),
      ignoreUntil: 2000 * 60000,
    };
    held.group.awareness.observations.$player = testObservation(
      { x: 900, y: 800 },
      scriptedDecision('neutral'),
      { duration: 5000 },
    );
    held.group.longTermGoal = { type: 'wander', waypoint: { x: 1500, y: 800 } };
    const pois = { a, held };
    catchUpGroups(testRegionSnapshot(pois, size, 1441 * 60000), 1441, 'held');
    expect(held.position).toEqual({ x: 900, y: 800 });
    expect(held.group.longTermGoal).toEqual({
      type: 'wander',
      waypoint: { x: 1500, y: 800 },
    });
    expect(a.group.awareness.maneuver).toEqual({ type: 'ordinary' });
    expect(a.group.awareness.observations.$player.ignoreUntil).toBe(2000 * 60000);
    catchUpGroups(testRegionSnapshot(pois, size, 4441 * 60000), 3000, 'held');
    expect(a.group.awareness.observations.$player).toBeUndefined();
    expect(held.group.awareness.observations.$player).toMatchObject({
      action: 'neutral',
      until: 5000 * 60000,
    });
    expect(held.position).toEqual({ x: 900, y: 800 });
  });

  it.each(
    [10, 15].flatMap((count) =>
      [false, true].flatMap((pursuing) =>
        [1439, 1440, 1441, 4320].map((minutes) => ({ count, pursuing, minutes })),
      ),
    ),
  )(
    'measures $count surviving groups, pursuing=$pursuing, minutes=$minutes',
    ({ count, pursuing, minutes }) => {
      const pois: Record<string, RegionPoi> = {};
      for (let i = 0; i < count; i++) {
        const poi = group(100 + i * 80);
        if (pursuing && i > 0) {
          poi.group.awareness.observations.g00 = testObservation(
            pois.g00.position,
            scriptedDecision('aggressive'),
          );
          poi.group.awareness.maneuver = {
            type: 'pursue',
            task: 'moveToLastKnown',
            targetId: 'g00',
          };
        }
        pois[`g${String(i).padStart(2, '0')}`] = poi;
      }
      configureGameRng({ mode: 'seeded', seed: 812 });
      const started = performance.now();
      catchUpGroups(
        testRegionSnapshot(pois, size, minutes * 60000),
        minutes,
        pursuing ? 'g00' : undefined,
      );
      console.info(
        `catch-up: groups=${count}, pursuing=${pursuing}, minutes=${minutes}, ms=${(performance.now() - started).toFixed(1)}`,
      );
      expect(Object.keys(pois)).toHaveLength(count);
    },
  );
});
