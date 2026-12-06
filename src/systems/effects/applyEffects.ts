import { PROTAGONIST_ID } from '@/constants';
import { INITIAL_POIS_BY_CELL } from '@/data/initial/pois';
import { ITEMS_TEMPLATES_DB } from '@/data/items.templates';
import { inventoryDraft } from '@/state/gameSlices/inventory';
import { partyDraft } from '@/state/gameSlices/party';
import { questDraft } from '@/state/gameSlices/quest';
import type { StoreState } from '@/state/useGameState';
import { modifyNpcDailyTension } from '@/systems/interaction/dailyMemory';
import { applyChangeRegionParameter } from '@/systems/world/dayPass';
import { markPoiForRemoval } from '@/systems/world/worldTree';
import type {
  DisablePoiEntryForDaysEffect,
  Effect,
  SetPoiEntryDisabledEffect,
} from '@/types/gameEffect.types';
import { CURRENT_POI_TARGET } from '@/types/gameEffect.types';
import type { NpcId, PoiId } from '@/types/ids.types';
import type { ItemType } from '@/types/inventory.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';
import { isCellNode, isNonCellNode } from '@/types/worldNode.types';

/**
 * Единый исполнитель effects.
 *
 * Одна и та же функция вызывается из Action, Interceptor и квестовых
 * таймеров, поэтому поведение каждого эффекта описано ровно один раз. Дневные
 * эффекты POI остаются отдельным проходом по чистым данным, но используют ту
 * же реализацию `changeRegionParameter`.
 *
 * Обязательные затраты действия сюда не входят: `cost` принадлежит
 * исполнителю Actions, чтобы проверка и списание работали с одними и теми же
 * уже разрешёнными величинами.
 */

/**
 * Субъект, относительно которого исполняются effects.
 *
 * Отсутствие нужного субъекта — ошибка авторских данных: например
 * `markCurrentPoiForRemoval` в `onExpire` квестового таймера адресовать
 * нечего.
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
  effect: DisablePoiEntryForDaysEffect | SetPoiEntryDisabledEffect,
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

function applyEffect(state: StoreState, effect: Effect, context: EffectContext): void {
  switch (effect.type) {
    case 'setQuestStage':
      questDraft.setQuestStage(state, effect.questId, effect.stageId);
      return;

    case 'setQuestVar':
      questDraft.setQuestVar(state, effect.questId, effect.key, effect.value);
      return;

    case 'snapshotDefeatedCount':
      questDraft.snapshotDefeatedCount(state, effect.questId, effect.key, effect.enemyTypeId);
      return;

    case 'setQuestJournalVisibility':
      questDraft.setQuestJournalVisibility(state, effect.questId, effect.isVisible);
      return;

    case 'completeQuest':
      questDraft.completeQuest(state, effect.questId);
      return;

    case 'changeRegionParameter': {
      const poi = requireCurrentPoi(state, context, effect.type);
      const rootCell = state.poiSlice.pois[poi.rootCellId];

      if (!rootCell || !isCellNode(rootCell)) {
        throw new Error(`changeRegionParameter: не разрешается root cell POI "${poi.id}"`);
      }

      applyChangeRegionParameter(rootCell, effect);
      return;
    }

    case 'failQuest':
      questDraft.failQuest(state, effect.questId);
      return;

    case 'markCurrentPoiForRemoval': {
      const poi = requireCurrentPoi(state, context, effect.type);
      markPoiForRemoval(state.poiSlice.pois, poi.id);
      return;
    }

    case 'disablePoiEntryForDays':
    case 'setPoiEntryDisabled': {
      const poi = resolveEntryEffectTarget(state, context, effect);
      if (!poi) return;

      // Поле хранится только во «включённом» состоянии.
      if (effect.type === 'disablePoiEntryForDays') {
        poi.details.entryDisabledDaysLeft = effect.days;
      } else if (effect.isDisabled) {
        poi.details.isEntryDisabled = true;
      } else {
        delete poi.details.isEntryDisabled;
      }
      return;
    }

    case 'modifyTension': {
      if (context.npcId === undefined) {
        throw new Error('modifyTension: эффект требует slot/NPC-контекст');
      }

      // Достижение порога проверяет исполнитель взаимодействия по возвращении в root:
      // forceExit не должен прерывать открытый внутренний Frame.
      modifyNpcDailyTension(state, context.npcId, effect.delta);
      return;
    }

    case 'modifyPartyStamina':
      partyDraft.changeStamina(state, effect.delta);
      return;

    case 'addMoney':
      inventoryDraft.modifyMoney(state, PROTAGONIST_ID, effect.amount);
      return;

    case 'addItem':
    case 'removeItem': {
      if (!Object.hasOwn(ITEMS_TEMPLATES_DB, effect.itemId)) {
        throw new Error(`${effect.type}: неизвестный предмет "${effect.itemId}"`);
      }

      if (effect.type === 'removeItem') {
        inventoryDraft.removeItemsByTemplate(state, PROTAGONIST_ID, effect.itemId, effect.count);
      } else {
        // Effects не задают редкость награды: выдаётся базовый вариант.
        const template = ITEMS_TEMPLATES_DB[effect.itemId];
        inventoryDraft.addItem(state, PROTAGONIST_ID, {
          templateId: effect.itemId,
          type: template.type as ItemType,
          rarity: 'common',
          quantity: effect.count,
        });
      }
      return;
    }

    default: {
      const unknownEffect: never = effect;
      throw new Error(`Неизвестный effect: ${JSON.stringify(unknownEffect)}`);
    }
  }
}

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
