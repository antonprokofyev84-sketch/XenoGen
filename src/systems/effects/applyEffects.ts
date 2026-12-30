/**
 * Применяет игровые последствия действий, событий входа и квестовых таймеров
 * в той же транзакции, что и вызвавшая их команда. Стоимость действия проверяет
 * и списывает сам исполнитель Actions. Ежедневные правила мест исполняет dayPass.ts.
 */
import { PROTAGONIST_ID } from '@/constants';
import { INITIAL_POIS_BY_CELL } from '@/data/initial/pois';
import { ITEMS_TEMPLATES_DB } from '@/data/items.templates';
import { inventoryDraft } from '@/state/gameSlices/inventory';
import { partyDraft } from '@/state/gameSlices/party';
import { poiDraft } from '@/state/gameSlices/poi';
import { questDraft } from '@/state/gameSlices/quest';
import type { StoreState } from '@/state/useGameState';
import { applyRegionChange, prepareRegionChange } from '@/systems/effects/regionEffects';
import { modifyNpcDailyTension } from '@/systems/interaction/dailyMemory';
import {
  grantGroupReprieve,
  noticePlayerByGroup,
  startGroupBattle,
} from '@/systems/region/groupEncounters';
import { leaveRegion } from '@/systems/region/groupGoal';
import { rollChance } from '@/systems/rolls/rng';
import { catchUpRegionDraft } from '@/systems/world/regionSimulation';
import type {
  AddItemEffect,
  Effect,
  GroupEffect,
  NpcEffect,
  PoiEffect,
  PoiEntryEffect,
  QuestEffect,
  RegionEffect,
  RemoveItemEffect,
} from '@/types/gameEffect.types';
import { CURRENT_POI_TARGET, isGroupEffect, isQuestEffect } from '@/types/gameEffect.types';
import type { NpcId, PoiId } from '@/types/ids.types';
import type { ItemType } from '@/types/inventory.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';
import { isCellNode, isNonCellNode } from '@/types/worldNode.types';

/**
 * Где и с кем происходит событие. Например, для удаления текущего места нужен poiId,
 * а у квестового таймера может вообще не быть активной сцены.
 */
export interface EffectContext {
  readonly poiId?: PoiId;
  readonly npcId?: NpcId;
}

function requireCurrentPoi(
  state: StoreState,
  context: EffectContext,
  effectType: Effect['type'],
): NonCellPoiNode {
  if (context.poiId === undefined) {
    throw new Error(`${effectType}: эффект требует текущий POI`);
  }

  const poi = state.poiSlice.pois[context.poiId];
  if (!poi || isCellNode(poi)) {
    throw new Error(`${effectType}: не разрешается текущий POI "${context.poiId}"`);
  }
  return poi;
}

function resolveEntryEffectTarget(
  state: StoreState,
  context: EffectContext,
  effect: PoiEntryEffect,
): NonCellPoiNode | undefined {
  const { poiId, type } = effect;
  if (poiId === CURRENT_POI_TARGET) return requireCurrentPoi(state, context, type);

  const poi = state.poiSlice.pois[poiId];
  if (poi && isNonCellNode(poi)) return poi;

  // Таймер или Action могут обратиться к POI, который уже удалён дневным циклом.
  if (
    poi === undefined &&
    Object.values(INITIAL_POIS_BY_CELL).some((pois) =>
      pois?.some((initial) => initial.id === poiId),
    )
  ) {
    return undefined;
  }
  throw new Error(`${type}: не разрешается POI "${poiId}"`);
}

/**
 * Применяет решение игрока во время разговора с отрядом. Если игрок выторговал
 * передышку после часа переговоров, сначала проигрываем этот час для остальных NPC.
 * Только потом меняем память собеседника и его реакцию.
 */
function applyEncounterEffect(
  state: StoreState,
  effect: GroupEffect,
  context: EffectContext,
): void {
  const poi = requireCurrentPoi(state, context, effect.type);
  // Сначала проводим прошедшее время встречи, иначе эффект применился бы задним числом.
  catchUpRegionDraft(state, poi.rootCellId, poi.id);
  switch (effect.type) {
    case 'leaveRegion':
      return leaveRegion(poi);
    case 'groupReprieve':
      return grantGroupReprieve(state, poi);
    case 'startGroupBattle':
      return startGroupBattle(state, poi);
    case 'setGroupReaction':
      return noticePlayerByGroup(state, poi, effect.reaction, effect.memoryMinutes);
    case 'noticePlayer':
      return noticePlayerByGroup(state, poi);
  }
}

