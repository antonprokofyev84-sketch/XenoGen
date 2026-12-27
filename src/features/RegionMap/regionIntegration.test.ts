import { afterEach, describe, expect, it, vi } from 'vitest';

import { GAME_MINUTES_PER_REAL_SECOND } from '@/data/region.rules';
import { RegionController } from '@/features/RegionMap/RegionController';
import { populatedRegion } from '@/features/RegionMap/testPopulatedRegion';
import { configureGameRng, gameRng } from '@/systems/rolls/rng';
import type { RegionSimulation } from '@/types/region.types';

function run(initial: RegionSimulation, fps: number | 'variable', speed: 1 | 2 | 4, seed: number) {
  configureGameRng({ mode: 'seeded', seed });
  const sync = vi.fn((simulation: RegionSimulation) => ({
    simulation: structuredClone(simulation),
  }));
  const controller = new RegionController(structuredClone(initial), sync);
  const publish = vi.fn();
  const unsubscribe = controller.hud.subscribe(publish);
  let tick: FrameRequestCallback = () => {};
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    tick = callback;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  controller.start(() => {});
  controller.setSpeed(speed, 0);
  controller.moveToPoint({ x: 100, y: 100 }, 0);
  // Чередуем короткие и длинные кадры без расхода игрового RNG.
  const intervals = fps === 'variable' ? [7, 42, 11, 19, 84, 13, 30, 8] : [1000 / fps];
  let frame = 0;
  let nextFrame = intervals[0];
  const until = (timestamp: number) => {
    while (nextFrame < timestamp) {
      tick(nextFrame);
      nextFrame += intervals[++frame % intervals.length];
    }
    return timestamp;
  };
  const checkpoints = [];
  const start = initial.currentTime;
  let timestamp = 0;
  let previousMinutes = 0;
  for (const minutes of [5, 13.37, 25, 40]) {
    const timeSpeed = minutes === 40 ? 60 : speed * GAME_MINUTES_PER_REAL_SECOND;
    timestamp += ((minutes - previousMinutes) * 1000) / timeSpeed;
    previousMinutes = minutes;
    controller.pause(until(timestamp));
    expect(controller.getSimulation().currentTime).toBeCloseTo(start + minutes * 60_000, 2);
    checkpoints.push(structuredClone(controller.getSimulation()));
    if (minutes === 13.37) controller.moveToPoint({ x: 1500, y: 100 }, timestamp);
    else if (minutes === 25) {
      controller.makeCamp(timestamp);
      controller.rest(15, timestamp);
    } else if (minutes !== 40) controller.togglePause(timestamp);
  }
  controller.stop();
  unsubscribe();
  return { checkpoints, nextRng: gameRng(), publications: publish.mock.calls.length, sync };
}

// Время контактов вычисляется дробно; сравнение допускает только погрешность double.
function rounded(snapshot: unknown): unknown {
  return JSON.parse(
    JSON.stringify(snapshot, (_key, value: unknown) =>
      typeof value === 'number' ? Math.round(value * 1e5) / 1e5 : value,
    ),
  );
}

afterEach(() => {
  configureGameRng({ mode: 'random' });
  vi.unstubAllGlobals();
});

describe('Regional integration across frame rates and time speeds', () => {
  it.each([
    { count: 10, peaceful: false, seed: 4, completed: 1, ongoing: 0, places: 0 },
    { count: 15, peaceful: false, seed: 44, completed: 0, ongoing: 2, places: 0 },
    { count: 10, peaceful: true, seed: 812, completed: 0, ongoing: 0, places: 0 },
    { count: 15, peaceful: true, seed: 812, completed: 0, ongoing: 0, places: 0 },
    { count: 15, peaceful: false, seed: 108, completed: 1, ongoing: 1, places: 1 },
    { count: 15, peaceful: false, seed: 314, completed: 2, ongoing: 0, places: 2 },
  ])(
    'keeps observations, battles, stamina, deadlines and RNG with $count mobile POIs, peaceful=$peaceful, seed=$seed',
    ({ count, peaceful, seed, completed, ongoing, places }) => {
      const initial = populatedRegion(count, peaceful);
      const expected = run(initial, 60, 1, seed);
      const { activeBattles, battleTickResults, pois } = expected.checkpoints[3];
      const survivors = Object.values(pois).filter((poi) => poi.group).length;
      expect(survivors).toBe(count - completed);
      expect(battleTickResults).toHaveLength(completed);
      expect(activeBattles).toHaveLength(ongoing);
      if (seed === 44) {
        expect(activeBattles[0].consideredBy).toEqual({ 'group-08': true, 'group-12': true });
        expect(activeBattles[1].consideredBy).toEqual({ 'group-01': true, 'group-07': true });
        // К 40-й минуте доброволец уже вступил. Представление боя хранит сторону, приказ завершён.
        expect(activeBattles[1].sides[1].map(({ poiId }) => poiId)).toEqual([
          'group-06',
          'group-07',
        ]);
        expect(pois['group-07'].group?.awareness.maneuver).toEqual({ type: 'ordinary' });
      }
      expect(Object.values(pois).filter((poi) => poi.templateId === 'battlefield')).toHaveLength(
        places,
      );
      expect(expected.checkpoints[2].members[0].stamina).toBe(20);
      expect(expected.checkpoints[3].members[0].stamina).toBeGreaterThan(
        expected.checkpoints[2].members[0].stamina,
      );
      expect(expected.checkpoints[3].camp).toEqual({ type: 'idle' });
      const timings = [];
      for (const fps of [30, 60, 120, 144, 'variable'] as const) {
        for (const speed of [1, 2, 4] as const) {
          const started = performance.now();
          const actual = run(initial, fps, speed, seed);
          timings.push({ fps, speed, milliseconds: Math.round(performance.now() - started) });
          expect(rounded(actual.checkpoints)).toEqual(rounded(expected.checkpoints));
          expect(actual.nextRng).toBe(expected.nextRng);
          // Ускорение может объединить изменения HUD в одном кадре, но не публикует каждый кадр.
          expect(actual.publications).toBeLessThan(100);
          expect(actual.sync).not.toHaveBeenCalled();
        }
      }
      if (process.env.REGION_BENCHMARK) {
        console.info({
          seed,
          count,
          peaceful,
          survivors,
          completed,
          ongoing,
          places,
          next: expected.nextRng,
        });
        console.table(timings);
      }
    },
  );
});
