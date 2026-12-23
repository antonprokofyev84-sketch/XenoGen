/**
 * Данные клетки до запуска игры. В initialWorldFactory.ts из них создаётся
 * корневой узел мира с координатами и списком дочерних POI. Региональная карта
 * этой клетки ищется по тому же ID в data/initial/regions.ts.
 */
import type { CellId } from './ids.types';
import type { RegionParameters } from './region.types';

export type CellTerrain = 'forest' | 'mountain' | 'plain' | 'desert' | 'water' | 'ruins';

export interface InitialCellDetails {
  terrain: CellTerrain;

  /**
   * Исходные значения от 0 до 999, включая дробные. Для отображения и условий
   * regionLevels.ts переводит их в уровни от 0 до 9.
   */
  regionParameters: RegionParameters;

  /** Отсутствие означает `0`. */
  visitedTimes?: number;

  /** Отсутствие означает `null`. */
  lastTimeVisited?: number | null;
}

export interface InitialCell {
  id: CellId;
  details: InitialCellDetails;
}

/** Клетки не имеют состояния обнаружения; обзор использует реестр региональных карт. */
export type InitialCellList = readonly InitialCell[];
