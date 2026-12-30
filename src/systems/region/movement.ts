/**
 * Геометрия движения в логических координатах региона. Эти расстояния используют
 * симуляция, патрули и разведка. Масштаб окна и сжатие карты по вертикали относятся
 * к отрисовке и учитываются отдельно в features/RegionMap/mapTransform.ts.
 */
import { REGION_POI_CONTACT_DISTANCE } from '@/data/region.rules';
import { gameRng } from '@/systems/rolls/rng';
import type { RegionMapDefinition, RegionPoint, RegionSize } from '@/types/region.types';

/** Проход задаётся координатами карты назначения. Порядок выходов значения не имеет. */
export function regionEntry(map: RegionMapDefinition, point: RegionPoint | undefined) {
  return map.exits?.find(({ x, y }) => x === point?.x && y === point.y);
}

export function regionDistance(first: RegionPoint, second: RegionPoint): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

/** Учитываем погрешность позиции после дробного шага при выборе POI и перехвате. */
export function withinPoiContact(first: RegionPoint, second: RegionPoint): boolean {
  return regionDistance(first, second) <= REGION_POI_CONTACT_DISTANCE + 1e-7;
}

/** Минуты до входа в радиус контакта с учётом движения обеих сторон. */
export function poiContactTime(
  from: RegionPoint,
  velocity: RegionPoint,
  target: RegionPoint,
  targetVelocity: RegionPoint,
): number {
  return firstContactTime(
    { x: target.x - from.x, y: target.y - from.y },
    { x: targetVelocity.x - velocity.x, y: targetVelocity.y - velocity.y },
    REGION_POI_CONTACT_DISTANCE,
  );
}

/** Расстояние до ближайшей точки участка, включая оба конца. */
export function distanceToSegment(point: RegionPoint, from: RegionPoint, to: RegionPoint): number {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const squared = x * x + y * y;
  if (squared === 0) return regionDistance(point, from);
  const fraction = ((point.x - from.x) * x + (point.y - from.y) * y) / squared;
  const t = Math.max(0, Math.min(1, fraction));
  return regionDistance(point, { x: from.x + x * t, y: from.y + y * t });
}

export function clampRegionPoint(point: RegionPoint, size: RegionSize): RegionPoint {
  return {
    x: Math.max(0, Math.min(size.width, point.x)),
    y: Math.max(0, Math.min(size.height, point.y)),
  };
}

/** У края карты отражаем смещение по каждой вышедшей за границу оси, сохраняя радиус. */
export function offsetOnMap(center: RegionPoint, dx: number, dy: number, size: RegionSize) {
  const x = center.x + dx;
  const y = center.y + dy;
  return {
    x: x < 0 || x > size.width ? center.x - dx : x,
    y: y < 0 || y > size.height ? center.y - dy : y,
  };
}

export function moveToward(
  position: RegionPoint,
  destination: RegionPoint,
  distance: number,
): RegionPoint {
  const remaining = regionDistance(position, destination);
  if (remaining <= distance) return { ...destination };
  const fraction = distance / remaining;
  return {
    x: position.x + (destination.x - position.x) * fraction,
    y: position.y + (destination.y - position.y) * fraction,
  };
}

/** Равномерная точка в пересечении карты и круга, без скоплений вдоль края. Радиус положителен. */
export function randomPointInRadius(
  center: RegionPoint,
  radius: number,
  size: RegionSize,
  exclude?: RegionPoint,
): RegionPoint {
  const left = Math.max(0, center.x - radius);
  const top = Math.max(0, center.y - radius);
  const width = Math.min(size.width, center.x + radius) - left;
  const height = Math.min(size.height, center.y + radius) - top;
  for (;;) {
    const point = { x: left + gameRng() * width, y: top + gameRng() * height };
    if (
      regionDistance(point, center) <= radius &&
      (!exclude || regionDistance(point, exclude) > 1e-9)
    )
      return point;
  }
}

/**
 * Находит время в игровых минутах до пересечения границы контакта. position и velocity
 * задаются относительно второй группы. Решаем |position + velocity × t|² = radius².
 * Меньший корень соответствует входу в круг, больший — выходу. Infinity означает,
 * что на данном курсе нужного пересечения впереди нет.
 */
export function firstContactTime(
  position: RegionPoint,
  velocity: RegionPoint,
  radius: number,
  crossing: 'enter' | 'leave' = 'enter',
): number {
  const c = position.x ** 2 + position.y ** 2 - radius ** 2;
  // После дробного контакта квадрат расстояния может превышать radius² на погрешность суммы.
  if (crossing === 'enter' && c <= 1e-7) return 0;
  const a = velocity.x ** 2 + velocity.y ** 2;
  if (a === 0) return Infinity;
  const b = 2 * (position.x * velocity.x + position.y * velocity.y);
  const discriminant = b ** 2 - 4 * a * c;
  if (discriminant < 0) return Infinity;
  const root = Math.sqrt(discriminant);
  const time = (-b + (crossing === 'enter' ? -root : root)) / (2 * a);
  return time >= 0 ? time : Infinity;
}
