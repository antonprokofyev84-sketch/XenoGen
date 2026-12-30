/** Назначение задач отрядам при создании и при потере цели или нанимателя. */
import { REGION_MAP_DEFINITIONS } from '@/data/initial/regions';
import { resetGroupManeuver } from '@/systems/region/groupManeuver';
import { patrolAnchorId } from '@/systems/region/groupPatrol';
import { removeRouteTarget } from '@/systems/region/groupRoute';
import { isEscortDefense } from '@/systems/region/groupSupport';
import { regionDistance } from '@/systems/region/movement';
import type { CellId, PoiId } from '@/types/ids.types';
import type {
  PoiMovementDefinition,
  RegionGroupGoal,
  RegionMovementTarget,
  RegionPoint,
} from '@/types/region.types';
import type { NonCellPoiNode, RegionGroupRuntime } from '@/types/worldNode.types';

/**
 * Каждый отряд получает собственную очередь визитов. Якорь source привязывается к базе.
 * Две базы могут отправлять одинаковые патрули, каждый останется у своего дома.
 */
export function createGroupGoal(
  movement: Exclude<PoiMovementDefinition, { behavior: 'tradeRoute' }>,
  shelterId?: PoiId,
): RegionGroupGoal {
  switch (movement.behavior) {
    case 'route':
      return { type: 'route', stops: [...movement.stops], finish: movement.finish };
    case 'escort': {
      const { behavior, ...escort } = movement;
      return { type: behavior, ...escort };
    }
    case 'patrol': {
      // Для source базу передаёт spawnGroup или проверенное размещение с shelterId.
      const anchor =
        movement.anchor.type === 'source'
          ? { type: 'poi' as const, poiId: shelterId! }
          : structuredClone(movement.anchor);
      return { type: 'patrol', anchor, radius: movement.radius };
    }
    case 'stationary':
    case 'wander':
      return { type: movement.behavior };
  }
}

/** После текущего манёвра отряд пойдёт к финишу без промежуточных остановок. */
export function sendGroupToFinish(
  group: Pick<RegionGroupRuntime, 'longTermGoal'>,
  finish: RegionMovementTarget,
) {
  group.longTermGoal = { type: 'route', stops: [], finish };
}

/** Выход выбираем в момент приказа. В следующую полночь пересчитывать его уже не нужно. */
export function leaveRegion(poi: NonCellPoiNode) {
  // Дневной тик и эффект встречи вызывают команду только для отряда с позицией на карте.
  sendGroupToFinish(poi.group!, nearestExit(poi.rootCellId, poi.regionPosition!));
  poi.details.lifetimeDaysLeft = null;
}

/**
 * Обновляет маршрут при потере места. Если исчез сам объект охраны,
 * обычный патруль переходит к свободному движению, наёмники идут к ближайшему выходу.
 */
export function releaseGroupTarget(
  group: Pick<RegionGroupRuntime, 'longTermGoal' | 'awareness' | 'employerFactionId'>,
  id: string,
  position: RegionPoint,
  cellId: CellId,
): void {
  const { longTermGoal: goal, awareness } = group;
  if (awareness.maneuver.type === 'waitForBattle' && awareness.maneuver.targetId === id)
    resetGroupManeuver(awareness);
  if (goal.type === 'route') {
    group.longTermGoal = removeRouteTarget(goal, id);
    return;
  }
  if (patrolAnchorId(goal) !== id) return;
  if (isEscortDefense(awareness.maneuver)) resetGroupManeuver(awareness);
  if (group.employerFactionId === undefined) {
    group.longTermGoal = { type: 'wander' };
    return;
  }
  sendGroupToFinish(group, nearestExit(cellId, position));
}

function nearestExit(cellId: CellId, position: RegionPoint): RegionMovementTarget {
  // Для наёмников и эффекта leaveRegion выход проверяет валидатор, при истечении срока — дневной тик.
  const exits = REGION_MAP_DEFINITIONS[cellId]!.exits!;
  const exit = exits.reduce((best, gate) =>
    regionDistance(position, gate) < regionDistance(position, best) ? gate : best,
  );
  return { type: 'point', position: { ...exit } };
}
