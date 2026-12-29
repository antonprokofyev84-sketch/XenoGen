/**
 * Проверяет обычный переход на один уровень дерева мира и возвращает его цену
 * в минутах и выносливости. Например, из таверны можно пройти в комнату или выйти
 * на карту. Само перемещение и смену сцены выполняет state/gameSlices/world.ts.
 */
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { CELL_TO_POI_ENTER, INNER_SCENE_MOVE } from '@/data/travel.rules';
import type { StoreState } from '@/state/useGameState';
import { canEnterPoi } from '@/systems/world/poiEntry';
import type { WorldNode } from '@/types/worldNode.types';
import { isCellNode } from '@/types/worldNode.types';

export type TravelResult = {
  canTravel: boolean;
  staminaCost: number;
  timeCost: number; // minutes
};

const BLOCKED_TRAVEL: TravelResult = {
  canTravel: false,
  staminaCost: Infinity,
  timeCost: Infinity,
};

/**
 * Выход к родителю доступен даже после закрытия входа. На региональной карте
 * путь к месту уже пройден при подходе, поэтому за возвращение в клетку повторно
 * не платим. Вход с карты проходит через подтверждение контакта в контроллере.
 */
function getTreeEdgeTravelResult(
  state: StoreState,
  current: WorldNode,
  target: WorldNode,
): TravelResult {
  // При возврате к родителю ограничения на вход в него не применяются.
  // Доступность самого выхода определяется текущим Frame.
  if (current.parentId === target.id) {
    if (!isCellNode(target)) return { canTravel: true, ...INNER_SCENE_MOVE };
    if (REGION_MAP_DEFINITIONS[target.id]) return { canTravel: true, staminaCost: 0, timeCost: 0 };
    return { canTravel: true, ...CELL_TO_POI_ENTER };
  }
  if (target.parentId !== current.id || !canEnterPoi(state, target.id)) return BLOCKED_TRAVEL;
  if (!isCellNode(current)) return { canTravel: true, ...INNER_SCENE_MOVE };
  // Вход с карты требует контакта и подтверждения через команду региона.
  if (REGION_MAP_DEFINITIONS[current.id]) return BLOCKED_TRAVEL;
  return { canTravel: true, ...CELL_TO_POI_ENTER };
}

export const TravelManager = {
  computeTravel(state: StoreState, targetPoiId: string): TravelResult {
    const { pois } = state.poiSlice;
    const current = pois[state.party.currentPartyPosition];
    const target = pois[targetPoiId];
    if (!current || !target) return BLOCKED_TRAVEL;
    return getTreeEdgeTravelResult(state, current, target);
  },
};
