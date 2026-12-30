/**
 * Намерение зависит от отношения, действие — от правил фракции и прогноза победы.
 * Все шансы в процентах. Повторное наблюдение сохраняет выпавшее решение.
 */
import { ENEMY_THRESHOLD } from '@/data/factions.rules';
import { winChance } from '@/systems/region/winChance';
import { gameRng } from '@/systems/rolls/rng';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type {
  EncounterAction,
  EncounterDecision,
  GroupAlert,
  GroupAwareness,
  GroupComposition,
  GroupIntent,
  GroupReaction,
  HelpWindow,
  ReactionWindow,
  ReactionWindows,
  RegionGroupSimulation,
} from '@/types/groupReaction.types';
import type { RegionPoint } from '@/types/region.types';

/** Для атаки и обхода обе границы проверяются по одному прогнозу. */
export function windowChance(
  window: ReactionWindow | undefined,
  left: number,
  right = left,
): number {
  if (!window) return 0;
  const { max, from, to, slope = 1 } = window;
  const below = from === undefined ? 0 : Math.max(0, from - left);
  const above = to === undefined ? 0 : Math.max(0, right - to);
  return Math.max(0, max - slope * (below + above));
}

/** Помогаем по симпатии, если сами достаточно меняем исход для союзников. */
export function helpChance(
  help: HelpWindow | undefined,
  withUs: number,
  withoutUs: number,
): number {
  const delta = Math.max(0, withUs - withoutUs);
  if (delta < (help?.minDelta ?? 0)) return 0;
  return windowChance(help, withUs, withoutUs);
}

export function intentChances(relation: number): Record<GroupIntent, number> {
  const hostile = Math.max(0, -2 * relation, 50 - relation) / 2;
  const sympathetic = Math.max(0, 2 * relation, 50 + relation) / 2;
  return { hostile, neutral: 100 - hostile - sympathetic, sympathetic };
}

export function selectIntent(chances: Record<GroupIntent, number>, roll: number): GroupIntent {
  if (roll < chances.hostile) return 'hostile';
  if (roll >= 100 - chances.sympathetic) return 'sympathetic';
  return 'neutral';
}

export function rollIntent(relation: number): GroupIntent {
  return selectIntent(intentChances(relation), gameRng() * 100);
}

/** При враждебном намерении атака и обход делят пересечение поровну. */
export function encounterChances(
  groupReactionRules: ReactionWindows,
  victory: number,
): Record<EncounterAction, number> {
  const attack = windowChance(groupReactionRules.attack, victory);
  const avoid = windowChance(groupReactionRules.avoid, victory);
  const total = attack + avoid;
  const halfOverlap = Math.max(0, total - 100) / 2;
  return {
    attack: attack - halfOverlap,
    neutral: Math.max(0, 100 - total),
    avoid: avoid - halfOverlap,
  };
}

export function selectEncounterAction(
  chances: Record<EncounterAction, number>,
  roll: number,
): EncounterAction {
  if (roll < chances.attack) return 'attack';
  if (roll >= 100 - chances.avoid) return 'avoid';
  return 'neutral';
}

/** Выбор для новой встречи. При нейтральном намерении и симпатии хватает одного броска. */
export function rollEncounter(
  groupReactionRules: ReactionWindows,
  relation: number,
  ours: readonly GroupComposition[],
  enemy: readonly GroupComposition[],
  intent = rollIntent(relation),
): { intent: GroupIntent; action: EncounterAction } {
  return { intent, action: rollEncounterAction(groupReactionRules, intent, ours, enemy) };
}

/** При пересмотре после боя сохраняем намерение и считаем W по новому составу. */
export function rollEncounterAction(
  groupReactionRules: ReactionWindows,
  intent: GroupIntent,
  ours: readonly GroupComposition[],
  enemy: readonly GroupComposition[],
): EncounterAction {
  if (intent !== 'hostile') return 'neutral';
  const chances = encounterChances(groupReactionRules, winChance(ours, enemy));
  return selectEncounterAction(chances, gameRng() * 100);
}

export type EncounterObserver = Pick<
  RegionGroupSimulation,
  'groupReactionRules' | 'employerFactionId' | 'headcount' | 'fighterPower' | 'priorityWeights'
>;

/** Охрана по найму может напасть первой только на врага нанимателя. */
export function rollWindowContact(
  observer: EncounterObserver,
  target: GroupComposition,
  relation: number,
  guards: readonly GroupComposition[] = [],
  intent?: GroupIntent,
): EncounterDecision {
  const groupReactionRules =
    observer.employerFactionId !== undefined && relation > ENEMY_THRESHOLD
      ? { avoid: observer.groupReactionRules.avoid }
      : observer.groupReactionRules;
  return rollEncounter(groupReactionRules, relation, [observer], [target, ...guards], intent);
}

/** Первый выбор запоминаем. На поведение преследователя реагируем один раз. */
export function checkChase(
  observer: GroupComposition & { groupReactionRules: ReactionWindows },
  record: GroupAlert,
  relation: number,
): boolean {
  switch (record.action) {
    case 'attack':
      return false;
    case 'avoid':
      return true;
    case 'neutral':
      if (record.intent === 'sympathetic') return false;
      record.chaseResponse ??= rollChaseResponse(observer, record.lastKnownComposition, relation);
      return record.chaseResponse === 'flee';
  }
}

function rollChaseResponse(
  observer: GroupComposition & { groupReactionRules: ReactionWindows },
  target: GroupComposition,
  relation: number,
) {
  if (rollIntent(relation) === 'sympathetic') return 'stay';
  const victory = winChance([observer], [target]);
  return gameRng() * 100 < windowChance(observer.groupReactionRules.avoid, victory)
    ? 'flee'
    : 'stay';
}

/** Явное решение сцены заменяет действие без нового броска намерения. */
export function scriptedDecision(
  reaction: GroupReaction,
  intent: GroupIntent | null = null,
): EncounterDecision {
  switch (reaction) {
    case 'aggressive':
      return { intent, action: 'attack' };
    case 'neutral':
      return { intent, action: 'neutral' };
    case 'cowardly':
      return { intent, action: 'avoid', threat: 'scripted' };
  }
}

/** Общий словарь для условий встречи и подсказки игроку. */
export function reactionForEncounter(decision: EncounterDecision): GroupReaction {
  if (decision.threat || decision.action === 'avoid') return 'cowardly';
  return decision.action === 'attack' ? 'aggressive' : 'neutral';
}

export function isAvoided(id: string, record: GroupAlert): boolean {
  if (record.threat || record.ignoreUntil !== undefined) return false;
  // После отрыва не прокладываем путь обратно через игрока. Первое решение не меняем.
  return (
    record.action === 'avoid' || (id === PLAYER_REGION_ACTOR_ID && record.chaseResponse === 'flee')
  );
}

export function avoidancePositions({ observations, battleAlarms }: GroupAwareness): RegionPoint[] {
  return Object.keys(observations)
    .sort()
    .filter((id) => !battleAlarms?.[id] && isAvoided(id, observations[id]))
    .map((id) => observations[id].lastKnownPosition);
}
