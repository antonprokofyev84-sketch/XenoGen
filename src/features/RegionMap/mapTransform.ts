/**
 * Переводит координаты между игровым миром и пикселями внутри области карты.
 * regionRenderer использует worldToScreen при отрисовке, RegionMap — screenToWorld
 * при клике. Обе стороны учитывают одинаковые отступы и сжатие по вертикали.
 */
import { REGION_MAP_VERTICAL_SCALE } from '@/data/region.rules';
import type { RegionPoint, RegionSize } from '@/types/region.types';

export interface MapTransform {
  scale: number;
  verticalScale: number;
  offset: RegionPoint;
}

/**
 * Вписывает всю карту в измеренную область и центрирует её. Вертикальный масштаб
 * меняет видимую форму круга разведки, а его игровой радиус остаётся прежним.
 */
export function createMapTransform(region: RegionSize, viewport: RegionSize): MapTransform {
  // Если часть высоты заняла панель, сжимаем проекцию до доступной высоты.
  const verticalScale = Math.min(REGION_MAP_VERTICAL_SCALE, viewport.height / viewport.width);
  const scale = Math.min(
    viewport.width / region.width,
    viewport.height / (region.height * verticalScale),
  );
  return {
    scale,
    verticalScale,
    offset: {
      x: (viewport.width - region.width * scale) / 2,
      y: (viewport.height - region.height * scale * verticalScale) / 2,
    },
  };
}

export function worldToScreen(point: RegionPoint, transform: MapTransform): RegionPoint {
  return {
    x: transform.offset.x + point.x * transform.scale,
    y: transform.offset.y + point.y * transform.scale * transform.verticalScale,
  };
}

export function screenToWorld(point: RegionPoint, transform: MapTransform): RegionPoint {
  return {
    x: (point.x - transform.offset.x) / transform.scale,
    y: (point.y - transform.offset.y) / (transform.scale * transform.verticalScale),
  };
}
