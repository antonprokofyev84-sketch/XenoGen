/**
 * Разведка и открытая встреча обновляют одну и ту же память. Новые сведения
 * меняют приоритет цели, но сами по себе не меняют решения о ней.
 */
import { GROUP_ALERT_MINUTES } from '@/data/region.rules';
import { groupComposition } from '@/systems/region/groupCharacteristics';
import { rollWindowContact, scriptedDecision } from '@/systems/region/groupReaction';
import type { EncounterObserver } from '@/systems/region/groupReaction';
import { scoreTargetPriority } from '@/systems/region/targetPriority';
import type {
  EncounterDecision,
  GroupAlert,
  GroupComposition,
  GroupIntent,
  GroupReaction,
  RegionActorProfile,
} from '@/types/groupReaction.types';
import type { RegionPoint } from '@/types/region.types';

/** Как в advanceWorldTime: после синхронизации мир продолжит с целой миллисекунды. */
export function hasElapsed(until: number, time: number) {
  return until <= Math.round(time);
}

/** Позиция принадлежит памяти наблюдателя и не движется вслед за самой целью. */
export function observedTarget(
  previous: GroupAlert | undefined,
  target: GroupComposition & { position: RegionPoint },
  decision: EncounterDecision,
  time: number,
  priorityScore: number,
  duration = GROUP_ALERT_MINUTES,
): GroupAlert {
  const lastSeenAt = Math.round(time);
  const ignoreUntil = previous?.ignoreUntil;
  return {
    // Решением может быть прежняя запись целиком. Цель снова видна, действует только
    // ещё не истёкшая передышка, в том числе при новом приказе сцены.
    ...decision,
    lostSight: undefined,
    ignoreUntil: ignoreUntil !== undefined && ignoreUntil > time ? ignoreUntil : undefined,
    priorityScore,
    lastSeenAt,
    lastKnownPosition: { ...target.position },
    lastKnownComposition: groupComposition(target),
    until: Math.max(previous?.until ?? lastSeenAt, lastSeenAt + duration * 60_000),
  };
}

export function observeContact(
  observer: EncounterObserver,
  target: RegionActorProfile & { position: RegionPoint },
  relation: number,
  time: number,
  previous?: GroupAlert,
  {
    reaction,
    duration,
    guards,
    intent,
  }: {
    reaction?: GroupReaction;
    duration?: number;
    guards?: readonly GroupComposition[];
    intent?: GroupIntent;
  } = {},
): GroupAlert {
  let decision: EncounterDecision;
  if (reaction !== undefined) decision = scriptedDecision(reaction, previous?.intent);
  else decision = previous ?? rollWindowContact(observer, target, relation, guards, intent);
  const score = scoreTargetPriority(observer, target, relation);
  return observedTarget(previous, target, decision, time, score, duration);
}
