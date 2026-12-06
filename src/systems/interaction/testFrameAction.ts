import { FRAME_DEFINITIONS } from '@/data/initial/frames';
import { useGameState } from '@/state/useGameState';
import type { ActionId } from '@/types/ids.types';

/** Подключает тестовый Action к текущему Frame на время вызова публичной команды. */
export function performTestFrameAction(actionId: ActionId): void {
  const { currentInteraction, actions } = useGameState.getState().interactionSlice;
  if (!currentInteraction) throw new Error('Test Action requires an active Frame');

  const { activeFrameId } = currentInteraction;
  const frame = FRAME_DEFINITIONS[activeFrameId];
  FRAME_DEFINITIONS[activeFrameId] = {
    ...frame,
    actionIds: [...(frame.actionIds ?? []), actionId],
  };
  try {
    actions.performAction(actionId);
  } finally {
    FRAME_DEFINITIONS[activeFrameId] = frame;
  }
}
