/**
 * Подготавливает данные текущей сцены для формул, условий и стоимости действий.
 * Например, формула может запросить итоговый уровень опасности места, отношение
 * собеседника или переменную квеста без прямого обращения к игровому стору.
 */
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import type { StoreState } from '@/state/useGameState';
import { resolvePoiRegionLevels } from '@/systems/world/regionLevels';
import type { ActionContext } from '@/types/action.types';
import { isRunningQuest } from '@/types/questRuntime.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

import { readCurrentInteractionTension } from './dailyMemory';
import { resolveCurrentNpcEffectiveRelation } from './effectiveRelation';

/**
 * Вызывается при открытой сцене. При расчёте её вариантов один и тот же контекст
 * передаётся всем проверкам и формулам.
 */
export function buildActionContext(state: StoreState): ActionContext {
  // Action, Interceptor или resolver вызывают builder только для текущего interaction.
  const interaction = state.interactionSlice.currentInteraction!;
  const { poiId, slotId, npcId, activeFrameId } = interaction;
  const poi = state.poiSlice.pois[poiId] as NonCellPoiNode;
  const rootCell = state.poiSlice.pois[poi.rootCellId] as CellNode;

  return {
    poiId,
    slotId,
    npcId,
    frameId: activeFrameId,
    regionLevels: resolvePoiRegionLevels(rootCell, POI_TEMPLATES[poi.templateId], poi),
    currentNpcAffection: npcId === undefined ? undefined : state.npcSlice.byId[npcId].affection,
    effectiveRelation: resolveCurrentNpcEffectiveRelation(state),
    tension: readCurrentInteractionTension(state),
    getQuestVar(questId, key) {
      const quest = state.questSlice.questsById[questId];
      if (quest && isRunningQuest(quest)) return quest.vars[key];
    },
  };
}
