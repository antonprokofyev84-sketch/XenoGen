import { worldDraft } from '@/state/gameSlices/world';
import type { StoreState } from '@/state/useGameState';
import { TravelManager } from '@/systems/travel/travelManager';
import { canEnterPoi } from '@/systems/world/poiEntry';
import type { ActionTransition } from '@/types/action.types';
import { isNpcContext } from '@/types/interactionRuntime.types';
import type { NonCellPoiNode } from '@/types/worldNode.types';

import { assertInnerFrameId } from './frameIds';
import {
  endNpcConversation,
  finishInteractionStep,
  openFrame,
  openRootFrame,
} from './interactionState';

type LocalTransition = Exclude<
  ActionTransition,
  { type: 'poi' | 'parentPoi' | 'relocateToPoi' | 'enterRegion' }
>;

/** Применяет переход внутри interaction, не перемещая партию. */
function applyLocalTransition(state: StoreState, transition: LocalTransition): void {
  switch (transition.type) {
    case 'frame':
      assertInnerFrameId(transition.frameId);
      openFrame(state, transition.frameId);
      return;

    case 'root':
      openRootFrame(state);
      return;

    case 'currentPoi': {
      // Завершение разговора возвращает тот же interaction в POI root.
      // executePendingTransition сохраняет interaction при локальном переходе.
      const interaction = state.interactionSlice.currentInteraction!;
      if (isNpcContext(interaction)) {
        endNpcConversation(state);
      } else {
        openRootFrame(state);
      }
      return;
    }

    case 'trade':
      state.interactionSlice.isTrading = true;
      return;

    case 'combat':
      console.warn('combat transition находится вне текущей миграции');
      return;
  }

  const unknownTransition: never = transition;
  throw new Error(`Неизвестный локальный переход: ${JSON.stringify(unknownTransition)}`);
}

function returnsToParent(transition: ActionTransition, source: NonCellPoiNode) {
  return (
    transition.type === 'parentPoi' ||
    ('poiId' in transition && transition.poiId === source.parentId)
  );
}

/** За время локального перехода дневной тик может закрыть текущее место. */
function continueInPoi(state: StoreState, source: NonCellPoiNode, transition: LocalTransition) {
  const { time } = transition;
  if (time !== undefined && time > 0) worldDraft.advanceTime(state, time);
  if (!source.pendingRemoval) applyLocalTransition(state, transition);
  finishInteractionStep(state);
}

/** Обычный путь идёт по дереву. Сюжетный перенос проверяет доступность самого места. */
function moveToPoi(
  state: StoreState,
  source: NonCellPoiNode,
  transition: Extract<ActionTransition, { type: 'parentPoi' | 'poi' | 'relocateToPoi' }>,
) {
  const targetPoiId = transition.type === 'parentPoi' ? source.parentId : transition.poiId;
  if (transition.type === 'relocateToPoi') {
    if (targetPoiId !== source.parentId && !canEnterPoi(state, targetPoiId)) {
      throw new Error(`Cannot relocate from ${source.id} to ${targetPoiId}`);
    }
    return worldDraft.relocateToPoi(state, targetPoiId, transition.time);
  }
  const travel = TravelManager.computeTravel(state, targetPoiId);
  if (!travel.canTravel) throw new Error(`Cannot travel from ${source.id} to ${targetPoiId}`);
  worldDraft.travelToPoi(state, targetPoiId, travel, transition.time);
}

/** Извлекает обязательный переход до его исполнения, затем продолжает сценарий. */
export function executePendingTransition(state: StoreState): void {
  // Continue продолжает исходный interaction; до исполнения перехода он сохраняется в state.
  const interaction = state.interactionSlice.currentInteraction!;
  // continueInteraction вызывает исполнитель только в ветке с существующим pendingTransition.
  const transition = state.interactionSlice.pendingTransition!;
  state.interactionSlice.pendingTransition = null;
  const sourcePoi = state.poiSlice.pois[interaction.poiId] as NonCellPoiNode;

  // Пометка завершает контент: сохраняется только уже выбранный выход к родителю.
  if (sourcePoi.pendingRemoval && !returnsToParent(transition, sourcePoi)) {
    finishInteractionStep(state);
    return;
  }

  // Ошибка при перемещении через Continue восстанавливает текст и pendingTransition.
  // Пока переход ожидается, игрок не может уйти или продвинуть время. Если вход
  // закрыт по расписанию или цель уже удалена, повторное Continue оставляет игрока в тупике.
  switch (transition.type) {
    case 'parentPoi':
    case 'poi':
    case 'relocateToPoi':
      return moveToPoi(state, sourcePoi, transition);
    case 'enterRegion':
      if (!worldDraft.enterRegion(state, transition, transition.time))
        throw new Error('Unknown entry for region ' + transition.cellId);
      return;
  }

  continueInPoi(state, sourcePoi, transition);
}
