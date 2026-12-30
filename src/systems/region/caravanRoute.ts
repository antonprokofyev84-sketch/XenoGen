/** Выбирает торговый рейс. Движение по готовому маршруту — в groupRoute.ts. */
import { POI_TEMPLATES } from '@/data/initial/poiTemplates';
import { CARAVAN_ROUTE_RULES } from '@/data/region.rules';
import { regionDistance } from '@/systems/region/movement';
import { pickOne, randomInt, rollChance } from '@/systems/rolls/rng';
import type { PoiId, PoiTemplateId } from '@/types/ids.types';
import type { RegionGroupRoute, RegionPoint } from '@/types/region.types';

/**
 * Выбирает одну или две разные остановки и сохраняет их порядок по дороге от въезда.
 * Если на карте есть другие ворота, караван выйдет через одни из них.
 */
export function generateCaravanRoute(
  entry: RegionPoint,
  exits: readonly RegionPoint[],
  candidates: readonly PoiId[],
): RegionGroupRoute {
  const { secondStopChance, minStayHours, maxStayHours } = CARAVAN_ROUTE_RULES;
  const alternatives = exits.filter((gate) => regionDistance(entry, gate) > 0);
  const exit = pickOne(alternatives) ?? entry;
  const first = randomInt(0, candidates.length - 1);
  const selected = [first];
  if (candidates.length > 1 && rollChance(secondStopChance)) {
    const other = randomInt(0, candidates.length - 2);
    selected.push(other < first ? other : other + 1);
    selected.sort((a, b) => a - b);
  }
  return {
    type: 'route',
    stops: selected.map((index) => ({
      target: { type: 'poi', poiId: candidates[index] },
      durationMinutes: randomInt(minStayHours, maxStayHours) * 60,
    })),
    finish: { type: 'point', position: { ...exit } },
  };
}

export function isTradeCaravan(templateId: PoiTemplateId) {
  return POI_TEMPLATES[templateId].movement?.behavior === 'tradeRoute';
}
