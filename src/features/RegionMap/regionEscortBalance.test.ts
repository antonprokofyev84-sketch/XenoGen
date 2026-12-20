import { afterAll, afterEach, expect, it, vi } from 'vitest';

import {
  GAME_MINUTES_PER_REAL_SECOND,
  MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE,
  NPC_PACE_SPEED,
  NPC_PURSUIT_STAMINA_FLOOR,
  REGION_POI_CONTACT_DISTANCE,
  REGION_STEP_GAME_MINUTES,
} from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { availableRegionPois } from '@/systems/region/groupBattle';
import { groupWalkSpeed } from '@/systems/region/groupCharacteristics';
import { observedTarget } from '@/systems/region/groupManeuver';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import type { RegionBattle, RegionSimulation } from '@/types/region.types';

vi.hoisted(() => vi.stubEnv('MODE', 'escort'));
afterAll(() => vi.unstubAllEnvs());
afterEach(() => configureGameRng({ mode: 'random' }));

const start = new Date(2026, 0, 10, 12).getTime();
const minute = 60_000;
const volunteers = ['watch1', 'watch2', 'watch3'];

/** Плотная засада. Игрок вне радиусов обнаружения, остальные группы опознаны заранее. */
function raid(assistance: number) {
  const sim = startingRegion();
  sim.currentTime = start;
  sim.partyPosition = { x: 0, y: 0 };
  const {
    fixtureAggressiveGroup: raiders,
    fixtureCaravan: caravan,
    fixturePatrol: guard,
    fixtureHiredGuard: hired,
  } = sim.pois;
  sim.pois = {
    fixtureAggressiveGroup: raiders,
    fixtureCaravan: caravan,
    fixturePatrol: guard,
    fixtureHiredGuard: hired,
  };
  const { x, y } = caravan.position;
  // В момент контакта ближний охранник уже на обходе. Первый бросок сценария принадлежит бою.
  const patrol = guard.group?.longTermGoal;
  if (patrol?.type !== 'escort') throw new Error('Expected the caravan guard');
  patrol.waypoint = { x, y: y - patrol.followDistance };
  raiders.position = { ...caravan.position };
  // Рейдеры из расстановки escort — мобильная группа.
  const awareness = raiders.group!.awareness;
  awareness.observations.fixtureCaravan = observedTarget(
    undefined,
    caravan.position,
    'aggressive',
    start,
    1,
  );
  awareness.maneuver = { type: 'pursue', targetId: 'fixtureCaravan', task: 'moveToLastKnown' };

  // Наёмная охрана той же расстановки возвращается с исчерпанным запасом для бега.
  const returning = hired.group!;
  returning.stamina = returning.maxStamina * NPC_PURSUIT_STAMINA_FLOOR;
  const walk = groupWalkSpeed(returning) * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE;
  hired.position = { x, y: y - 80 - 7 * walk };

  for (const [index, id] of volunteers.entries()) {
    const poi = structuredClone(guard);
    // Копируем мобильный отряд охраны, меняя его задачу на дежурство.
    const group = poi.group!;
    group.longTermGoal = { type: 'stationary' };
    group.assistance = assistance;
    group.awareness.searchMinutesLeft = 5;
    const run =
      groupWalkSpeed(group) * MAP_UNITS_PER_SPEED_POINT_PER_GAME_MINUTE * NPC_PACE_SPEED.run;
    poi.position = { x: x + REGION_POI_CONTACT_DISTANCE + (5 + index) * run, y };
    sim.pois[id] = poi;
  }
  return sim;
}

function advanceClosed(sim: RegionSimulation, minutes: number) {
  sim.currentTime += minutes * minute;
  sim.groupBattles.push(...catchUpGroups(sim, minutes));
}

function participants(battle: RegionBattle) {
  return [...battle.sides.flat(), ...battle.departed].map(({ poiId }) => poiId);
}

function result({
  currentTime,
  pois,
  activeBattles,
  groupBattles,
  nextPoiSequence,
}: RegionSimulation) {
  // Сроки боёв хранятся в целых мс. Дробные отрезки движения дают погрешность double.
  const snapshot = {
    currentTime: Math.round(currentTime),
    pois,
    activeBattles,
    groupBattles,
    nextPoiSequence,
  };
  return JSON.parse(
    JSON.stringify(snapshot, (_key, value: unknown) =>
      typeof value === 'number' && !Number.isInteger(value) ? Number(value.toFixed(7)) : value,
    ),
  ) as typeof snapshot;
}

