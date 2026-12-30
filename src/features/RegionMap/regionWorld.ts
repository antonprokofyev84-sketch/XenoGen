/**
 * Связывает RegionController с useGameState. Контроллер отдаёт накопленные изменения
 * и команду игрока одной операцией. Если экран карты остался открыт, берём из стора
 * новую копию с учётом мировых событий, которые могли удалить POI или добавить отряд.
 */
import { useGameState } from '@/state/useGameState';
import { resolvePlayerRegionProfile } from '@/systems/region/playerProfile';
import { createRegionSimulation } from '@/systems/region/snapshot';
import type { PlayerRegionTestInput } from '@/types/groupArchetype.types';
import type { RegionSimulation, RegionWorldCommand } from '@/types/region.types';

/** Панель меняет только настройки партии, игровое время и карта остаются у контроллера. */
export function applyPlayerTestSettings(input: PlayerRegionTestInput) {
  useGameState.getState().party.actions.setRegionTestSettings(input);
  return resolvePlayerRegionProfile(useGameState.getState());
}

/** При переходе на другой экран возвращает null. Контроллер завершает работу со старой картой. */
export function synchronizeRegion(simulation: RegionSimulation, command?: RegionWorldCommand) {
  const result = useGameState.getState().world.actions.synchronizeRegion(simulation, command);
  if (result === 'leftMap') return null;
  return {
    simulation: createRegionSimulation(useGameState.getState()),
    pause: result === 'groupDiscovered',
  };
}
