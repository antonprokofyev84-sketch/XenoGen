/**
 * Общие проверки чисел и обходы структур начальных данных. Валидаторы используют
 * один порядок обхода веток проверки и слотов NPC, чтобы видеть одни и те же
 * варианты результатов и назначения персонажей.
 */
import type { NpcSlotDefinition, NpcSlotsByGroup } from '@/types/poiContent.types';

export function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

/** Шанс события задаётся долей от 0 до 1. Проценты реакции групп проверяются отдельно. */
export function isProbability(value: number): boolean {
  return value >= 0 && value <= 1;
}

/** Собирает прямой результат либо обе ветки проверки Action или Interceptor. */
export function collectOutcomes<T>(definition: {
  check?: { onSuccess: T; onFail: T };
  result?: T;
}): T[] {
  if (definition.check) {
    return [definition.check.onSuccess, definition.check.onFail];
  }

  return definition.result === undefined ? [] : [definition.result];
}

/** Возвращает места работы, отдыха и проживания вместе с их категориями. */
export function listSlotGroups(
  npcSlots: NpcSlotsByGroup | undefined,
): readonly (readonly [string, readonly NpcSlotDefinition[]])[] {
  if (!npcSlots) {
    return [];
  }

  return [
    ['work', npcSlots.work ?? []] as const,
    ['freeTime', npcSlots.freeTime ?? []] as const,
    ['home', npcSlots.home ?? []] as const,
  ];
}
