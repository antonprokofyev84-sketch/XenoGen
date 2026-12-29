/** Общий расчёт для разведки игрока, наблюдения NPC и обнаружения боёв. */
import { randomInt } from '@/systems/rolls/rng';
import type { ScoutProfile } from '@/types/region.types';

export function scoutRadii(perception: number) {
  return { innerRadius: 130 + perception, outerRadius: 130 + 1.5 * perception };
}

/** До внутреннего радиуса снижается только минимум, во внешнем кольце — обе границы. */
export function detectionRange({ perception, scouting }: ScoutProfile, distance: number) {
  const { innerRadius, outerRadius } = scoutRadii(perception);
  if (distance > outerRadius) return;
  // При нулевом восприятии радиусы совпадают и проверка на границе ещё внутри круга.
  if (distance <= innerRadius) {
    const min = scouting * (1 - (0.5 * distance) / innerRadius);
    return { min: Math.floor(min), max: Math.floor(scouting) };
  }
  const fade = (outerRadius - distance) / (outerRadius - innerRadius);
  return { min: Math.floor((scouting / 2) * fade), max: Math.floor(scouting * fade) };
}

/** Вне радиуса броска нет. Фиксированный диапазон тоже расходует один бросок. */
export function rollDetection(profile: ScoutProfile, distance: number): number | undefined {
  const range = detectionRange(profile, distance);
  if (range) return randomInt(range.min, range.max);
}
