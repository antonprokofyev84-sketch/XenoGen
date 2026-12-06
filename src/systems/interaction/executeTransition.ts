import { worldDraft } from '@/state/gameSlices/world';
import type { StoreState } from '@/state/useGameState';
import type { Rng } from '@/systems/rolls/rng';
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

/** Применяет переход внутри interaction, не перемещая партию. */
function applyLocalTransition(state: StoreState, transition: ActionTransition, rng: Rng): void {
  // Локальное ожидание сохраняет interaction; travel обрабатывается отдельно до этого вызова.
  const interaction = state.interactionSlice.currentInteraction!;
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
      if (isNpcContext(interaction)) {
        endNpcConversation(state, rng);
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

    default:
      return;
  }
}

/** Извлекает обязательный переход до его исполнения, затем продолжает сценарий. */
export function executePendingTransition(state: StoreState, rng: Rng): void {
  // Continue продолжает исходный interaction; до исполнения перехода он сохраняется в state.
  const interaction = state.interactionSlice.currentInteraction!;
  // continueInteraction вызывает исполнитель только в ветке с существующим pendingTransition.
  const transition = state.interactionSlice.pendingTransition!;
  state.interactionSlice.pendingTransition = null;
  const sourcePoi = state.poiSlice.pois[interaction.poiId] as NonCellPoiNode;
  const returningToParent =
    transition.type === 'parentPoi' ||
    ('poiId' in transition && transition.poiId === sourcePoi.parentId);

  // Пометка завершает контент: сохраняется только уже выбранный выход к родителю.
  if (sourcePoi.pendingRemoval && !returningToParent) {
    finishInteractionStep(state, rng);
    return;
  }

  // Ошибка при перемещении через Continue восстанавливает текст и pendingTransition.
  // Пока переход ожидается, игрок не может уйти или продвинуть время. Если вход
  // закрыт по расписанию или цель уже удалена, повторное Continue оставляет игрока в тупике.
  const duration = transition.time;
  switch (transition.type) {
    case 'parentPoi':
    case 'poi': {
      const targetPoiId = transition.type === 'parentPoi' ? sourcePoi.parentId : transition.poiId;
      const travel = TravelManager.computeTravel(state, targetPoiId);
      if (!travel.canTravel) {
        throw new Error(`Cannot travel from ${sourcePoi.id} to ${targetPoiId}`);
      }
      worldDraft.travelToPoi(state, targetPoiId, travel, duration);
      return;
    }
    case 'relocateToPoi':
      if (!returningToParent && !canEnterPoi(state, transition.poiId)) {
        throw new Error(`Cannot relocate from ${sourcePoi.id} to ${transition.poiId}`);
      }
      worldDraft.relocateToPoi(state, transition.poiId, duration);
      return;
  }

  if (duration !== undefined && duration > 0) {
    worldDraft.advanceTime(state, duration);
  }

  if (sourcePoi.pendingRemoval) {
    finishInteractionStep(state, rng);
    return;
  }

  applyLocalTransition(state, transition, rng);
  finishInteractionStep(state, rng);
}
