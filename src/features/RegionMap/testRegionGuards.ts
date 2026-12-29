/**
 * Подготовка стартовых патрулей для тестов разведки и перехвата игрока.
 */
import type { StoreState } from '@/state/useGameState';
import type { NonCellPoiNode } from '@/types/worldNode.types';

/**
 * Отключает случайные обходы, чтобы до первого контакта не менялись расстояния
 * до наблюдателя и порядок бросков. На замеченные угрозы группы по-прежнему реагируют.
 */
export function placeStationaryGuards(draft: StoreState) {
  for (const id of ['fixtureAggressiveGroup', 'fixtureCowardlyGroup']) {
    const guard = draft.poiSlice.pois[id] as NonCellPoiNode;
    // В этих сценариях обе мобильные группы только что созданы при старте игры.
    guard.group!.longTermGoal = { type: 'stationary' };
  }
}
