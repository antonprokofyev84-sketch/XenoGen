/**
 * Определяет, как NPC оценивают силу и богатство игрока при встрече. Сила пока
 * задаётся тестовой настройкой партии. Для богатства можно задать своё значение
 * или оставить null, чтобы использовать уровень клетки, где находится партия.
 */
import type { StoreState } from '@/state/useGameState';
import { resolveCellRegionLevels } from '@/systems/world/regionLevels';
import type { PlayerRegionTestInput } from '@/types/groupArchetype.types';
import type { RegionActorProfile } from '@/types/groupReaction.types';
import { REGION_LEVEL_MAX, REGION_LEVEL_MIN } from '@/types/region.types';
import type { CellNode } from '@/types/worldNode.types';

function validForecastPower(power: number): boolean {
  // winChance перемножает суммы квадратов силы. Для двух одиночек равной силы
  // это четвёртая степень. Отсекаем переполнение и потерю значения до нуля.
  const product = power ** 4;
  return power > 0 && product > 0 && Number.isFinite(product);
}

export function isValidPlayerRegionTestInput({
  playerPower,
  playerProsperity,
}: PlayerRegionTestInput): boolean {
  if (playerPower !== undefined && !validForecastPower(playerPower)) return false;
  return (
    playerProsperity === undefined ||
    playerProsperity === null ||
    (Number.isInteger(playerProsperity) &&
      playerProsperity >= REGION_LEVEL_MIN &&
      playerProsperity <= REGION_LEVEL_MAX)
  );
}

export function resolvePlayerRegionProfile(state: StoreState): RegionActorProfile {
  const node = state.poiSlice.pois[state.party.currentPartyPosition];
  const cell = state.poiSlice.pois[node.rootCellId] as CellNode;
  const headcount = state.party.activeIds.length;
  const { playerPower, playerProsperity } = state.party.regionTestSettings;
  return {
    faction: 'player',
    headcount,
    fighterPower: playerPower / headcount,
    prosperity:
      playerProsperity ?? resolveCellRegionLevels(cell.details.regionParameters).prosperity,
  };
}
