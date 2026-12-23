/**
 * Переводит параметры клетки в уровни для карты, условий действий и характеристик
 * групп. Например, исходное значение 245 даёт уровень 2. С местной поправкой +1
 * место получит уровень 3, а при заданном уровне 5 получит 5 независимо от поправки.
 */
import type { PoiTemplateDefinition } from '@/types/poiContent.types';
import type {
  RegionParameterKey,
  RegionParameters,
  ResolvedRegionLevels,
} from '@/types/region.types';
import { REGION_LEVEL_MAX, REGION_LEVEL_MIN, REGION_PARAMETER_KEYS } from '@/types/region.types';
import type { CellNode, NonCellPoiNode } from '@/types/worldNode.types';

/** Производный целый уровень `0..9` из raw-значения клетки. */
export function toRegionLevel(rawValue: number): number {
  return Math.floor(rawValue / 100);
}

function clampLevel(level: number): number {
  return Math.min(REGION_LEVEL_MAX, Math.max(REGION_LEVEL_MIN, level));
}

/**
 * При создании отряда передаём null и вычисляем его уровни по клетке и шаблону.
 * Для существующего POI передаём сам узел. Каждый сохранённый уровень, включая
 * ноль, имеет приоритет. Например, место битвы сохраняет уровень техники отрядов,
 * а заражение без собственного значения меняется вместе с регионом.
 *
 * Для вложенного места cell — корневая клетка, даже если его родитель тоже POI.
 */
export function resolvePoiRegionLevels(
  cell: CellNode,
  template: PoiTemplateDefinition,
  poi: NonCellPoiNode | null,
): ResolvedRegionLevels {
  const instanceOverrides = poi?.regionLevelOverrides;
  const resolved = {} as ResolvedRegionLevels;
  for (const key of REGION_PARAMETER_KEYS) {
    resolved[key] =
      instanceOverrides?.[key] ??
      resolveSingleRegionLevel(cell.details.regionParameters, template, key);
  }

  return resolved;
}

function resolveSingleRegionLevel(
  rootCellParameters: RegionParameters,
  template: PoiTemplateDefinition,
  key: RegionParameterKey,
): number {
  const override = template.regionLevelOverrides?.[key];

  if (override !== undefined) {
    return clampLevel(override);
  }

  const cellLevel = toRegionLevel(rootCellParameters[key]);
  const modifier = template.regionLevelModifiers?.[key] ?? 0;

  return clampLevel(cellLevel + modifier);
}

/** Уровни самой клетки: override и modifier к ней не применяются. */
export function resolveCellRegionLevels(
  rootCellParameters: RegionParameters,
): ResolvedRegionLevels {
  const resolved = {} as ResolvedRegionLevels;

  for (const key of REGION_PARAMETER_KEYS) {
    resolved[key] = clampLevel(toRegionLevel(rootCellParameters[key]));
  }

  return resolved;
}
