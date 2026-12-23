/**
 * Какие места и отряды уже существуют при старте игры. Ключ — ID корневой клетки,
 * parentId записи — непосредственный родитель. initialWorldFactory.ts связывает
 * эти записи с шаблонами из poiTemplates.ts и строит дерево мира.
 */
import { ESCORT_FIXTURE_ENABLED, ESCORT_PLACEMENTS } from '@/data/initial/fixtures/escort.fixture';
import type { InitialPoisByCell } from '@/types/poiContent.types';

import { FIXTURE_POIS_BY_CELL } from './fixtures/pois.fixture';

/**
 * В сценарии сопровождения клетка 0-0 целиком получает расстановку с караваном
 * и охраной. Появляющиеся в ходе игры патрули и места битв создаются отдельно.
 */
export const INITIAL_POIS_BY_CELL: InitialPoisByCell = {
  ...FIXTURE_POIS_BY_CELL,
  ...(ESCORT_FIXTURE_ENABLED && { '0-0': ESCORT_PLACEMENTS }),
};