function applyQuestEffect(state: StoreState, effect: QuestEffect): void {
  switch (effect.type) {
    case 'setQuestStage':
      return questDraft.setQuestStage(state, effect.questId, effect.stageId);
    case 'setQuestVar':
      return questDraft.setQuestVar(state, effect.questId, effect.key, effect.value);
    case 'snapshotDefeatedCount':
      return questDraft.snapshotDefeatedCount(
        state,
        effect.questId,
        effect.key,
        effect.enemyTypeId,
      );
    case 'setQuestJournalVisibility':
      return questDraft.setQuestJournalVisibility(state, effect.questId, effect.isVisible);
    case 'completeQuest':
      return questDraft.completeQuest(state, effect.questId);
    case 'failQuest':
      return questDraft.failQuest(state, effect.questId);
  }
}

function applyEntryEffect(state: StoreState, context: EffectContext, effect: PoiEntryEffect): void {
  const poi = resolveEntryEffectTarget(state, context, effect);
  if (!poi) return;

  switch (effect.type) {
    case 'disablePoiEntryForDays':
      poi.details.entryDisabledDaysLeft = effect.days;
      return;
    case 'setPoiEntryDisabled':
      if (effect.isDisabled) poi.details.isEntryDisabled = true;
      else delete poi.details.isEntryDisabled;
  }
}

function applyItemEffect(state: StoreState, effect: AddItemEffect | RemoveItemEffect): void {
  const { itemId, count } = effect;
  if (!Object.hasOwn(ITEMS_TEMPLATES_DB, itemId)) {
    throw new Error(`${effect.type}: неизвестный предмет "${itemId}"`);
  }

  switch (effect.type) {
    case 'removeItem':
      inventoryDraft.removeItemsByTemplate(state, PROTAGONIST_ID, itemId, count);
      return;
    case 'addItem':
      // Эффект выдаёт предмет базовой редкости.
      inventoryDraft.addItem(state, PROTAGONIST_ID, {
        templateId: itemId,
        type: ITEMS_TEMPLATES_DB[itemId].type as ItemType,
        rarity: 'common',
        quantity: count,
      });
  }
}

function applyCurrentRegionEffect(
  state: StoreState,
  effect: RegionEffect,
  context: EffectContext,
): void {
  const poi = requireCurrentPoi(state, context, effect.type);
  const cell = state.poiSlice.pois[poi.rootCellId];
  if (!cell || !isCellNode(cell)) {
    throw new Error(`changeRegionParameter: не разрешается root cell POI "${poi.id}"`);
  }
  if (effect.chance !== undefined && !rollChance(effect.chance)) return;
  const change = prepareRegionChange(cell, effect);
  if (change) applyRegionChange(change);
}

function applyWorldEffect(
  state: StoreState,
  effect: PoiEffect | NpcEffect,
  context: EffectContext,
): void {
  switch (effect.type) {
    case 'markCurrentPoiForRemoval': {
      const poi = requireCurrentPoi(state, context, effect.type);
      return poiDraft.markPoiForRemoval(state, poi.id);
    }

    case 'disablePoiEntryForDays':
    case 'setPoiEntryDisabled':
      return applyEntryEffect(state, context, effect);
    case 'modifyTension': {
      if (context.npcId === undefined) {
        throw new Error('modifyTension: эффект требует slot/NPC-контекст');
      }

      // Достижение порога проверяет исполнитель взаимодействия по возвращении в root:
      // forceExit не должен прерывать открытый внутренний Frame.
      modifyNpcDailyTension(state, context.npcId, effect.delta);
      return;
    }

    default: {
      const unknownEffect: never = effect;
      throw new Error(`Неизвестный effect: ${JSON.stringify(unknownEffect)}`);
    }
  }
}

function applyEffect(state: StoreState, effect: Effect, context: EffectContext): void {
  if (isGroupEffect(effect)) return applyEncounterEffect(state, effect, context);
  if (isQuestEffect(effect)) return applyQuestEffect(state, effect);
  switch (effect.type) {
    case 'changeRegionParameter':
      return applyCurrentRegionEffect(state, effect, context);
    case 'modifyPartyStamina':
      return partyDraft.changeStamina(state, effect.delta);
    case 'addMoney':
      return inventoryDraft.modifyMoney(state, PROTAGONIST_ID, effect.amount);
    case 'addItem':
    case 'removeItem':
      return applyItemEffect(state, effect);
    default:
      return applyWorldEffect(state, effect, context);
  }
}

/** Исполняет эффекты по порядку. Следующий эффект уже видит изменения предыдущего. */
export function applyEffects(
  state: StoreState,
  effects: readonly Effect[] | undefined,
  context: EffectContext = {},
): void {
  if (!effects) return;

  for (const effect of effects) {
    applyEffect(state, effect, context);
  }
}

/** Effects результата текущего Action или Interceptor. */
export function applyCurrentInteractionEffects(
  state: StoreState,
  effects: readonly Effect[] | undefined,
): void {
  // Исполнитель результата работает только внутри существующего interaction.
  const interaction = state.interactionSlice.currentInteraction!;
  applyEffects(state, effects, { poiId: interaction.poiId, npcId: interaction.npcId });
}
