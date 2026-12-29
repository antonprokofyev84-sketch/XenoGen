/**
 * Оценивает, за кем гнаться, если отряд одновременно заметил несколько целей.
 * Оценка учитывает превосходство по силе, богатство цели и враждебность к ней.
 * Реакцию на цель выбирает groupReaction.ts, решение о смене погони — groupManeuver.ts.
 */
import { GROUP_ARCHETYPE_PROFILES } from '@/data/initial/groupArchetypes';
import { groupPower } from '@/systems/region/groupCharacteristics';
import type { GroupComposition, TargetPriorityWeights } from '@/types/groupReaction.types';

export function combineTargetPriorityWeights(
  motivation: TargetPriorityWeights,
  bias: TargetPriorityWeights,
): TargetPriorityWeights {
  return {
    advantage: motivation.advantage * bias.advantage,
    prosperity: motivation.prosperity * bias.prosperity,
    hostility: motivation.hostility * bias.hostility,
  };
}

/**
 * Умножаем мотивы фракции на поправки архетипа и приводим сумму к единице.
 * Нулевой вес фракции полностью исключает критерий при любом архетипе.
 * Валидатор начальных данных проверяет, что сумма положительна и конечна.
 */
export function resolveTargetPriorityWeights(
  archetypeId: string,
  motivation: TargetPriorityWeights,
): TargetPriorityWeights {
  const raw = combineTargetPriorityWeights(
    motivation,
    GROUP_ARCHETYPE_PROFILES[archetypeId].priorityBias,
  );
  const total = raw.advantage + raw.prosperity + raw.hostility;
  return {
    advantage: raw.advantage / total,
    prosperity: raw.prosperity / total,
    hostility: raw.hostility / total,
  };
}

/**
 * Оценка сохраняется в памяти при наблюдении. Без новой встречи отряд не узнаёт
 * об изменении силы цели. При равных силах вклад преимущества равен половине его веса.
 */
export function scoreTargetPriority(
  observer: GroupComposition & { priorityWeights: TargetPriorityWeights },
  target: GroupComposition & { prosperity: number },
  relation: number,
): number {
  const weights = observer.priorityWeights;
  const powerRatio = groupPower(observer) / groupPower(target);
  const advantage = Math.min(1, Math.max(0, (Math.log2(powerRatio) + 2) / 4));
  const hostility = Math.min(1, Math.max(0, -relation / 100));
  return (
    weights.advantage * advantage +
    (weights.prosperity * target.prosperity) / 9 +
    weights.hostility * hostility
  );
}
