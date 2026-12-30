/**
 * Проверяет условия действий и событий входа по состоянию мира и текущей сцены.
 * Все пункты списка должны выполняться вместе. Результат conditions определяет,
 * появится ли вариант, а requirements — сможет ли игрок выбрать видимое действие.
 */
import { PROTAGONIST_ID } from '@/constants';
import { NPC_DEFINITIONS } from '@/data/initial/npcs';
import { characterSelectors } from '@/state/gameSlices/characters';
import { inventorySelectors } from '@/state/gameSlices/inventory';
import type { StoreState } from '@/state/useGameState';
import { relationFactionId } from '@/systems/region/actors';
import { playerGroupObservation } from '@/systems/region/groupEncounters';
import { reactionForEncounter } from '@/systems/region/groupReaction';
import type { ActionContext } from '@/types/action.types';
import { isGroupCondition } from '@/types/condition.types';
import type {
  ActionCondition,
  AffectionCondition,
  DefeatedCondition,
  GroupCondition,
  ItemCondition,
  RegionLevelCondition,
  ReputationCondition,
  SkillCondition,
  StatCondition,
  TimesMetCondition,
} from '@/types/condition.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';
import { matchesComparison } from '@/utils/matchesComparison';

/**
 * Если условие не указывает фракцию, берём её у собеседника, а в сцене без NPC —
 * у текущего места или отряда.
 */
function resolveSubjectFactionId(
  state: StoreState,
  actionContext: ActionContext,
): string | undefined {
  if (actionContext.npcId !== undefined) {
    return NPC_DEFINITIONS[actionContext.npcId].faction;
  }

  const poi = state.poiSlice.pois[actionContext.poiId] as NonCellPoiNode;
  return relationFactionId(poi.details.faction, poi.group?.employerFactionId);
}

/**
 * Читает память отряда об игроке на текущую минуту разговора. Отряд ещё может
 * помнить игрока и свою реакцию, хотя обещанная передышка уже закончилась.
 */
function evaluateEncounter(state: StoreState, condition: GroupCondition, context: ActionContext) {
  const poi = state.poiSlice.pois[context.poiId] as NonCellPoiNode;
  const time = state.world.currentTime;
  const observation = playerGroupObservation(poi, time);
  switch (condition.type) {
    case 'groupAlerted':
      return (observation !== undefined) === condition.value;
    case 'groupReaction':
      return observation !== undefined && reactionForEncounter(observation) === condition.reaction;
    case 'groupIgnoringPlayer': {
      const ignoring = (observation?.ignoreUntil ?? 0) > time;
      return ignoring === condition.value;
    }
  }
}

/**
 * Отсчёт от сохранённой переменной позволяет квесту засчитывать только победы
 * после его начала.
 */
function defeatedCount(
  state: StoreState,
  condition: DefeatedCondition,
  context: ActionContext,
): number {
  const total = state.statsSlice.combat.defeated[condition.enemyTypeId] ?? 0;
  const ref = condition.baselineFromVar;
  if (!ref) return total;
  const baseline = context.getQuestVar(ref.questId, ref.key);
  return typeof baseline === 'number' ? total - baseline : total;
}

function evaluateRelationship(
  state: StoreState,
  condition: AffectionCondition | ReputationCondition | TimesMetCondition,
  actionContext: ActionContext,
) {
  switch (condition.type) {
    case 'affection': {
      const npcId = condition.npcId ?? actionContext.npcId;

      // Неразрешимый субъект — ошибка данных, а не обычный `false`.
      if (npcId === undefined) {
        throw new Error('affection: условие без npcId вне slot/NPC-контекста');
      }

      return matchesComparison(state.npcSlice.byId[npcId].affection, condition);
    }

    case 'reputation': {
      const factionId = condition.factionId ?? resolveSubjectFactionId(state, actionContext);

      if (factionId === undefined) return false;

      return matchesComparison(state.factions.reputationById[factionId] ?? 0, condition);
    }

    case 'timesMet':
      return matchesComparison(state.npcSlice.byId[condition.npcId].timesMet, condition);
  }
}

export function evaluateCondition(
  state: StoreState,
  condition: ActionCondition,
  actionContext: ActionContext,
): boolean {
  if (isGroupCondition(condition)) return evaluateEncounter(state, condition, actionContext);
  switch (condition.type) {
    case 'affection':
    case 'reputation':
    case 'timesMet':
      return evaluateRelationship(state, condition, actionContext);
    case 'defeated':
      return matchesComparison(defeatedCount(state, condition, actionContext), condition);
    case 'questVar': {
      // Отсутствующая переменная сохраняет значение undefined.
      const value = actionContext.getQuestVar(condition.questId, condition.key);
      return condition.equals !== undefined
        ? value === condition.equals
        : value !== condition.notEquals;
    }
    case 'questStatus':
      return state.questSlice.questsById[condition.questId].status === condition.status;
    default:
      return matchesComparison(resolveConditionValue(state, condition, actionContext), condition);
  }
}

function resolveConditionValue(
  state: StoreState,
  condition: StatCondition | SkillCondition | ItemCondition | RegionLevelCondition,
  actionContext: ActionContext,
) {
  switch (condition.type) {
    case 'stat': {
      const stats = characterSelectors.selectEffectiveMainStats(PROTAGONIST_ID)(state);
      return stats[condition.statId] ?? 0;
    }

    case 'skill': {
      const skills = characterSelectors.selectEffectiveSkills(PROTAGONIST_ID)(state);
      return skills[condition.skillId] ?? 0;
    }

    case 'item':
      return inventorySelectors.selectPlayerItemCount(condition.itemId)(state);
    case 'regionLevel':
      return actionContext.regionLevels[condition.param];
    default: {
      const unknownCondition: never = condition;
      throw new Error(`Неизвестное условие: ${JSON.stringify(unknownCondition)}`);
    }
  }
}

export function evaluateConditions(
  state: StoreState,
  conditions: readonly ActionCondition[] | undefined,
  actionContext: ActionContext,
): boolean {
  return (
    conditions?.every((condition) => evaluateCondition(state, condition, actionContext)) ?? true
  );
}
