import { afterEach, expect, it, vi } from 'vitest';

import { REGION_BATTLE_RULES, SCOUT_INTERVAL_GAME_MINUTES } from '@/data/region.rules';
import { populatedRegion, startingRegion } from '@/features/RegionMap/testPopulatedRegion';
import { battlefieldChance } from '@/systems/region/battlefield';
import { catchUpGroups } from '@/systems/region/catchUpGroups';
import { resolveBattleTicks } from '@/systems/region/groupBattle';
import { battleContact, startGroupBattles } from '@/systems/region/groupContacts';
import { stepRegion } from '@/systems/region/stepRegion';
import { createTestGroup, testRegionSnapshot } from '@/systems/region/testGroup';
import { playerTravelSpeed } from '@/systems/region/travelPace';
import { configureGameRng } from '@/systems/rolls/rng';
import type { RegionPoi, RegionSimulation } from '@/types/region.types';
import { getNextTimeOfDayStart } from '@/utils/timeOfDay';

// Сравнение интервалов изолировано этим файлом. Игра и остальные тесты читают штатные правила.
vi.mock('@/data/region.rules', async (importOriginal) => {
  const rules = await importOriginal<typeof import('@/data/region.rules')>();
  if (process.env.REGION_BENCHMARK !== '10') return rules;
  return { ...rules, REGION_BATTLE_RULES: { ...rules.REGION_BATTLE_RULES, tickMinutes: 10 } };
});

const benchmark = Boolean(process.env.REGION_BENCHMARK);
const samples = benchmark ? 10000 : 1000;
const tick = REGION_BATTLE_RULES.tickMinutes;
const center = { x: 900, y: 800 };
const size = { width: 1600, height: 1600 };

function party(headcount: number, fighterPower = 1): RegionPoi {
  return {
    templateId: 'fixtureAggressiveGroup',
    position: { ...center },
    discoveryState: 'hidden',
    discoveryDifficulty: 100,
    lifetimeDaysLeft: null,
    ...createTestGroup({ headcount, fighterPower }),
  };
}

function encounter(seed: number, a: number, b: number, powerA = 1, start = 0) {
  configureGameRng({ mode: 'seeded', seed });
  const snapshot = testRegionSnapshot({ a: party(a, powerA), b: party(b) }, size, start);
  startGroupBattles(snapshot.pois, snapshot.activeBattles, [battleContact('a', 'b')], start);
  return snapshot;
}

afterEach(() => configureGameRng({ mode: 'random' }));

it.each([
  { a: 1, b: 1, winRate: 0.5, meanTicks: 3.2 },
  { a: 3, b: 2, winRate: 0.73, meanTicks: 4.8 },
  { a: 10, b: 10, winRate: 0.5, meanTicks: 6.8 },
  { a: 10, b: 8, winRate: 0.68, meanTicks: 6.4 },
  { a: 10, b: 5, winRate: 0.91, meanTicks: 4.8 },
  { a: 50, b: 10, winRate: 1, meanTicks: 2 },
  { a: 5, b: 20, powerA: 4, winRate: 0.54, meanTicks: 6.3 },
])(
  'checks outcomes and casualty spread for $a vs $b',
  ({ a, b, powerA = 1, winRate, meanTicks }) => {
    let wins = 0;
    let survivors = 0;
    let places = 0;
    let expectedPlaces = 0;
    let minutes = 0;
    const bands = [0, 0, 0];
    for (let seed = 1; seed <= samples; seed++) {
      const snapshot = encounter(seed, a, b, powerA);
      while (snapshot.activeBattles.length) {
        snapshot.currentTime = snapshot.activeBattles[0].nextTickAt;
        resolveBattleTicks(snapshot, snapshot.currentTime);
      }
      minutes += snapshot.currentTime / 60000;
      if (snapshot.pois.a) wins++;
      places += Object.values(snapshot.pois).filter(
        (poi) => poi.templateId === 'battlefield',
      ).length;
      // После последнего залпа в паре остаётся ровно одна мобильная группа.
      const left = (snapshot.pois.a ?? snapshot.pois.b).group!.headcount;
      survivors += left;
      expectedPlaces += battlefieldChance(a + b - left);
      if (a === 10 && b === 10) {
        if (left <= 3) bands[0]++;
        else if (left <= 7) bands[1]++;
        else bands[2]++;
      }
    }
    if (benchmark)
      console.info({
        tick,
        a,
        b,
        powerA,
        samples,
        wins,
        minutes: minutes / samples,
        survivors: survivors / samples,
        bands,
        places,
        expectedPlaces,
      });
    // Допуски для серии из тысячи боёв с фиксированными seed.
    expect(Math.abs(wins / samples - winRate)).toBeLessThan(0.05);
    expect(Math.abs(minutes / samples / tick - meanTicks)).toBeLessThan(0.4);
    expect(Math.abs(places / samples - expectedPlaces / samples)).toBeLessThan(0.05);
    if (a === 50) expect(survivors / samples).toBeCloseTo(48.4, 0);
    if (a === 10 && b === 10) {
      for (const [i, share] of [0.11, 0.45, 0.44].entries())
        expect(Math.abs(bands[i] / samples - share)).toBeLessThan(0.05);
    }
  },
);

