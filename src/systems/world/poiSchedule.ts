/**
 * Общая проверка часов работы для входа игрока и размещения NPC. Временный
 * отказ во входе конкретной партии не закрывает рабочие места для остальных.
 */
import type { TimeOfDayId } from '@/constants';
import type { NonCellPoiNode } from '@/types/worldNode.types';

/**
 * Закрывает место только явная отметка closed на этот период суток.
 * Без расписания или без записи на выбранное время место считается открытым.
 */
export function isPoiOpenAt(
  poi: Pick<NonCellPoiNode, 'schedule'>,
  timeOfDay: TimeOfDayId,
): boolean {
  return poi.schedule?.[timeOfDay] !== 'closed';
}
