/** Патрулирование вокруг якоря и обход сопровождаемой группы. */
import { MIN_GROUP_STEP_DISTANCE } from '@/data/region.rules';
import { moveToward, randomPointInRadius, regionDistance } from '@/systems/region/movement';
import type {
  PoiMovementDefinition,
  RegionGroupGoal,
  RegionPoi,
  RegionPoint,
  RegionSize,
} from '@/types/region.types';

/** Идентификатор подвижного или статичного POI, за которым следует патруль. */
export function patrolAnchorId(goal: RegionGroupGoal | PoiMovementDefinition) {
  if ('escortTargetId' in goal) return goal.escortTargetId;
  if ('anchor' in goal && goal.anchor?.type === 'poi') return goal.anchor.poiId;
}

type PatrolGoal = Extract<RegionGroupGoal, { type: 'patrol' | 'escort' }>;

/**
 * Круг, который даже самый медленный отряд пересечёт за один шаг, считаем постом.
 * Иначе на одном шаге возможны миллионы поворотов, а в пределах погрешности
 * невозможно выбрать точку, отличную от текущей.
 */
export function patrolRadius(goal: PatrolGoal) {
  const radius = goal.type === 'escort' ? goal.followDistance : goal.radius;
  return 2 * radius <= MIN_GROUP_STEP_DISTANCE ? 0 : radius;
}

/** Для каждого участка берём положение якоря до перемещения всех групп. */
export function patrolArea(goal: PatrolGoal, pois: Readonly<Record<string, RegionPoi>>) {
  const radius = patrolRadius(goal);
  if (goal.type === 'escort') return { center: pois[goal.escortTargetId].position, radius };
  const { anchor } = goal;
  const center = anchor.type === 'point' ? anchor.position : pois[anchor.poiId].position;
  return { center, radius };
}

/**
 * Уводит отставшую группу обратно к району патруля. Внутри района можно продолжить
 * обход, пока выбранная точка остаётся достаточно близко к объекту охраны.
 */
export function preparePatrolWaypoint(
  goal: PatrolGoal,
  position: RegionPoint,
  pois: Readonly<Record<string, RegionPoi>>,
  size: RegionSize,
): void {
  const { center, radius } = patrolArea(goal, pois);
  if (radius === 0 || (goal.type === 'escort' && goal.returning)) {
    if (regionDistance(position, center) > radius + 1e-8) goal.waypoint = { ...center };
    else delete goal.waypoint;
    return;
  }

  // Сохраняем точку до прибытия, пока якорь в пределах двух радиусов от неё.
  const limit = 2 * radius;
  if (
    goal.waypoint &&
    regionDistance(goal.waypoint, center) <= limit &&
    regionDistance(position, goal.waypoint) > 0
  )
    return;
  goal.waypoint =
    regionDistance(position, center) > limit
      ? moveToward(center, position, radius)
      : randomPointInRadius(center, radius, size, position);
}

/** При долгом отсутствии игрока сначала тратим путь на возврат в район патруля. */
export function approximatePatrolPosition(
  position: RegionPoint,
  center: RegionPoint,
  radius: number,
  distance: number,
  size: RegionSize,
): RegionPoint {
  const toArea = Math.max(0, regionDistance(position, center) - radius);
  if (radius === 0 || distance <= toArea) return moveToward(position, center, distance);
  const entry = moveToward(position, center, toArea);
  return moveToward(entry, randomPointInRadius(center, radius, size), distance - toArea);
}
