/**
 * Изменяет исходное значение параметра клетки по результату действия или в полночь.
 * В сцене изменение можно применить сразу. Для дневных событий dayPass.ts сначала
 * собирает все прошедшие проверки, чтобы результат одного места не влиял на условия
 * другого в пределах той же ночи.
 */
import type { RegionEffect } from '@/types/gameEffect.types';
import type { RegionParameterKey } from '@/types/region.types';
import { REGION_RAW_MAX, REGION_RAW_MIN } from '@/types/region.types';
import type { CellNode } from '@/types/worldNode.types';
import { matchesComparison } from '@/utils/matchesComparison';

export interface RegionParameterChange {
  cell: CellNode;
  cellParam: RegionParameterKey;
  delta: number;
}

/**
 * Порог проверяется по значению самой клетки в шкале 0–999. Например, изменение
 * параметра 399 на +2 может перевести клетку с уровня 3 на уровень 4.
 */
export function prepareRegionChange(
  cell: CellNode,
  effect: RegionEffect,
): RegionParameterChange | undefined {
  const { cellParam, delta } = effect;
  if (matchesComparison(cell.details.regionParameters[cellParam], effect))
    return { cell, cellParam, delta };
}

/** Каждая прошедшая проверку прибавка применяется целиком в пределах общей шкалы. */
export function applyRegionChange({ cell, cellParam, delta }: RegionParameterChange): void {
  const values = cell.details.regionParameters;
  values[cellParam] = Math.min(REGION_RAW_MAX, Math.max(REGION_RAW_MIN, values[cellParam] + delta));
}
