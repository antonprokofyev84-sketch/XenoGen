import { NPC_DEFINITIONS } from '@/data/initial/npcs';
import type { StoreState } from '@/state/useGameState';
import { resolveText } from '@/systems/text/resolveText';
import type { NpcId } from '@/types/ids.types';
import type { NarrativeBlock } from '@/types/narrativeBlock.types';
import {
  CURRENT_NPC_NAME_PLACEHOLDER,
  CURRENT_NPC_SPEAKER,
  isDialogueLine,
  isThoughtLine,
} from '@/types/narrativeBlock.types';

import { findSlotDefinition } from './actionSources';

/**
 * Разрешение narrative в снимок лога.
 *
 * `$npc` и `{$npc}` подставляются **один раз**, в момент записи: последующая
 * смена occupancy, роли или знакомства уже показанный текст не меняет.
 */

/**
 * Отображаемое имя NPC.
 *
 * Знакомый NPC представлен именем, незнакомый — ролью своего slot.
 *
 * Роль берётся из occupancy, а не из текущего interaction-контекста: имя
 * может понадобиться и для постороннего говорящего, а его роль — та, которую
 * он занимает сам, а не роль собеседника. Неразмещённый NPC роли не имеет
 * и показывается именем.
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

export function resolveNarrativeSnapshot(
  state: StoreState,
  blocks: readonly NarrativeBlock[],
): NarrativeBlock[] {
  // Narrative поступает только в уже созданный текущий interaction.
  const { npcId } = state.interactionSlice.currentInteraction!;
  const displayName = npcId === undefined ? undefined : resolveNpcDisplayName(state, npcId);

  return blocks.map((block) => resolveBlock(block, npcId, displayName));
}
