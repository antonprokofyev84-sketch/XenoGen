/**
 * Обход корректирует очередной участок. Приказ и пункт назначения остаются
 * у основного манёвра. Для открытой прямой никаких поворотов не строим.
 */
import { GROUP_SAFE_DISTANCE } from '@/data/region.rules';
import { clampRegionPoint, distanceToSegment, regionDistance } from '@/systems/region/movement';
import type { RegionPoint, RegionSize } from '@/types/region.types';

export const safeClearance = GROUP_SAFE_DISTANCE - 1e-7;
const sides = 12;
// Стороны описанного многоугольника касаются круга. Хорды вписанного срезали бы угол.
const radius = GROUP_SAFE_DISTANCE / Math.cos(Math.PI / sides);
const offsets = Array.from({ length: sides }, (_, i) => {
  const angle = ((2 * i + 1) * Math.PI) / sides;
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
});

/** Кратчайшая цепочка безопасных отрезков между точками слева и справа от угроз. */
export function avoidanceWaypoint(
  position: RegionPoint,
  destination: RegionPoint,
  obstacles: readonly RegionPoint[],
  size: RegionSize,
): RegionPoint | undefined {
  const circles = obstacles.filter(
    (center) => regionDistance(center, destination) >= safeClearance,
  );
  // При обнаружении уже внутри круга можно выходить из него без дальнейшего сближения.
  const clear = (from: RegionPoint, to: RegionPoint) =>
    circles.every(
      (center) =>
        distanceToSegment(center, from, to) >=
        Math.min(safeClearance, regionDistance(center, from) - 1e-7),
    );
  if (clear(position, destination)) return;

  const points = [position, destination];
  for (const center of circles) {
    for (const offset of offsets) {
      const point = clampRegionPoint({ x: center.x + offset.x, y: center.y + offset.y }, size);
      if (
        regionDistance(position, point) > 1e-7 &&
        circles.every((other) => regionDistance(other, point) >= safeClearance)
      )
        points.push(point);
    }
  }

  return shortestDetour(points, clear);
}

/** Дейкстра по видимым отрезкам. Индексы 0 и 1 — начало и конец пути. */
function shortestDetour(
  points: RegionPoint[],
  clear: (from: RegionPoint, to: RegionPoint) => boolean,
) {
  const distance = points.map(() => Infinity);
  const firstTurn: RegionPoint[] = [];
  const visited = new Set<number>();
  distance[0] = 0;
  while (true) {
    const next = closestUnvisited(distance, visited);
    if (next === -1) return; // Проход закрыт. Продолжаем прямо.
    if (next === 1) return firstTurn[next];
    visited.add(next);
    for (let i = 1; i < points.length; i++) {
      if (visited.has(i)) continue;
      const length = distance[next] + regionDistance(points[next], points[i]);
      if (length >= distance[i] || !clear(points[next], points[i])) continue;
      distance[i] = length;
      firstTurn[i] = firstTurn[next] ?? points[i];
    }
  }
}

function closestUnvisited(distance: number[], visited: Set<number>) {
  let next = -1;
  let shortest = Infinity;
  for (let i = 0; i < distance.length; i++) {
    if (!visited.has(i) && distance[i] < shortest) {
      next = i;
      shortest = distance[i];
    }
  }
  return next;
}
