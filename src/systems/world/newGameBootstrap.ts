/**
 * Точка входа в создание мира новой игры. world.actions.startNewGame вызывает
 * bootstrapNewGame после сброса генератора случайных чисел. Все части мира
 * создаются в одной транзакции до первого показа карты.
 */
import { FACTION_DEFINITIONS } from '@/data/initial/factions';
import { NPC_DEFINITIONS } from '@/data/initial/npcs';
import { factionsDraft } from '@/state/gameSlices/factions';
import { npcDraft } from '@/state/gameSlices/npc';
import { occupancyDraft } from '@/state/gameSlices/occupancy';
import { initialPartyTravel } from '@/state/gameSlices/party';
import { poiDraft } from '@/state/gameSlices/poi';
import { questDraft } from '@/state/gameSlices/quest';
import type { StoreState } from '@/state/useGameState';
import { createRegionRuntime } from '@/systems/region/snapshot';

/**
 * Сначала заполняем репутацию, дерево мест, персонажей мира и квесты. Затем
 * помещаем партию в стартовую клетку и создаём запись региона в world.regions.
 * Только теперь можно определить, где по текущему расписанию находятся NPC.
 */
export function bootstrapNewGame(state: StoreState): void {
  state.party.regionTestSettings = { playerPower: 1 };
  state.interactionSlice.currentInteraction = null;
  state.interactionSlice.pendingTransition = null;
  state.interactionSlice.isTrading = false;
  factionsDraft.initializeFactions(
    state,
    Object.fromEntries(
      Object.entries(FACTION_DEFINITIONS).map(([id, definition]) => [
        id,
        definition.initialReputation,
      ]),
    ),
  );
  poiDraft.initializeWorld(state);
  npcDraft.initializeNpcs(state, NPC_DEFINITIONS);
  questDraft.initializeQuests(state);

  Object.assign(state.party, initialPartyTravel());
  state.world.regions = {
    [state.party.currentPartyPosition]: createRegionRuntime(state.world.currentTime),
  };

  occupancyDraft.refreshOccupancy(state);

  state.ui.currentScreen = 'regionMap';
}
