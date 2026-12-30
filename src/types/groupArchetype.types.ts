import type { TargetPriorityWeights } from '@/types/groupReaction.types';
import type { ScoutProfile } from '@/types/region.types';

/** Значение растёт линейно между границами по уровням отряда, без случайного броска. */
export interface GroupStatRange {
  /** Значение характеристики при нулевых уровнях опасности и техники. */
  min: number;
  /** Значение характеристики при максимальных уровнях опасности и техники (9 и 9). */
  max: number;
}

export interface GroupArchetypeProfile {
  /** Множители весов фракции при выборе цели погони. Единица оставляет вес без изменения. */
  priorityBias: TargetPriorityWeights;
  /** Восприятие определяет оба радиуса поиска. */
  perception: GroupStatRange;
  /** Сила броска на обнаружение цели. */
  scouting: GroupStatRange;
  /** Сложность обнаружения отряда, если в POI не задана своя discoveryDifficulty. */
  stealth: GroupStatRange;
  /** Максимальная выносливость. Новый отряд начинает с полным запасом. */
  maxStamina: GroupStatRange;
  /** Положительная скорость ходьбы одного бойца до штрафа за численность и поправки на темп. */
  baseWalkSpeed: number;
}

export type GroupArchetypeMap = Readonly<Record<string, GroupArchetypeProfile>>;

export interface GroupCharacteristics extends ScoutProfile {
  /** Сила одного бойца. Для силы всего отряда умножается на текущую численность. */
  fighterPower: number;
  stealth: number;
  maxStamina: number;
  baseWalkSpeed: number;
}

export interface PlayerRegionTestSettings {
  playerPower: number;
  playerProsperity?: number;
}

export interface PlayerRegionTestInput {
  playerPower?: number;
  playerProsperity?: number | null;
}
