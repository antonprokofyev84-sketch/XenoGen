/**
 * Ищет следующую точку бегства, когда группа уже решила отступать. Сравнивает
 * несколько направлений с учётом всех свежих угроз, края карты и предыдущего курса.
 * После каждого участка groupMovement.ts может запросить новую точку.
 */
import {
  GROUP_FLEE_BOUNDARY_RADIUS,
  GROUP_FLEE_BOUNDARY_WEIGHT,
  REGION_POI_CONTACT_DISTANCE,
} from '@/data/region.rules';
import { clampRegionPoint, distanceToSegment, regionDistance } from '@/systems/region/movement';
import type { GroupFleeManeuver } from '@/types/groupReaction.types';
import type { RegionPoint, RegionSize } from '@/types/region.types';

const MIN_THREAT_DISTANCE = 24;
const DIRECTION_EPSILON = 0.001;
const MIN_BOUNDARY_TURN_CLEARANCE_RATIO = 0.95;
const dot = (a: RegionPoint, b: RegionPoint) => a.x * b.x + a.y * b.y;
const margin = (p: RegionPoint, size: RegionSize) =>
  Math.min(p.x, p.y, size.width - p.x, size.height - p.y);

function threatPressure(
  position: RegionPoint,
  previous: RegionPoint,
  threats: readonly RegionPoint[],
): RegionPoint {
  const sum = { x: 0, y: 0 };
  let totalWeight = 0;
  for (const threat of threats) {
    const distance = regionDistance(position, threat);
    const weight = 1 / Math.max(distance, MIN_THREAT_DISTANCE);
    let away = previous;
    if (distance > 1e-9)
      away = { x: (position.x - threat.x) / distance, y: (position.y - threat.y) / distance };
    sum.x += away.x * weight;
    sum.y += away.y * weight;
    totalWeight += weight;
  }
  return { x: sum.x / totalWeight, y: sum.y / totalWeight };
}

function escapeAngles(
  sum: RegionPoint,
  previous: RegionPoint,
  threats: readonly RegionPoint[],
): number[] {
  if (Math.hypot(sum.x, sum.y) >= DIRECTION_EPSILON) return [Math.atan2(sum.y, sum.x)];
  // Для двух угроз центры обоих вееров лежат на перпендикулярах к их общей оси.
  let angle = Math.atan2(previous.y, previous.x);
  if (threats.length === 2 && regionDistance(threats[0], threats[1]) > 1e-9)
    angle = Math.atan2(threats[1].y - threats[0].y, threats[1].x - threats[0].x) + Math.PI / 2;
  return [angle, angle + Math.PI];
}

/**
 * Вызывается при активном уклонении хотя бы от одной угрозы. Сохраняет выбранное
 * направление в maneuver, чтобы на следующем шаге продолжить поворот вдоль границы.
 */
