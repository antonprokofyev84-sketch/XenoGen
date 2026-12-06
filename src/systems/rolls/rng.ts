import type { GameRngSettings } from '@/gameSettings';
import { gameSettings } from '@/gameSettings';

/** Возвращает число в диапазоне `[0, 1)`. */
export type Rng = () => number;

const randomRng: Rng = () => Math.random();
const createGameSource = (settings: GameRngSettings): Rng =>
  settings.mode === 'seeded' ? createSeededRng(settings.seed) : randomRng;

let settings = gameSettings.rng;
let source = createGameSource(settings);

/** Источник для игровых бросков активной партии. */
export const gameRng: Rng = () => source();

/** Применяет настройку сразу и запускает последовательность заново. */
export function configureGameRng(next: GameRngSettings): void {
  settings = next;
  resetGameRng();
}

/** Новая партия начинает последовательность с настроенного seed. */
export function resetGameRng(): void {
  source = createGameSource(settings);
}

/** Детерминированный PRNG (mulberry32) для воспроизводимых сценариев. */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;

    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Бросок вероятности в диапазоне `0..1`.
 *
 * Поскольку `gameRng()` возвращает `[0, 1)`, граничные значения обрабатываются
 * сами собой: `0` никогда не проходит, `1` проходит всегда. Каждый вызов
 * расходует ровно одно значение источника.
 */
export function rollChance(probability: number): boolean {
  return gameRng() < probability;
}

/** Целое число в диапазоне `[min, max]`; обе границы включительные. */
export function randomInt(min: number, max: number): number {
  return min + Math.floor(gameRng() * (max - min + 1));
}

/** Случайный элемент массива. Для пустого массива возвращает `undefined`. */
export function pickOne<T>(items: readonly T[]): T | undefined {
  if (items.length === 0) {
    return undefined;
  }

  return items[randomInt(0, items.length - 1)];
}

export interface WeightedEntry<T> {
  weight: number;
  value: T;
}

/**
 * Выбирает ровно один элемент пропорционально весам.
 *
 * Вес `<= 0` исключает вариант. Если положительных весов нет, возвращает
 * `undefined`; сумма весов обязана быть положительной, и это проверяет
 * development-валидатор.
 */
export function pickWeighted<T>(entries: readonly WeightedEntry<T>[]): T | undefined {
  const positiveEntries = entries.filter((entry) => entry.weight > 0);

  if (positiveEntries.length === 0) {
    return undefined;
  }

  const totalWeight = positiveEntries.reduce((sum, entry) => sum + entry.weight, 0);

  let threshold = gameRng() * totalWeight;

  for (const entry of positiveEntries) {
    threshold -= entry.weight;

    if (threshold < 0) {
      return entry.value;
    }
  }

  // Недостижимо при корректных весах; защищает от накопленной погрешности.
  return positiveEntries[positiveEntries.length - 1].value;
}
