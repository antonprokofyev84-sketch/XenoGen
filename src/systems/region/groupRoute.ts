/**
 * Исполняет маршрут отряда. Состав торгового рейса выбирает caravanRoute.ts.
 */
import { MIN_GROUP_STEP_DISTANCE, ROUTE_STOP_RADIUS } from '@/data/region.rules';
import type { GroupMovement } from '@/systems/region/groupMovement';
import { hasElapsed } from '@/systems/region/groupObservation';
import { offsetOnMap, regionDistance } from '@/systems/region/movement';
import { gameRng } from '@/systems/rolls/rng';
import type { PoiId } from '@/types/ids.types';
import type {
  RegionGroupGoal,
  RegionGroupRoute,
  RegionMovementTarget,
  RegionPoiSnapshot,
  RegionPoint,
  RegionSize,
} from '@/types/region.types';
import type { NonCellPoiNode, WorldNodesById } from '@/types/worldNode.types';

type Locations = RegionPoiSnapshot['pois'] | WorldNodesById;

/** У координаты уже есть позиция. Для POI один раз выбираем точку на окружности. */
export function prepareRouteStop(
  route: RegionGroupRoute,
  pois: RegionPoiSnapshot['pois'],
  size: RegionSize,
) {
  const stop = route.stops[0];
  if (!stop || stop.target.type !== 'poi' || stop.target.position) return;
  const center = pois[stop.target.poiId].position;
  const angle = gameRng() * 2 * Math.PI;
  const dx = ROUTE_STOP_RADIUS * Math.cos(angle);
  const dy = ROUTE_STOP_RADIUS * Math.sin(angle);
  const position = offsetOnMap(center, dx, dy, size);
  // Шаблон может быть общим у нескольких отрядов.
  route.stops[0] = { ...stop, target: { ...stop.target, position } };
}

export function routeDepartureTime(route: RegionGroupRoute) {
  if (route.arrivedAt === undefined) return;
  return route.arrivedAt + route.stops[0].durationMinutes * 60_000;
}

/** Пустой цикл отклоняется при создании и снимается при потере последней цели. */
export function routeTarget(route: RegionGroupRoute): RegionMovementTarget {
  if (route.finish && !route.stops.length) return route.finish;
  return route.stops[0].target;
}

/** Во время встречи курс читается из дерева мира, на карте и в фоне — из снимка. */
function targetPosition(target: RegionMovementTarget, pois: Locations): RegionPoint {
  switch (target.type) {
    case 'point':
      return target.position;
    case 'poi': {
      const place = pois[target.poiId];
      if ('position' in place) return place.position;
      // Валидатор требует статичное место с позицией, удаление места сразу снимает цель.
      return (place as NonCellPoiNode).regionPosition!;
    }
  }
}

export function routeDestination(route: RegionGroupRoute, position: RegionPoint, pois: Locations) {
  const destination = route.stops[0]?.target.position ?? targetPosition(routeTarget(route), pois);
  const distance = regionDistance(position, destination);
  if (distance === 0 && route.arrivedAt !== undefined) return;
  // Как у патруля, совсем малый круг без ожиданий считаем постом.
  // Иначе при почти совпавших точках прибавка к игровым часам округляется до нуля.
  if (
    !route.finish &&
    distance <= MIN_GROUP_STEP_DISTANCE &&
    route.stops.every(
      (stop) =>
        stop.durationMinutes === 0 &&
        stop.target.position !== undefined &&
        regionDistance(position, stop.target.position) <= MIN_GROUP_STEP_DISTANCE,
    )
  )
    return;
  return destination;
}

function completeVisit(route: RegionGroupRoute) {
  delete route.arrivedAt;
  // Завершаем существующую остановку при прибытии или по сроку текущего визита.
  const visited = route.stops.shift()!;
  if (!route.finish) route.stops.push(visited);
}

export type RouteArrival = { id: PoiId; finish: RegionMovementTarget };

/** Соседние посещения могут совпадать. За одно прибытие достаточно одного оборота. */
function arriveOnRoute(
  route: RegionGroupRoute,
  position: RegionPoint,
  pois: RegionPoiSnapshot['pois'],
  time: number,
) {
  for (let left = route.stops.length; left > 0; left--) {
    const stop = route.stops[0];
    const destination = stop.target.position;
    if (!destination || regionDistance(position, destination) > 0) return;
    if (stop.durationMinutes > 0) {
      route.arrivedAt = Math.round(time);
      return;
    }
    completeVisit(route);
  }
  // Последняя остановка может быть одновременно и финишем.
  if (route.finish && regionDistance(position, targetPosition(route.finish, pois)) === 0)
    return route.finish;
}

/** Без движения новую цель можно достичь только в момент окончания стоянки на том же месте. */
function canArriveOnRoute(
  route: RegionGroupRoute,
  path: GroupMovement['paths'][string] | undefined,
) {
  if (!path) return false;
  if (!path.waypoint && route.arrivedAt === undefined) return false;
  const { maneuver, detour } = path.group.awareness;
  return maneuver.type === 'ordinary' && !detour?.waypoint;
}

/**
 * Сроки истекают у всех, включая участников боёв и собеседника. Достичь новой цели
 * может только группа, которая шла по маршруту на этом участке.
 */
export function advanceRoutes(
  pois: RegionPoiSnapshot['pois'],
  { paths }: GroupMovement,
  time: number,
) {
  const arrivals: RouteArrival[] = [];
  for (const id in pois) {
    const { group, position } = pois[id];
    if (group?.longTermGoal.type !== 'route') continue;
    const route = group.longTermGoal;
    const canArrive = canArriveOnRoute(route, paths[id]);
    const departure = routeDepartureTime(route);
    if (departure !== undefined) {
      if (!hasElapsed(departure, time)) continue;
      completeVisit(route);
    }
    if (!canArrive) continue;
    const finish = arriveOnRoute(route, position, pois, time);
    if (finish) arrivals.push({ id, finish });
  }
  return arrivals;
}

/** При потере места пропускаем все визиты к нему. Остальные сроки сохраняются. */
export function removeRouteTarget(route: RegionGroupRoute, id: PoiId): RegionGroupGoal {
  function lost(target: RegionMovementTarget) {
    return target.type === 'poi' && target.poiId === id;
  }
  if (route.finish && lost(route.finish)) return { type: 'wander' };
  for (let i = route.stops.length - 1; i >= 0; i--) {
    if (!lost(route.stops[i].target)) continue;
    if (i === 0) delete route.arrivedAt;
    route.stops.splice(i, 1);
  }
  if (!route.finish && route.stops.length === 0) return { type: 'wander' };
  return route;
}
