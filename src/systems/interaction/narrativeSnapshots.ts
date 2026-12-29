/**
 * Готовит текст для записи в историю текущей сцены. Имя говорящего, подстановки
 * в репликах и состав защиты при нападении определяются в момент события.
 * Поэтому дальнейшее знакомство с NPC или гибель охраны не переписывает старые записи.
 */
import { NPC_DEFINITIONS } from '@/data/initial/npcs';
import type { StoreState } from '@/state/useGameState';
import { describeGroupDefenders } from '@/systems/region/groupPresentation';
import { resolveText } from '@/systems/text/resolveText';
import type { NpcId } from '@/types/ids.types';
import type { NarrativeBlock } from '@/types/narrativeBlock.types';
import {
  CURRENT_NPC_NAME_PLACEHOLDER,
  CURRENT_NPC_SPEAKER,
  GROUP_DEFENDERS_BLOCK,
  isDialogueLine,
  isThoughtLine,
} from '@/types/narrativeBlock.types';

import { findSlotDefinition } from './actionSources';

/**
 * Знакомого NPC показываем по имени. Для незнакомого ищем роль по его собственному
 * месту в мире, ведь реплику может произнести и другой персонаж. Если такой роли
 * нет, используем имя.
 */
export function resolveNpcDisplayName(state: StoreState, npcId: NpcId): string {
  const authoredName = NPC_DEFINITIONS[npcId].name;
  const isKnown = state.npcSlice.byId[npcId].timesMet > 0;

  if (isKnown) return authoredName;

  const placement = state.occupancySlice.npcPlacements[npcId];
  if (!placement) return authoredName;

  // Occupancy создаёт placement только для существующего slot его POI.
  return findSlotDefinition(state, placement.poiId, placement.slotId)!.role;
}

function substituteName(text: string, displayName: string | undefined): string {
  return text.replaceAll(CURRENT_NPC_NAME_PLACEHOLDER, () => {
    if (displayName === undefined) {
      throw new Error(
        `Narrative placeholder ${CURRENT_NPC_NAME_PLACEHOLDER} requires an NPC context`,
      );
    }
    return displayName;
  });
}

function resolveBlock(
  block: NarrativeBlock,
  npcId: NpcId | undefined,
  displayName: string | undefined,
): NarrativeBlock {
  if (isDialogueLine(block)) {
    let { speakerId } = block;
    if (speakerId === CURRENT_NPC_SPEAKER) {
      if (npcId === undefined) {
        throw new Error(`Narrative speaker ${CURRENT_NPC_SPEAKER} requires an NPC context`);
      }
      speakerId = npcId;
    }
    return { speakerId, text: substituteName(resolveText(block.text), displayName) };
  }
  if (isThoughtLine(block)) {
    return { thought: substituteName(resolveText(block.thought), displayName) };
  }
  return substituteName(resolveText(block), displayName);
}

/**
 * Заменяет ссылки на собеседника и разворачивает блок защитников в несколько строк
 * до того, как текст попадёт в журнал.
 */
export function resolveNarrativeSnapshot(
  state: StoreState,
  blocks: readonly NarrativeBlock[],
): NarrativeBlock[] {
  // Narrative поступает только в уже созданный текущий interaction.
  const { npcId } = state.interactionSlice.currentInteraction!;
  const displayName = npcId === undefined ? undefined : resolveNpcDisplayName(state, npcId);

  return blocks.flatMap<NarrativeBlock>((block) => {
    if (block === GROUP_DEFENDERS_BLOCK) return describeGroupDefenders(state);
    return resolveBlock(block, npcId, displayName);
  });
}