it('replays the noon raid, both arrivals and the outcome at every frame rate and speed', () => {
  const initial = raid(100);
  const seed = 812;
  const closed = structuredClone(initial);
  configureGameRng({ mode: 'seeded', seed });
  const intervals = [0.1, 4.9, 1.9, 0.1, 2.9, 0.1, 50];
  const expected = intervals.map((minutes) => {
    advanceClosed(closed, minutes);
    return result(closed);
  });
  const next = gameRng();
  const [contact, first, beforeGuard, second, beforePatrol, third, final] = expected;
  expect(participants(contact.activeBattles[0])).toEqual([
    'fixtureAggressiveGroup',
    'fixtureCaravan',
    'fixturePatrol',
  ]);
  expect(first.activeBattles[0].nextTickAt).toBe(start + 10 * minute);
  expect(participants(first.activeBattles[0])).not.toContain('fixtureHiredGuard');
  expect(participants(beforeGuard.activeBattles[0])).not.toContain('fixtureHiredGuard');
  expect(participants(second.activeBattles[0])).toContain('fixtureHiredGuard');
  expect(second.activeBattles[0].nextTickAt).toBe(start + 10 * minute);
  expect(participants(beforePatrol.activeBattles[0])).not.toContain('watch1');
  expect(participants(third.activeBattles[0])).toContain('watch1');
  expect(third.activeBattles[0].nextTickAt).toBe(start + 15 * minute);
  expect(final.groupBattles.some(({ winnerIds }) => winnerIds.length)).toBe(true);

  const uninterrupted = structuredClone(initial);
  configureGameRng({ mode: 'seeded', seed });
  advanceClosed(uninterrupted, 60);
  expect(result(uninterrupted)).toEqual(final);
  expect(gameRng()).toBe(next);

  for (const fps of [30, 60, 120, 144]) {
    for (const speed of [1, 2, 4] as const) {
      configureGameRng({ mode: 'seeded', seed });
      const sim = structuredClone(initial);
      const controller = new RegionController(sim, () => {
        throw new Error('Unexpected region sync');
      });
      controller.setSpeed(speed);
      const actual = intervals.map((minutes) => {
        const frames = (minutes * fps) / (speed * GAME_MINUTES_PER_REAL_SECOND);
        for (let i = 0; i < Math.floor(frames); i++) controller.advance(1 / fps);
        controller.advance((frames - Math.floor(frames)) / fps);
        return result(sim);
      });
      expect(actual).toEqual(expected);
      expect(gameRng()).toBe(next);
    }
  }
});

function measure(initial: RegionSimulation, seed: number, fullDay: boolean) {
  const sim = structuredClone(initial);
  configureGameRng({ mode: 'seeded', seed });
  advanceClosed(sim, REGION_STEP_GAME_MINUTES);
  const raid = sim.activeBattles[0];
  let helpAt: number | undefined;
  while (sim.activeBattles.includes(raid)) {
    advanceClosed(sim, REGION_STEP_GAME_MINUTES);
    if (helpAt === undefined && participants(raid).some((id) => volunteers.includes(id)))
      helpAt = (sim.currentTime - start) / minute;
  }
  const survived = Boolean(sim.pois.fixtureCaravan);
  const place = sim.nextPoiSequence > initial.nextPoiSequence;
  const size = participants(raid).length;
  if (!fullDay) return { survived, place, size, helpAt };
  advanceClosed(sim, 1440 - (sim.currentTime - start) / minute);
  const free = Object.values(availableRegionPois(sim.pois, sim.activeBattles)).filter(
    (poi) => poi.group,
  ).length;
  return { survived, place, size, helpAt, free };
}

const benchmark = Boolean(process.env.REGION_BENCHMARK);
it.each([0, 50, 100])(
  'measures a day with assistance %i',
  (assistance) => {
    const initial = raid(assistance);
    const count = benchmark ? 100 : 2;
    const fullDays = benchmark ? 20 : 1;
    const raids = Array.from({ length: count }, (_, i) => measure(initial, i + 1, i < fullDays));
    const help = raids.flatMap(({ helpAt }) => (helpAt === undefined ? [] : [helpAt]));
    const all = raids.filter(({ size }) => size === Object.keys(initial.pois).length).length;
    const free = raids.flatMap(({ free }) => (free === undefined ? [] : [free]));
    const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length;
    if (benchmark)
      console.info({
        assistance,
        count,
        survived: raids.filter((d) => d.survived).length,
        help: help.length,
        firstHelpMinutes: help.length ? mean(help) : null,
        size: mean(raids.map((d) => d.size)),
        all,
        fullDays,
        free: mean(free),
        places: raids.filter((d) => d.place).length,
      });
    if (assistance === 0) expect(help).toEqual([]);
    if (assistance === 100) expect(help.length).toBeGreaterThan(0);
    for (const raid of raids) expect(raid.size).toBeGreaterThanOrEqual(3);
    expect(free).toHaveLength(fullDays);
    for (const groups of free) expect(groups).toBeLessThan(Object.keys(initial.pois).length);
  },
  180_000,
);
