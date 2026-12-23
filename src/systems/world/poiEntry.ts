/**
 * Проверяет доступ игрока к POI для навигации и фактического входа. Для подписи
 * на кнопке достаточно причины блокировки. Перед переходом нужно также проверить,
 * что место существует, уже опознано и не ожидает удаления.
 */
import type { StoreState } from '@/state/useGameState';
import { isPoiOpenAt } from '@/systems/world/poiSchedule';
import type { PoiId } from '@/types/ids.types';
import { isCellNode } from '@/types/worldNode.types';
import { resolveTimeOfDay } from '@/utils/timeOfDay';

/** Причина, по которой переход показывается, но недоступен. */
export type PoiEntryBlockReason = 'closed' | 'entryDisabled' | 'entryRefused';

/**
 * Выбирает одну причину для интерфейса. Сначала проверяется расписание, затем
 * запрет входа и оставшиеся дни отказа. Отсутствие причины ещё не разрешает переход.
 */
export function resolvePoiEntryBlock(
  state: Pick<StoreState, 'poiSlice' | 'world'>,
  poiId: PoiId,
): PoiEntryBlockReason | undefined {
  const poi = state.poiSlice.pois[poiId];
  if (!poi || isCellNode(poi)) return undefined;

  if (!isPoiOpenAt(poi, resolveTimeOfDay(state.world.currentTime))) return 'closed';
  if (poi.details.isEntryDisabled) return 'entryDisabled';
  if ((poi.details.entryDisabledDaysLeft ?? 0) > 0) return 'entryRefused';

  return undefined;
}

/**
 * Можно ли войти в POI извне.
 *
 * Помимо показываемых причин сюда входят случаи, которые навигация вообще не
 * предлагает: необнаруженный и помеченный на удаление POI.
 */
export function canEnterPoi(state: StoreState, poiId: PoiId): boolean {
  const poi = state.poiSlice.pois[poiId];
  if (!poi) return false;
  if (isCellNode(poi)) return true;

  if (poi.pendingRemoval || poi.details.discoveryState !== 'revealed') return false;

  return resolvePoiEntryBlock(state, poiId) === undefined;
}