// Только два отряда и прямая дорога без помех. Шаг делится на разведку, залп и прибытие.
function approach(initial: RegionSimulation, seed: number, a: number, b: number, distance: number) {
  // Сдвигаем начало боя, чтобы до плановой разведки оставалось от одной до пяти минут.
  const start = (SCOUT_INTERVAL_GAME_MINUTES - (seed % SCOUT_INTERVAL_GAME_MINUTES)) * 60_000;
  const sim: RegionSimulation = {
    ...initial,
    ...encounter(seed, a, b, 1, start),
    groupBattles: [],
    partyPosition: { x: center.x - distance, y: center.y },
    movementTarget: { type: 'point', position: center },
  };
  let detected = false;
  while (sim.movementTarget) {
    stepRegion(sim, SCOUT_INTERVAL_GAME_MINUTES);
    if (sim.activeBattles.some((battle) => battle.discoveryState !== 'hidden')) detected = true;
  }
  return {
    detected,
    inTime: sim.activeBattles.length > 0,
    minutes: (sim.currentTime - start) / 60000,
  };
}

it('measures how often the party sees the diamond and reaches the smoke before the final volley', () => {
  const initial = startingRegion();
  const runs = benchmark ? 1000 : 50;
  for (const [a, b] of [
    [3, 2],
    [10, 10],
  ]) {
    const rows = [];
    for (const distance of [200, 400, 800]) {
      let seen = 0;
      let arrived = 0;
      const minutes = distance / playerTravelSpeed(initial);
      for (let seed = 1; seed <= runs; seed++) {
        const result = approach(initial, seed, a, b, distance);
        if (result.detected) seen++;
        if (result.inTime) arrived++;
        expect(result.minutes).toBeCloseTo(minutes, 6);
      }
      rows.push({ tick, a, b, distance, minutes, runs, seen, arrived });
    }
    expect(rows[0].seen / runs).toBeGreaterThan(0.9);
    expect(rows[0].arrived / runs).toBeGreaterThan(0.6);
    expect(rows[0].seen).toBeGreaterThan(rows[2].seen);
    expect(rows[0].arrived).toBeGreaterThan(rows[2].arrived);
    if (benchmark) console.table(rows);
  }
});

if (benchmark) {
  it.each([5, 10, 15])(
    'tracks %i NPC groups over one exact day without the player',
    { timeout: 180000 },
    (count) => {
      const initial = count === 5 ? startingRegion() : populatedRegion(count);
      const hours = [1, 4, 12, 24];
      const totals = hours.map(() => 0);
      const runs = 20;
      let places = 0;
      let beforeMidnight = 0;
      for (let seed = 1; seed <= runs; seed++) {
        const snapshot = structuredClone(initial);
        const start = snapshot.currentTime;
        const midnight = getNextTimeOfDayStart(start, 'late_night');
        snapshot.currentTime += 1440 * 60000;
        configureGameRng({ mode: 'seeded', seed });
        const outcomes = catchUpGroups(snapshot, 1440);
        const eliminatedBy = (until: number) =>
          outcomes.reduce(
            (total, { time, loserIds }) => (time <= until ? total + loserIds.length : total),
            0,
          );
        for (const [i, hour] of hours.entries())
          totals[i] += count - eliminatedBy(start + hour * 3600000);
        const remaining = Object.values(snapshot.pois).filter((poi) => poi.group).length;
        expect(remaining + eliminatedBy(snapshot.currentTime)).toBe(count);
        for (const poi of Object.values(snapshot.pois)) {
          if (poi.templateId !== 'battlefield') continue;
          places++;
          // Все battlefield в этой выборке создаются при завершении боя с известным createdAt.
          if (poi.createdAt! <= midnight) beforeMidnight++;
        }
      }
      console.info({
        tick,
        count,
        runs,
        hours,
        average: totals.map((n) => n / runs),
        places,
        beforeMidnight,
      });
    },
  );
}