export function chooseFleeTarget(
  position: RegionPoint,
  size: RegionSize,
  threats: readonly RegionPoint[],
  maneuver: GroupFleeManeuver,
): RegionPoint {
  const quarter = Math.min(size.width, size.height) / 4;
  const length = Math.min(120, quarter);
  const previous = maneuver.direction ?? { x: 1, y: 0 };
  const sum = threatPressure(position, previous, threats);
  const radius = Math.min(GROUP_FLEE_BOUNDARY_RADIUS, quarter);
  const boundaryWeight = (distance: number) =>
    GROUP_FLEE_BOUNDARY_WEIGHT * Math.max(0, 1 - distance / radius) ** 2;
  const boundaryPressure = (point: RegionPoint) =>
    boundaryWeight(point.x) +
    boundaryWeight(size.width - point.x) +
    boundaryWeight(point.y) +
    boundaryWeight(size.height - point.y);
  sum.x += boundaryWeight(position.x) - boundaryWeight(size.width - position.x);
  sum.y += boundaryWeight(position.y) - boundaryWeight(size.height - position.y);
  // Проверяем направления в пределах полукруга вокруг предполагаемого курса.
  const fan = (center: number): RegionPoint[] => {
    const points: RegionPoint[] = [];
    for (let i = 0; i <= 16; i++) {
      const direction = center - Math.PI / 2 + (i * Math.PI) / 16;
      const target = {
        x: position.x + Math.cos(direction) * length,
        y: position.y + Math.sin(direction) * length,
      };
      // Учитываем погрешность при движении точно вдоль края карты.
      if (margin(target, size) >= -1e-9) points.push(clampRegionPoint(target, size));
    }
    return points;
  };
  const nearest = (point: RegionPoint) =>
    Math.min(...threats.map((threat) => regionDistance(point, threat)));
  const distance = nearest(position);
  // Далёкая конечная точка может лежать за спиной врага. Для каждой угрозы ищем
  // ближайшую к ней точку на всём отрезке пути и берём худшую из этих дистанций.
  const pathClearance = (target: RegionPoint) =>
    Math.min(...threats.map((threat) => distanceToSegment(threat, position, target)));
  const pressure = boundaryPressure(position);
  // Плавный поворот от края может слегка приблизить далёкую угрозу, но не вести к контакту.
  const turnClearance = Math.max(
    distance * MIN_BOUNDARY_TURN_CLEARANCE_RATIO,
    Math.min(distance, REGION_POI_CONTACT_DISTANCE * 2),
  );
  // Одну оценку участка используем и для отбора безопасных направлений, и при сравнении.
  const evaluate = (target: RegionPoint) => {
    const clearance = pathClearance(target);
    const endDistance = nearest(target);
    const safer = endDistance > distance + 1e-9 && clearance >= distance - 1e-9;
    const travel = regionDistance(position, target);
    const direction = { x: (target.x - position.x) / travel, y: (target.y - position.y) / travel };
    const score =
      ((endDistance - distance) / length) * 4 +
      ((clearance - distance) / length) * 8 +
      Math.min(1, margin(target, size) / length) * 2 +
      (pressure - boundaryPressure(target)) * 4 +
      dot(sum, direction) * 0.5 +
      dot(previous, direction) * 0.75;
    return { target, clearance, safer, score };
  };
  type Candidate = ReturnType<typeof evaluate>;
  const best = (points: Candidate[]) => {
    // Угроза рядом запрещает сближение. Вдали допустим плавный поворот от края.
    const improving = points.filter((point) => point.safer);
    const surrounded = improving.length === 0;
    let candidates = points;
    if (!surrounded) {
      candidates =
        pressure > 0
          ? points.filter((point) => point.clearance >= turnClearance - 1e-9)
          : improving;
    }
    return candidates.reduce((selected, point) => {
      // В окружении не обмениваем безопасную дистанцию на отдаление от края.
      const difference = point.clearance - selected.clearance;
      if (surrounded && Math.abs(difference) > 1e-9) return difference > 0 ? point : selected;
      return point.score > selected.score ? point : selected;
    });
  };
  const edges = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
  ]
    .map((direction) =>
      clampRegionPoint(
        { x: position.x + direction.x * length, y: position.y + direction.y * length },
        size,
      ),
    )
    .filter((point) => regionDistance(position, point) > 1e-9)
    .map(evaluate);
  function escapeCandidates() {
    const centers = escapeAngles(sum, previous, threats);
    // У края проверяем веер вглубь сразу. В центре он нужен только при окружении.
    if (centers.length === 1 && margin(position, size) < radius) centers.push(centers[0] + Math.PI);
    const points = centers.flatMap(fan).map(evaluate);
    const hasSafeCourse = points.some((point) => point.safer);
    if (!hasSafeCourse && centers.length === 1)
      points.push(...fan(centers[0] + Math.PI).map(evaluate));
    // При движении вдоль края добавляем осевые направления лишь в отсутствие безопасного курса.
    const all = points.concat(edges);
    return { all, alongEdge: hasSafeCourse ? points : all };
  }
  const candidates = escapeCandidates();
  // У границы продолжаем идти в выбранную сторону и ищем безопасный поворот
  // внутрь карты. Это не даёт отряду метаться между двумя направлениями вдоль края.
  function continueAlongEdge(edgeDirection: RegionPoint): RegionPoint | undefined {
    const interior = candidates.alongEdge.filter(
      ({ target, clearance }) =>
        margin(target, size) >= length * 0.15 &&
        clearance >= turnClearance - 1e-9 &&
        dot(edgeDirection, { x: target.x - position.x, y: target.y - position.y }) > 0,
    );
    if (interior.length) {
      const { target, safer } = best(interior);
      if (safer || margin(target, size) >= radius / 2) delete maneuver.followingEdge;
      return target;
    }
    // Из угла иногда можно выйти только коротким участком вдоль края.
    for (const step of [length, length / 2]) {
      const alongEdge = clampRegionPoint(
        { x: position.x + edgeDirection.x * step, y: position.y + edgeDirection.y * step },
        size,
      );
      if (
        regionDistance(position, alongEdge) > 1e-9 &&
        pathClearance(alongEdge) >= turnClearance - 1e-9
      )
        return alongEdge;
    }
  }

  let target: RegionPoint | undefined;
  if (maneuver.followingEdge && maneuver.direction) target = continueAlongEdge(maneuver.direction);
  if (target === undefined) {
    target = best(candidates.all).target;
    if (margin(target, size) <= 1e-9) maneuver.followingEdge = true;
    else delete maneuver.followingEdge;
  }
  const travel = regionDistance(position, target);
  maneuver.direction = { x: (target.x - position.x) / travel, y: (target.y - position.y) / travel };

  return target;
}
