/**
 * Ищет перехват игрока отрядами, которые уже преследуют его. Во время шага
 * сравниваем траектории, а после шага проверяем, кто действительно дошёл и всё
 * ещё преследует партию. Открытие встречи выполняет interceptDraft в gameSlices/world.ts.
 */
import type { GroupMovement } from '@/systems/region/groupMovement';
import { poiContactTime, withinPoiContact } from '@/systems/region/movement';
import { PLAYER_REGION_ACTOR_ID } from '@/types/groupReaction.types';
import type { RegionPoi, RegionPoint } from '@/types/region.types';

function pursuesPlayer(poi: RegionPoi) {
  const maneuver = poi.group?.awareness.maneuver;
  return maneuver?.type === 'pursue' && maneuver.targetId === PLAYER_REGION_ACTOR_ID;
}

/** Сам контакт не зависит от расписания POI. */
export function hasReachedPlayer(poi: RegionPoi, position: RegionPoint): boolean {
  return pursuesPlayer(poi) && withinPoiContact(poi.position, position);
}

/** Между мировыми событиями достаточно расписания из снимка карты. */
export function canInterceptPlayer(poi: RegionPoi, position: RegionPoint): boolean {
  return !poi.entryBlock && hasReachedPlayer(poi, position);
}

/**
 * Возвращает минуты до первого возможного контакта и всех преследователей для проверки
 * в конце шага. Истинная позиция игрока здесь нужна только для расчёта столкновения.
 */
export function nextPlayerIntercept(
  { pois, paths }: GroupMovement,
  position: RegionPoint,
  velocity: RegionPoint,
) {
  let minutes = Infinity;
  const pursuers: string[] = [];
  for (const id of Object.keys(paths)) {
    const poi = pois[id];
    if (!pursuesPlayer(poi)) continue;
    pursuers.push(id);
    if (poi.entryBlock) continue;
    const contact = poiContactTime(position, velocity, poi.position, paths[id].velocity);
    minutes = Math.min(minutes, contact);
  }
  return { minutes, pursuers };
}
